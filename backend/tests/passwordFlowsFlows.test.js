import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockGetUser = vi.fn()
const mockGetGroups = vi.fn()
const mockSetPassword = vi.fn()
const mockRevokeAuthentik = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetUser,
    getUsers: vi.fn(),
    setPassword: mockSetPassword,
    revokeUserSessions: mockRevokeAuthentik,
    getGroups: mockGetGroups,
  },
}))

const mockSetLdap = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({ ldapClient: { setUserPassword: mockSetLdap } }))
const mockDeleteOgunSessions = vi.fn()
vi.mock('../src/middleware/auth.js', () => ({ deleteUserSessions: mockDeleteOgunSessions }))
const mockAudit = vi.fn()
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: mockAudit }))
const mockEnsureProfile = vi.fn()
const mockUpdateProfile = vi.fn()
vi.mock('../src/services/userProfileService.js', () => ({
  ensureUserProfile: mockEnsureProfile, updateUserProfile: mockUpdateProfile,
}))

const mockSend = vi.fn()
vi.mock('../src/services/emailService.js', () => ({
  sendPasswordCreationEmail: mockSend,
}))

let flows
beforeEach(async () => {
  vi.resetModules()
  ;[mockQuery, mockGetUser, mockGetGroups, mockSetPassword, mockRevokeAuthentik, mockSetLdap,
    mockDeleteOgunSessions, mockAudit, mockEnsureProfile, mockUpdateProfile, mockSend]
    .forEach((m) => m.mockReset())
  mockGetUser.mockResolvedValue({
    pk: 9, username: 'thabo', name: 'Thabo', email: 'thabo@spectres.co.za',
    attributes: { alt_email: null }, groups: [],
  })
  mockGetGroups.mockResolvedValue([])
  mockSetPassword.mockResolvedValue({ success: true })
  mockRevokeAuthentik.mockResolvedValue({ revoked: 2, failed: 0 })
  mockDeleteOgunSessions.mockResolvedValue(1)
  mockSetLdap.mockResolvedValue({ success: true, error: null, errorMessage: null })
  mockQuery.mockResolvedValue({ rows: [{ id: 5, password_hash: 'realhash' }], rowCount: 1 })
  mockSend.mockResolvedValue({ success: true, messageId: 'm1' })
  flows = await import('../src/services/passwordFlows.js')
})

describe('forceReset', () => {
  it('sends the email before touching the password', async () => {
    await flows.forceReset({ username: 'thabo' })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockSend.mock.invocationCallOrder[0])
      .toBeLessThan(mockSetLdap.mock.invocationCallOrder[0])
  })

  it('leaves the account unlocked and discards the token when the email fails', async () => {
    mockSend.mockResolvedValue({ success: false, error: 'SMTP down' })
    const r = await flows.forceReset({ username: 'thabo' })
    expect(r).toMatchObject({ success: false, emailSent: false, locked: false })
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(true)
    expect(mockSetLdap).not.toHaveBeenCalled()
    expect(mockSetPassword).not.toHaveBeenCalled()
  })

  it('discards the token and touches no password when the send throws', async () => {
    mockSend.mockRejectedValue(new Error('SMTP down'))
    const r = await flows.forceReset({ username: 'thabo' })
    expect(r).toMatchObject({ success: false, emailSent: false, locked: false })
    expect(r.error).toMatch(/SMTP down/)
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(true)
    expect(mockSetLdap).not.toHaveBeenCalled()
    expect(mockSetPassword).not.toHaveBeenCalled()
  })

  it('reports locked true after a successful send and lock', async () => {
    const r = await flows.forceReset({ username: 'thabo' })
    expect(r).toMatchObject({ success: true, emailSent: true, locked: true })
  })

  it('still reports the lock when the audit log write rejects', async () => {
    mockAudit.mockRejectedValue(new Error('audit down'))
    const r = await flows.forceReset({ username: 'thabo' })
    expect(r).toMatchObject({ success: true, emailSent: true, locked: true })
  })

  it('does not lock an account that has never had a usable password', async () => {
    mockQuery.mockResolvedValue({
      rows: [{ id: 5, password_hash: '$2a$10$placeholderfordummyuseonly' }], rowCount: 1,
    })
    const r = await flows.forceReset({ username: 'thabo' })
    expect(r).toMatchObject({ success: true, emailSent: true, locked: false, sessionsRevoked: 0 })
    expect(mockSetLdap).not.toHaveBeenCalled()
    expect(mockSetPassword).not.toHaveBeenCalled()
  })
})

