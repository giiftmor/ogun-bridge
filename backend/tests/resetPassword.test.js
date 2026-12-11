import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))
vi.mock('../src/services/ldapClient.js', () => ({
  ldapClient: { setUserPassword: vi.fn().mockResolvedValue({ success: true }) },
}))
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: vi.fn().mockResolvedValue(null),
    setPassword: vi.fn(),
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
vi.mock('../src/middleware/auth.js', () => ({
  validateSession: vi.fn(),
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
    changes: expect.objectContaining({ kind: 'temp' }),
  }))
  expect(mockAudit.mock.calls[0][0].changes.kind).toBe('temp')
  expect(mockRevoke.mock.invocationCallOrder[0])
    .toBeLessThan(mockClearMarker.mock.invocationCallOrder[0])
  expect(mockClearMarker.mock.invocationCallOrder[0])
    .toBeLessThan(mockAudit.mock.invocationCallOrder[0])
})
