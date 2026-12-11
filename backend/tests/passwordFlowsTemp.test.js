import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockGetUser = vi.fn()
const mockGetUsers = vi.fn()
const mockGetGroups = vi.fn()
const mockUpdateUser = vi.fn()
const mockSetPassword = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetUser,
    getAllUsers: mockGetUsers,
    getGroups: mockGetGroups,
    updateUser: mockUpdateUser,
    setPassword: mockSetPassword,
    revokeUserSessions: vi.fn(),
  },
}))

const mockSetLdap = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({ ldapClient: { setUserPassword: mockSetLdap } }))
vi.mock('../src/middleware/auth.js', () => ({
  deleteUserSessions: vi.fn(),
  authenticate: (req, res, next) => next(),
  requireRole: () => (req, res, next) => next(),
  protectPasswordOperation: (req, res, next) => next(),
}))
const mockAudit = vi.fn()
vi.mock('../src/services/auditService.js', () => ({
  createAuditLog: mockAudit, getAuditLogs: vi.fn(),
}))
vi.mock('../src/services/userProfileService.js', () => ({
  ensureUserProfile: vi.fn(), updateUserProfile: vi.fn(), getUserProfile: vi.fn(),
}))
vi.mock('../src/services/loggingService.js', () => ({
  loggingService: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../src/services/logCache.js', () => ({ addLogToCache: vi.fn() }))
const mockSend = vi.fn()
vi.mock('../src/services/emailService.js', () => ({
  sendPasswordCreationEmail: mockSend,
  sendPasswordResetEmail: vi.fn(),
  sendBulkPasswordEmails: vi.fn(),
}))

let flows
let validatePassword
beforeEach(async () => {
  vi.resetModules()
  ;[mockQuery, mockGetUser, mockGetUsers, mockUpdateUser, mockSetLdap,
    mockGetGroups, mockSetPassword, mockAudit, mockSend].forEach((m) => m.mockReset())
  mockQuery.mockResolvedValue({ rows: [{ id: 5 }], rowCount: 1 })
  mockSetLdap.mockResolvedValue({ success: true, error: null, errorMessage: null })
  mockGetGroups.mockResolvedValue([])
  mockSetPassword.mockResolvedValue({ success: true })
  mockUpdateUser.mockResolvedValue({ success: true })
  mockSend.mockResolvedValue({ success: true, messageId: 'm1' })
  mockGetUsers.mockResolvedValue([])
  mockGetUser.mockImplementation(async (u) => ({
    pk: 9, username: u, name: 'Thabo', email: `${u}@spectres.co.za`, attributes: {},
  }))
  validatePassword = (await import('../src/routes/password.js')).validatePassword
  flows = await import('../src/services/passwordFlows.js')
})

describe('generateTempPassword', () => {
  it('always satisfies the password policy and is easy to read aloud', () => {
    for (let i = 0; i < 50; i++) {
      const pw = flows.generateTempPassword()
      expect(validatePassword(pw).valid).toBe(true)
      expect(pw).toMatch(/^[A-Z][a-z]{2,}-[A-Z][a-z]{2,}-\d{4}!$/)
    }
  })
})

describe('tempPassword', () => {
  it('sends the link before rotating, stamps the marker, audits without the password', async () => {
    const r = await flows.tempPassword({ username: 'thabo', createdBy: 'admin1' })

    expect(r.success).toBe(true)
    expect(r.emailSent).toBe(true)
    expect(r.email).toBe('thabo@spectres.co.za')
    expect(r.error).toBeNull()
    expect(validatePassword(r.password).valid).toBe(true)
    expect(mockSend.mock.calls[0][6]).toEqual({ kind: 'temp' })
    expect(mockSend.mock.invocationCallOrder[0])
      .toBeLessThan(mockSetLdap.mock.invocationCallOrder[0])
    expect(mockSetLdap.mock.calls[0][1]).toBe(r.password)
    expect(mockUpdateUser).toHaveBeenCalledWith(9, {
      attributes: expect.objectContaining({
        ogun_temp_password_set_at: expect.any(String),
      }),
    })
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'password_temp_generated', entity_type: 'user', entity_id: 'thabo',
    }))
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(r.password)
  })

  it('does not rotate when the send resolves as failed, and discards the token', async () => {
    mockSend.mockResolvedValue({ success: false, error: 'SMTP down' })
    const r = await flows.tempPassword({ username: 'thabo' })

    expect(r).toMatchObject({ success: false, password: null, emailSent: false, error: 'SMTP down' })
    expect(r.email).toBe('thabo@spectres.co.za')
    expect(mockSetLdap).not.toHaveBeenCalled()
    expect(mockSetPassword).not.toHaveBeenCalled()
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(true)
  })

  it('does not rotate when the send throws, and discards the token', async () => {
    mockSend.mockRejectedValue(new Error('SMTP down'))
    const r = await flows.tempPassword({ username: 'thabo' })

    expect(r).toMatchObject({ success: false, password: null, emailSent: false })
    expect(r.error).toMatch(/SMTP down/)
    expect(mockSetLdap).not.toHaveBeenCalled()
    expect(mockSetPassword).not.toHaveBeenCalled()
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(true)
  })

  it('keeps the sent link usable when the rotation hard-fails', async () => {
    mockSetLdap.mockResolvedValue({ success: false, error: 'boom', errorMessage: 'LDAP boom' })
    const r = await flows.tempPassword({ username: 'thabo' })

    expect(r).toMatchObject({ success: false, password: null, emailSent: true, error: 'LDAP boom' })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(false)
    expect(mockAudit).not.toHaveBeenCalled()
  })
})

