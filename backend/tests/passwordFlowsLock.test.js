import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockSetLdap = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({
  ldapClient: { setUserPassword: mockSetLdap },
}))

const mockGetUser = vi.fn()
const mockSetPassword = vi.fn()
const mockRevokeSessions = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetUser,
    setPassword: mockSetPassword,
    revokeUserSessions: mockRevokeSessions,
  },
}))

const mockDeleteOgunSessions = vi.fn()
vi.mock('../src/middleware/auth.js', () => ({ deleteUserSessions: mockDeleteOgunSessions }))

vi.mock('../src/services/emailService.js', () => ({ sendPasswordCreationEmail: vi.fn() }))
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: vi.fn() }))
vi.mock('../src/services/userProfileService.js', () => ({
  ensureUserProfile: vi.fn(), updateUserProfile: vi.fn(),
}))

let flows
beforeEach(async () => {
  vi.resetModules()
  ;[mockQuery, mockSetLdap, mockGetUser, mockSetPassword, mockRevokeSessions, mockDeleteOgunSessions]
    .forEach((m) => m.mockReset())
  mockGetUser.mockResolvedValue({ pk: 9, username: 'thabo' })
  mockSetLdap.mockResolvedValue({ success: true, error: null, errorMessage: null })
  mockSetPassword.mockResolvedValue({ success: true })
  mockRevokeSessions.mockResolvedValue({ revoked: 2, failed: 0 })
  mockDeleteOgunSessions.mockResolvedValue(1)
  mockQuery.mockResolvedValue({ rows: [{ id: 5 }], rowCount: 1 })
  flows = await import('../src/services/passwordFlows.js')
})

describe('rotatePassword', () => {
  it('rotates both backends', async () => {
    const r = await flows.rotatePassword('thabo', 'S3cret-value')
    expect(r).toMatchObject({ ldap: true, ldapSkipped: false, authentik: true, error: null })
    expect(mockSetLdap).toHaveBeenCalledWith('thabo', 'S3cret-value')
    expect(mockSetPassword).toHaveBeenCalledWith(9, 'S3cret-value')
  })

  it('treats a missing LDAP entry as skipped, not failed', async () => {
    mockSetLdap.mockResolvedValue({ success: false, error: 'dn-not-found', errorMessage: 'no entry' })
    const r = await flows.rotatePassword('thabo', 'S3cret-value')
    expect(r).toMatchObject({ ldap: false, ldapSkipped: true, authentik: true, error: null })
  })

  it('stops and reports when the LDAP write fails for any other reason', async () => {
    mockSetLdap.mockResolvedValue({ success: false, error: 'ldap-write-failed', errorMessage: 'boom' })
    const r = await flows.rotatePassword('thabo', 'S3cret-value')
    expect(r).toMatchObject({ ldap: false, ldapSkipped: false, authentik: false, error: 'boom' })
    expect(mockSetPassword).not.toHaveBeenCalled()
  })
})

describe('lockAccount', () => {
  it('locks, revokes both session stores, and never returns the secret', async () => {
    const r = await flows.lockAccount('thabo')
    expect(r).toMatchObject({ locked: true, sessionsRevoked: 3, ldapRotated: true, authentikRotated: true })
    const secret = mockSetLdap.mock.calls[0][1]
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(r)).not.toContain(secret)
  })

  it('reports unlocked when Authentik rotation fails, and names the side that succeeded', async () => {
    mockSetPassword.mockRejectedValue(new Error('authentik down'))
    const r = await flows.lockAccount('thabo')
    expect(r).toMatchObject({ locked: false, ldapRotated: true, authentikRotated: false })
    expect(r.error).toMatch(/authentik down/)
    expect(mockRevokeSessions).not.toHaveBeenCalled()
  })

  it('still locks when the user has no LDAP entry', async () => {
    mockSetLdap.mockResolvedValue({ success: false, error: 'dn-not-found', errorMessage: 'no entry' })
    const r = await flows.lockAccount('thabo')
    expect(r.locked).toBe(true)
  })

  it('stays locked but reports the revocation failure and counts only what succeeded', async () => {
    mockRevokeSessions.mockRejectedValue(new Error('authentik down'))
    const r = await flows.lockAccount('thabo')
    expect(r).toMatchObject({
      locked: true,
      ldapRotated: true,
      authentikRotated: true,
      sessionsRevoked: 1,
    })
    expect(r.error).toMatch(/authentik down/)
    expect(mockDeleteOgunSessions).toHaveBeenCalledWith(5)
  })

  it('counts only sessions that were actually revoked and reports partial failure', async () => {
    mockRevokeSessions.mockResolvedValue({ revoked: 1, failed: 1 })
    const r = await flows.lockAccount('thabo')
    expect(r).toMatchObject({ locked: true, sessionsRevoked: 2 })
    expect(r.error).toMatch(/could not be revoked/)
  })
})

describe('revokeSessions', () => {
  it('returns both counts and no error when both sides succeed', async () => {
    const r = await flows.revokeSessions('thabo')
    expect(r).toEqual({ authentik: 2, ogun: 1, error: null })
    expect(mockQuery.mock.calls[0][0]).toMatch(/SELECT id FROM auth_users/)
    expect(mockDeleteOgunSessions).toHaveBeenCalledWith(5)
  })

  it('keeps the Ogun count and reports an error when Authentik revocation fails', async () => {
    mockRevokeSessions.mockRejectedValue(new Error('authentik down'))
    const r = await flows.revokeSessions('thabo')
    expect(r).toMatchObject({ authentik: 0, ogun: 1 })
    expect(r.error).toMatch(/authentik down/)
    expect(mockDeleteOgunSessions).toHaveBeenCalledWith(5)
  })

  it('keeps the Authentik count and reports an error when deletes partially fail', async () => {
    mockRevokeSessions.mockResolvedValue({ revoked: 2, failed: 3 })
    const r = await flows.revokeSessions('thabo')
    expect(r).toMatchObject({ authentik: 2, ogun: 1 })
    expect(r.error).toMatch(/3 session\(s\) could not be revoked/)
  })

  it('reports an error when the Ogun side fails without zeroing Authentik', async () => {
    mockQuery.mockRejectedValue(new Error('db down'))
    const r = await flows.revokeSessions('thabo')
    expect(r).toMatchObject({ authentik: 2, ogun: 0 })
    expect(r.error).toMatch(/db down/)
  })
})
