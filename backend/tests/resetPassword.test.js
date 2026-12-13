import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))
const mockSetLdapPassword = vi.fn()
const mockVerifyLdapPassword = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({
  ldapClient: { setUserPassword: mockSetLdapPassword, verifyPassword: mockVerifyLdapPassword },
}))
const mockGetAkUser = vi.fn()
const mockSetAkPassword = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetAkUser,
    setPassword: mockSetAkPassword,
  },
}))
const mockRevoke = vi.fn()
const mockClearMarker = vi.fn()
vi.mock('../src/services/passwordFlows.js', () => ({
  // Every export auth.js imports must be present or vitest fails at link time.
  revokeSessions: mockRevoke,
  clearTempMarker: mockClearMarker,
  selfService: vi.fn(),
  tempPassword: vi.fn(),
}))
const mockValidateSession = vi.fn()
vi.mock('../src/middleware/auth.js', () => ({
  validateSession: mockValidateSession,
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  requireSuperAdmin: (req, res, next) => next(),
  requireRole: () => (req, res, next) => next(),
  protectPasswordOperation: (req, res, next) => next(),
  authenticate: (req, res, next) => next(),
  deleteUserSessions: vi.fn(),
}))
vi.mock('../src/services/authorizer.js', () => ({ resolveRole: vi.fn() }))
vi.mock('../src/services/config.js', () => ({
  getServiceConfig: vi.fn().mockResolvedValue({}),
  SERVICE_AUTHENTIK: 'authentik',
}))
vi.mock('../src/services/jwtVerifier.js', () => ({ verifyIdToken: vi.fn() }))
const mockAudit = vi.fn()
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: mockAudit, getAuditLogs: vi.fn() }))

function handlerFor(router, path) {
  const route = router.stack.find((r) => r.route?.path === path && r.route.methods.post)
  return route.route.stack.at(-1).handle
}

beforeEach(() => {
  vi.resetModules()
  mockQuery.mockReset()
  mockRevoke.mockReset()
  mockClearMarker.mockReset()
  mockAudit.mockReset()
  mockSetLdapPassword.mockReset().mockResolvedValue({ success: true })
  mockVerifyLdapPassword.mockReset().mockResolvedValue(true)
  mockValidateSession.mockReset().mockResolvedValue({ username: 'thabo' })
  mockGetAkUser.mockReset().mockResolvedValue(null)
  mockSetAkPassword.mockReset().mockResolvedValue({ success: true })
  mockQuery.mockResolvedValueOnce({
    rows: [{ id: 1, username: 'thabo', expires_at: new Date(Date.now() + 3600_000), used: false, kind: 'temp' }],
  })
  mockQuery.mockResolvedValue({ rows: [], rowCount: 1 })
})

it('signs the user out everywhere and clears the temp marker after a set', async () => {
  const { authRouter } = await import('../src/routes/auth.js')
  const res = { status: vi.fn(() => res), json: vi.fn() }
  await handlerFor(authRouter, '/reset-password')({ body: { token: 't', newPassword: 'Str0ng!pass' } }, res, () => {})
  expect(mockRevoke).toHaveBeenCalledWith('thabo')
  expect(mockClearMarker).toHaveBeenCalledWith('thabo')
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    action: 'password_reset',
    changes: expect.objectContaining({ kind: 'temp', ldapUpdated: true, ldapSkipped: false }),
  }))
  expect(mockAudit.mock.calls[0][0].changes.kind).toBe('temp')
  expect(mockRevoke.mock.invocationCallOrder[0])
    .toBeLessThan(mockClearMarker.mock.invocationCallOrder[0])
  expect(mockClearMarker.mock.invocationCallOrder[0])
    .toBeLessThan(mockAudit.mock.invocationCallOrder[0])
})

async function runReset() {
  const { authRouter } = await import('../src/routes/auth.js')
  const res = { status: vi.fn(() => res), json: vi.fn() }
  await handlerFor(authRouter, '/reset-password')({ body: { token: 't', newPassword: 'Str0ng!pass' } }, res, () => {})
  return res
}