describe('sweepExpiredTempPasswords', () => {
  it('rotates only users whose marker is older than 72 hours', async () => {
    const stale = new Date(Date.now() - 73 * 3600 * 1000).toISOString()
    const fresh = new Date(Date.now() - 10 * 3600 * 1000).toISOString()
    mockGetUsers.mockResolvedValue([
      { pk: 1, username: 'stale', attributes: { ogun_temp_password_set_at: stale } },
      { pk: 2, username: 'fresh', attributes: { ogun_temp_password_set_at: fresh } },
      { pk: 3, username: 'normal', attributes: {} },
    ])
    mockGetUser.mockImplementation(async (u) => ({ pk: 1, username: u, email: `${u}@spectres.co.za`, attributes: {} }))

    const r = await flows.sweepExpiredTempPasswords()

    expect(r.rotated).toBe(1)
    expect(mockSetLdap).toHaveBeenCalledTimes(1)
    expect(mockSetLdap.mock.calls[0][0]).toBe('stale')
  })

  it('skips a stale user with no deliverable email instead of locking them out', async () => {
    const stale = new Date(Date.now() - 73 * 3600 * 1000).toISOString()
    mockGetUsers.mockResolvedValue([
      { pk: 1, username: 'stale', attributes: { ogun_temp_password_set_at: stale } },
    ])
    mockGetUser.mockResolvedValue({ pk: 1, username: 'stale', email: null, attributes: {} })

    const r = await flows.sweepExpiredTempPasswords()

    expect(r.rotated).toBe(0)
    expect(mockSetLdap).not.toHaveBeenCalled()
  })

  it('continues past a user whose rotation fails', async () => {
    const stale = new Date(Date.now() - 73 * 3600 * 1000).toISOString()
    mockGetUsers.mockResolvedValue([
      { pk: 1, username: 'bad', attributes: { ogun_temp_password_set_at: stale } },
      { pk: 2, username: 'stale', attributes: { ogun_temp_password_set_at: stale } },
    ])
    mockSetLdap.mockImplementation(async (u) =>
      u === 'bad'
        ? { success: false, error: 'boom', errorMessage: 'LDAP boom' }
        : { success: true, error: null, errorMessage: null })

    const r = await flows.sweepExpiredTempPasswords()

    expect(r.rotated).toBe(1)
    expect(mockSetLdap).toHaveBeenCalledTimes(2)
  })
})
