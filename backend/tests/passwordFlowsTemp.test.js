import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockGetUser = vi.fn()
const mockGetUsers = vi.fn()
const mockGetGroups = vi.fn()
const mockUpdateUser = vi.fn()
const mockSetPassword = vi.fn()
const mockRevokeUserSessions = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetUser,
    getAllUsers: mockGetUsers,
    getGroups: mockGetGroups,
    updateUser: mockUpdateUser,
    setPassword: mockSetPassword,
    revokeUserSessions: mockRevokeUserSessions,
  },
}))

const mockSetLdap = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({ ldapClient: { setUserPassword: mockSetLdap } }))
const mockDeleteUserSessions = vi.fn()
vi.mock('../src/middleware/auth.js', () => ({
  deleteUserSessions: mockDeleteUserSessions,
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
}))
const mockWarn = vi.fn()
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: mockWarn, error: vi.fn(), debug: vi.fn() },
}))

let flows
let validatePassword
beforeEach(async () => {
  vi.resetModules()
  ;[mockQuery, mockGetUser, mockGetUsers, mockUpdateUser, mockSetLdap,
    mockGetGroups, mockSetPassword, mockRevokeUserSessions, mockDeleteUserSessions,
    mockAudit, mockSend, mockWarn].forEach((m) => m.mockReset())
  mockRevokeUserSessions.mockResolvedValue({ revoked: 1, failed: 0 })
  mockDeleteUserSessions.mockResolvedValue(1)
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

  it('still succeeds when stamping the marker throws after rotation', async () => {
    mockUpdateUser.mockRejectedValue(new Error('stamp boom'))
    const r = await flows.tempPassword({ username: 'thabo' })

    expect(r.success).toBe(true)
    expect(r.emailSent).toBe(true)
    expect(r.error).toBeNull()
    expect(validatePassword(r.password).valid).toBe(true)
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringMatching(/stamp/i),
      expect.objectContaining({ username: 'thabo', error: expect.stringMatching(/stamp boom/) }),
    )
    expect(JSON.stringify(mockWarn.mock.calls)).not.toContain(r.password)
  })

  it('still succeeds when the audit log throws after rotation', async () => {
    mockAudit.mockRejectedValue(new Error('audit boom'))
    const r = await flows.tempPassword({ username: 'thabo' })

    expect(r.success).toBe(true)
    expect(r.emailSent).toBe(true)
    expect(r.error).toBeNull()
    expect(validatePassword(r.password).valid).toBe(true)
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringMatching(/audit/i),
      expect.objectContaining({ username: 'thabo', error: expect.stringMatching(/audit boom/) }),
    )
    expect(JSON.stringify(mockWarn.mock.calls)).not.toContain(r.password)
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
    expect(mockRevokeUserSessions).toHaveBeenCalledWith(1)
  })

  it('still reports rotated when session revocation fails after rotation', async () => {
    mockRevokeUserSessions.mockRejectedValue(new Error('revoke down'))
    mockDeleteUserSessions.mockRejectedValue(new Error('ogun revoke down'))
    const r = await flows.rotateToRandomAndSendLink('thabo')
    expect(r).toEqual({ rotated: true, emailSent: true })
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
    expect(mockWarn).toHaveBeenCalledWith(
      'Skipping temp-password retirement: no deliverable email',
      expect.objectContaining({ username: 'stale' }),
    )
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

describe('startTempPasswordSweep', () => {
  it('runs immediately, unrefs the timer, and survives a rejecting sweep on tick', async () => {
    vi.useFakeTimers()
    let timer
    try {
      mockGetUsers.mockRejectedValue(new Error('listing down'))
      const fakeSetInterval = globalThis.setInterval
      let unrefSpy
      vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...args) => {
        const t = fakeSetInterval(fn, ms, ...args)
        unrefSpy = vi.fn()
        t.unref = unrefSpy
        return t
      })

      timer = flows.startTempPasswordSweep()

      // Immediate first run: the sweep reaches getAllUsers without any tick.
      expect(mockGetUsers).toHaveBeenCalledTimes(1)
      expect(unrefSpy).toHaveBeenCalledTimes(1)
      expect(timer).toBeDefined()

      // Flush the rejected immediate run; it must be absorbed, not thrown.
      for (let i = 0; i < 5; i++) await Promise.resolve()

      // A 6-hour tick fires a second (also rejecting) sweep without throwing.
      vi.advanceTimersByTime(6 * 3600 * 1000)
      expect(mockGetUsers).toHaveBeenCalledTimes(2)
      for (let i = 0; i < 5; i++) await Promise.resolve()
    } finally {
      if (timer) clearInterval(timer)
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })
})

describe('authentikClient.getAllUsers', () => {
  async function loadRealClient() {
    const actual = await vi.importActual('../src/services/authentikClient.js')
    return new actual.AuthentikClient()
  }

  it('follows numeric page-number pagination across pages', async () => {
    const client = await loadRealClient()
    const request = vi.spyOn(client, 'request').mockImplementation(async (endpoint) => {
      if (endpoint.includes('page=2')) {
        return {
          pagination: { next: 0, previous: 1, count: 3, current: 2, total_pages: 2, start_index: 3, end_index: 3 },
          results: [{ username: 'c' }],
        }
      }
      return {
        pagination: { next: 2, previous: 0, count: 3, current: 1, total_pages: 2, start_index: 1, end_index: 2 },
        results: [{ username: 'a' }, { username: 'b' }],
      }
    })

    const users = await client.getAllUsers()

    expect(users.map((u) => u.username)).toEqual(['a', 'b', 'c'])
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[0][0]).toContain('page=1')
    expect(request.mock.calls[1][0]).toContain('page=2')
  })

  it('falls back to an absolute DRF next URI, stripped to a base-relative path', async () => {
    const client = await loadRealClient()
    const request = vi.spyOn(client, 'request').mockImplementation(async (endpoint) => {
      if (endpoint.includes('page=2')) {
        return { results: [{ username: 'b' }], next: null }
      }
      return {
        results: [{ username: 'a' }],
        next: 'https://auth.example.invalid/api/v3/core/users/?page=2',
      }
    })

    const users = await client.getAllUsers()

    expect(users.map((u) => u.username)).toEqual(['a', 'b'])
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][0]).toBe('/api/v3/core/users/?page=2')
  })

  it('terminates when the string next points at the page just requested', async () => {
    const client = await loadRealClient()
    let calls = 0
    const request = vi.spyOn(client, 'request').mockImplementation(async () => {
      calls++
      // Safety cap so a non-terminating pager fails fast instead of hanging.
      if (calls > 10) return { results: [], next: null }
      return {
        results: [{ username: 'a' }],
        next: 'https://auth.example.invalid/api/v3/core/users/?page_size=200&page=1',
      }
    })

    const users = await client.getAllUsers()

    expect(request.mock.calls.length).toBeLessThanOrEqual(3)
    expect(users.map((u) => u.username)).toEqual(['a'])
  })

  it('terminates when two endpoints alternate A→B→A', async () => {
    const client = await loadRealClient()
    let calls = 0
    const request = vi.spyOn(client, 'request').mockImplementation(async (endpoint) => {
      calls++
      if (calls > 10) return { results: [], next: null }
      if (endpoint.includes('page=2')) {
        return {
          results: [{ username: 'b' }],
          next: 'https://auth.example.invalid/api/v3/core/users/?page_size=200&page=1',
        }
      }
      return {
        results: [{ username: 'a' }],
        next: 'https://auth.example.invalid/api/v3/core/users/?page=2',
      }
    })

    const users = await client.getAllUsers()

    expect(request.mock.calls.length).toBeLessThanOrEqual(3)
    expect(users.map((u) => u.username)).toEqual(['a', 'b'])
  })
})