it('still resets an Authentik-only user when LDAP has no entry (dn-not-found)', async () => {
  mockSetLdapPassword.mockResolvedValue({
    success: false, error: 'dn-not-found', errorMessage: 'LDAP user entry not found: uid=thabo',
  })
  mockGetAkUser.mockResolvedValue({ pk: 7, username: 'thabo' })
  const res = await runReset()
  expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Password updated successfully' })
  expect(mockSetAkPassword).toHaveBeenCalledWith(7, 'Str0ng!pass')
  expect(mockQuery.mock.calls.some(([sql]) => /UPDATE auth_users SET password_hash/.test(sql))).toBe(true)
  expect(mockClearMarker).toHaveBeenCalledWith('thabo')
  expect(mockAudit.mock.calls[0][0].changes).toMatchObject({ ldapUpdated: false, ldapSkipped: true })
})

it('fails without writing the hash when the LDAP write fails', async () => {
  mockSetLdapPassword.mockResolvedValue({
    success: false, error: 'ldap-write-failed', errorMessage: 'Failed to set password in LDAP: Unable to modify LDAP entry',
  })
  const res = await runReset()
  // DEPENDENCY_FAILURE maps to 502 in AppError — a 5xx failure, no hash write.
  expect(res.status).toHaveBeenCalledWith(502)
  expect(mockQuery.mock.calls.some(([sql]) => /UPDATE auth_users SET password_hash/.test(sql))).toBe(false)
  expect(mockClearMarker).not.toHaveBeenCalled()
})

it('still responds success when the audit log write rejects', async () => {
  mockAudit.mockRejectedValue(new Error('audit down'))
  const res = await runReset()
  expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Password updated successfully' })
})

it('still responds success on change-password when the audit log write rejects', async () => {
  mockAudit.mockRejectedValue(new Error('audit down'))
  const { authRouter } = await import('../src/routes/auth.js')
  const res = { status: vi.fn(() => res), json: vi.fn() }
  await handlerFor(authRouter, '/change-password')({
    headers: { authorization: 'Bearer tok' },
    cookies: {},
    body: { currentPassword: '0ld!passw0rd', newPassword: 'Str0ng!pass' },
  }, res, () => {})
  expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Password changed successfully' })
})

async function runChangePassword() {
  const { authRouter } = await import('../src/routes/auth.js')
  const res = { status: vi.fn(() => res), json: vi.fn() }
  await handlerFor(authRouter, '/change-password')({
    headers: { authorization: 'Bearer tok' },
    cookies: {},
    body: { currentPassword: '0ld!passw0rd', newPassword: 'Str0ng!pass' },
  }, res, () => {})
  return res
}

it('still changes the password when LDAP has no entry on change-password (dn-not-found)', async () => {
  mockSetLdapPassword.mockResolvedValue({
    success: false, error: 'dn-not-found', errorMessage: 'LDAP user entry not found: thabo',
  })
  const res = await runChangePassword()
  expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Password changed successfully' })
  expect(mockQuery.mock.calls.some(([sql]) => /UPDATE auth_users SET password_hash/.test(sql))).toBe(true)
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    action: 'password_change',
    changes: expect.objectContaining({
      source: 'authenticated_change', ldapUpdated: false, ldapSkipped: true,
    }),
  }))
})

it('fails with 502 and does not write the hash on change-password when the LDAP write fails', async () => {
  mockSetLdapPassword.mockResolvedValue({
    success: false, error: 'ldap-write-failed', errorMessage: 'Failed to set password in LDAP: Unable to modify LDAP entry',
  })
  const res = await runChangePassword()
  expect(res.status).toHaveBeenCalledWith(502)
  expect(mockQuery.mock.calls.some(([sql]) => /UPDATE auth_users SET password_hash/.test(sql))).toBe(false)
  expect(mockAudit).not.toHaveBeenCalled()
})