describe('hasUsablePassword', () => {
  it('treats the OIDC sentinel and a missing local row as usable', async () => {
    mockQuery.mockResolvedValue({ rows: [{ password_hash: '*' }], rowCount: 1 })
    expect(await flows.hasUsablePassword('thabo')).toBe(true)
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await flows.hasUsablePassword('thabo')).toBe(true)
  })

  it('treats the invite placeholder as no password', async () => {
    mockQuery.mockResolvedValue({ rows: [{ password_hash: '$2a$10$placeholderfordummyuseonly' }], rowCount: 1 })
    expect(await flows.hasUsablePassword('thabo')).toBe(false)
  })
})

describe('invite', () => {
  it('issues an invite token, sends, then ensures the local user and profile on success', async () => {
    const r = await flows.invite({ username: 'thabo', createdBy: 'admin1' })
    expect(r).toMatchObject({
      success: true, emailSent: true, email: 'thabo@spectres.co.za', messageId: 'm1',
    })
    expect(r.token).toMatch(/^[0-9a-f]{64}$/)
    expect(mockSend.mock.calls[0][6]).toEqual({ kind: 'invite' })
    expect(mockQuery.mock.calls.some(([sql, params]) =>
      /INSERT INTO auth_users/.test(sql) && params.includes('$2a$10$placeholderfordummyuseonly'))).toBe(true)
    expect(mockEnsureProfile).toHaveBeenCalledWith('thabo', null)
    expect(mockUpdateProfile).toHaveBeenCalledWith('thabo', expect.objectContaining({
      email_invite_sent: true, email_invite_sent_at: expect.any(Date),
    }))
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'password_invite_sent', entity_type: 'user', entity_id: 'thabo',
    }))
  })

  it('discards the token when the send resolves as failed', async () => {
    mockSend.mockResolvedValue({ success: false, error: 'smtp down' })
    const r = await flows.invite({ username: 'thabo' })
    expect(r).toMatchObject({ success: false, emailSent: false })
    expect(r.token).toBeNull()
    expect(r.expiresAt).toBeNull()
    expect(r.messageId).toBeNull()
    expect(r.error).toMatch(/smtp down/)
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(true)
    expect(mockEnsureProfile).not.toHaveBeenCalled()
    expect(mockAudit).not.toHaveBeenCalled()
  })

  it('discards the token and returns a structured failure when the send throws', async () => {
    mockSend.mockRejectedValue(new Error('SMTP down'))
    const r = await flows.invite({ username: 'thabo' })
    expect(r).toMatchObject({
      success: false, emailSent: false, token: null, expiresAt: null, messageId: null,
    })
    expect(r.email).toBe('thabo@spectres.co.za')
    expect(r.error).toMatch(/SMTP down/)
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(true)
    expect(mockEnsureProfile).not.toHaveBeenCalled()
    expect(mockAudit).not.toHaveBeenCalled()
  })
})

describe('selfService', () => {
  it('never reveals whether the account exists', async () => {
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    mockGetUser.mockResolvedValue(null)
    const r = await flows.selfService({ usernameOrEmail: 'ghost@nowhere' })
    expect(r).toEqual({ success: true, emailSent: false })
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('sends a self_service email on a local hit without revealing more than success', async () => {
    mockQuery.mockResolvedValue({
      rows: [{ id: 5, username: 'thabo', email: 'thabo@spectres.co.za', password_hash: 'realhash' }],
      rowCount: 1,
    })
    const r = await flows.selfService({ usernameOrEmail: 'thabo' })
    expect(r).toEqual({ success: true, emailSent: true })
    expect(mockSend.mock.calls[0][6]).toEqual({ kind: 'self_service' })
  })
})
