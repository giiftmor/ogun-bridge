import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockInvite = vi.fn()
const mockForceReset = vi.fn()
const mockSelfService = vi.fn()
const mockTempPassword = vi.fn()
const mockPoolQuery = vi.fn()
const mockGetAkUser = vi.fn()
const mockSetLdapPassword = vi.fn()

vi.mock('../src/services/passwordFlows.js', () => ({
  invite: mockInvite,
  forceReset: mockForceReset,
  selfService: mockSelfService,
  tempPassword: mockTempPassword,
  getServicesForUser: vi.fn(),
}))
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockPoolQuery } }))
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req, res, next) => next(),
  requireRole: () => (req, res, next) => next(),
  requireModule: () => (req, res, next) => next(),
  requireLDAPGroup: () => (req, res, next) => next(),
  protectPasswordOperation: (req, res, next) => next(),
  requireSuperAdmin: (req, res, next) => next(),
  validateSession: vi.fn(),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  deleteUserSessions: vi.fn(),
}))
vi.mock('../src/services/ldapClient.js', () => ({
  ldapClient: {
    setUserPassword: mockSetLdapPassword,
    verifyPassword: vi.fn(),
  },
}))
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetAkUser,
    getGroups: vi.fn().mockResolvedValue([]),
    setPassword: vi.fn(),
  },
}))
vi.mock('../src/services/emailService.js', () => ({
  sendPasswordCreationEmail: vi.fn().mockResolvedValue({ success: true, messageId: 'red-1' }),
  sendPasswordResetEmail: vi.fn().mockResolvedValue({ success: true, messageId: 'red-2' }),
  sendBulkPasswordEmails: vi.fn(),
}))
vi.mock('../src/services/authorizer.js', () => ({ resolveRole: vi.fn() }))
vi.mock('../src/services/config.js', () => ({
  getServiceConfig: vi.fn().mockResolvedValue({}),
  SERVICE_AUTHENTIK: 'authentik',
}))
vi.mock('../src/services/jwtVerifier.js', () => ({ verifyIdToken: vi.fn() }))

let inviteRouter
let authRouter

beforeEach(async () => {
  vi.resetModules()
  ;[mockInvite, mockForceReset, mockSelfService, mockTempPassword, mockPoolQuery, mockGetAkUser, mockSetLdapPassword]
    .forEach((m) => m.mockReset())
  mockPoolQuery.mockResolvedValue({ rows: [], rowCount: 0 })
  mockGetAkUser.mockResolvedValue(null)
  mockSetLdapPassword.mockResolvedValue({ success: false, error: 'boom', errorMessage: 'LDAP down' })
  inviteRouter = (await import('../src/routes/invite.js')).inviteRouter
  authRouter = (await import('../src/routes/auth.js')).authRouter
})

function handlerFor(router, path, method = 'post') {
  const route = router.stack.find((r) => r.route && r.route.path === path && r.route.methods[method])
  expect(route, `no ${method.toUpperCase()} route for ${path}`).toBeTruthy()
  return route.route.stack.at(-1).handle
}

function makeRes() {
  const json = vi.fn()
  const status = vi.fn(() => ({ json }))
  return { status, json }
}

function body(res) {
  expect(res.json).toHaveBeenCalled()
  return res.json.mock.calls[0][0]
}

const vendorReq = (over = {}) => ({
  params: {},
  body: {},
  user: { username: 'admin1' },
  headers: {},
  cookies: {},
  ...over,
})

describe('POST /invite/force-reset/:username', () => {
  it('returns 502 when the force-reset email cannot be sent', async () => {
    mockForceReset.mockResolvedValue({ success: false, emailSent: false, locked: false, error: 'SMTP down' })
    const res = makeRes()
    await handlerFor(inviteRouter, '/force-reset/:username')(
      vendorReq({ params: { username: 'thabo' } }), res, () => {},
    )
    expect(res.status).toHaveBeenCalledWith(502)
    expect(body(res)).toMatchObject({ success: false, locked: false, emailSent: false, error: 'SMTP down' })
  })

  it('reports the lock in the force-reset response', async () => {
    mockForceReset.mockResolvedValue({ success: true, emailSent: true, locked: true, sessionsRevoked: 3, email: 'a@b.c', error: null })
    const res = makeRes()
    await handlerFor(inviteRouter, '/force-reset/:username')(
      vendorReq({ params: { username: 'thabo' } }), res, () => {},
    )
    expect(res.status).not.toHaveBeenCalledWith(502)
    expect(body(res)).toMatchObject({ locked: true, sessionsRevoked: 3 })
    expect(body(res).message).toBe('Password reset email sent to a@b.c Account locked.')
  })

  it('does not claim the account is locked when the lock failed after a successful send', async () => {
    mockForceReset.mockResolvedValue({ success: true, emailSent: true, locked: false, sessionsRevoked: 0, email: 'a@b.c', error: 'LDAP boom' })
    const res = makeRes()
    await handlerFor(inviteRouter, '/force-reset/:username')(
      vendorReq({ params: { username: 'thabo' } }), res, () => {},
    )
    expect(res.status).not.toHaveBeenCalledWith(502)
    expect(body(res)).toMatchObject({ success: true, locked: false })
    expect(body(res).message).toBe('Password reset email sent to a@b.c Account not locked — LDAP boom')
  })

  it('returns 200 without claiming a lock when emailSent, not locked, and no lock error', async () => {
    mockForceReset.mockResolvedValue({ success: true, emailSent: true, locked: false, sessionsRevoked: 0, email: 'a@b.c', error: null })
    const res = makeRes()
    await handlerFor(inviteRouter, '/force-reset/:username')(
      vendorReq({ params: { username: 'thabo' } }), res, () => {},
    )
    // Handler responds via res.json (implicit 200); no error status may be set.
    expect(res.status).not.toHaveBeenCalledWith(502)
    expect(res.status.mock.calls.every(([code]) => code < 400)).toBe(true)
    const b = body(res)
    expect(b).toMatchObject({ success: true, locked: false, sessionsRevoked: 0, email: 'a@b.c' })
    expect(b.message).toContain('Account not locked')
    expect(b.message).not.toContain('Account locked.')
  })
})

describe('POST /invite/send/:username', () => {
  it('sends a single invite through the pipeline', async () => {
    mockInvite.mockResolvedValue({
      success: true, emailSent: true, email: 'a@b.c', token: 'tok', expiresAt: '2099-01-01', messageId: 'm-1', error: null,
    })
    const res = makeRes()
    await handlerFor(inviteRouter, '/send/:username')(
      vendorReq({ params: { username: 'thabo' } }), res, () => {},
    )
    expect(mockInvite).toHaveBeenCalledWith({ username: 'thabo', createdBy: 'admin1' })
    expect(body(res)).toMatchObject({
      success: true, username: 'thabo', email: 'a@b.c', messageId: 'm-1',
      message: 'Password invite sent to a@b.c',
    })
  })

  it('returns 502 when the invite email cannot be sent', async () => {
    mockInvite.mockResolvedValue({
      success: false, emailSent: false, email: 'a@b.c', token: null, expiresAt: null, messageId: null, error: 'SMTP down',
    })
    const res = makeRes()
    await handlerFor(inviteRouter, '/send/:username')(
      vendorReq({ params: { username: 'thabo' } }), res, () => {},
    )
    expect(res.status).toHaveBeenCalledWith(502)
    expect(body(res)).toMatchObject({ success: false, email: 'a@b.c', error: 'SMTP down' })
  })
})

describe('POST /invite/send-bulk', () => {
  it('does not abort the batch when one invite fails to send', async () => {
    mockInvite
      .mockResolvedValueOnce({ success: true, emailSent: true, email: 'a@b.c' })
      .mockResolvedValueOnce({ success: false, emailSent: false, error: 'SMTP down' })
    const res = makeRes()
    await handlerFor(inviteRouter, '/send-bulk')(
      vendorReq({ body: { usernames: ['thabo', 'lerato'] } }), res, () => {},
    )
    const b = body(res)
    expect(b).toMatchObject({ total: 2, successful: 1, failed: 1 })
    expect(b.results.map((r) => r.username)).toEqual(['thabo', 'lerato'])
    expect(b.results[0]).toMatchObject({ username: 'thabo', success: true, email: 'a@b.c' })
    expect(b.results[1]).toMatchObject({ username: 'lerato', success: false, error: 'SMTP down' })
  })
})

describe('POST /auth/generate-temp-password', () => {
  it('returns tempPassword (not password) on success', async () => {
    mockTempPassword.mockResolvedValue({
      success: true, password: 'Swift-River-4821!', emailSent: true, email: 'a@b.c', error: null,
    })
    const res = makeRes()
    await handlerFor(authRouter, '/generate-temp-password')(
      vendorReq({ body: { username: 'thabo' } }), res, () => {},
    )
    const b = body(res)
    expect(b).toMatchObject({
      success: true, username: 'thabo', tempPassword: 'Swift-River-4821!', email: 'a@b.c', emailSent: true,
    })
    expect(b.password).toBeUndefined()
    expect(typeof b.message).toBe('string')
    expect(Object.keys(b).sort()).toEqual(['email', 'emailSent', 'message', 'success', 'tempPassword', 'username'])
  })

  it('returns 502 when tempPassword reports failure', async () => {
    mockTempPassword.mockResolvedValue({
      success: false, password: null, emailSent: false, email: 'a@b.c', error: 'SMTP down',
    })
    const res = makeRes()
    await handlerFor(authRouter, '/generate-temp-password')(
      vendorReq({ body: { username: 'thabo' } }), res, () => {},
    )
    expect(res.status).toHaveBeenCalledWith(502)
    expect(body(res)).toMatchObject({
      success: false, emailSent: false, password: null, username: 'thabo', error: 'SMTP down',
    })
  })
})

describe('self-service routes', () => {
  const expected = { success: true, message: 'If the user exists, a reset email has been sent' }

  async function runAuth(path, reqBody) {
    const res = makeRes()
    await handlerFor(authRouter, path)(vendorReq({ body: reqBody }), res, () => {})
    return res
  }

  it('forgot-password returns an identical body on hit and on miss', async () => {
    mockSelfService.mockResolvedValueOnce({ success: true, emailSent: true })
    const hit = body(await runAuth('/forgot-password', { username: 'thabo' }))
    mockSelfService.mockResolvedValueOnce({ success: true, emailSent: false })
    const miss = body(await runAuth('/forgot-password', { username: 'ghost' }))
    expect(hit).toEqual(expected)
    expect(miss).toEqual(expected)
    expect(hit).toEqual(miss)
  })

  it('resend-reset-token returns the identical body on hit and on miss', async () => {
    mockSelfService.mockResolvedValueOnce({ success: true, emailSent: true })
    const hit = body(await runAuth('/resend-reset-token', { email: 'a@b.c' }))
    mockSelfService.mockResolvedValueOnce({ success: true, emailSent: false })
    const miss = body(await runAuth('/resend-reset-token', {}))
    expect(hit).toEqual(expected)
    expect(miss).toEqual(expected)
  })

  it('forgot-password returns the identical body when the service throws', async () => {
    mockSelfService.mockRejectedValueOnce(new Error('db exploded'))
    const res = await runAuth('/forgot-password', { username: 'thabo' })
    expect(res.status).not.toHaveBeenCalledWith(500)
    expect(body(res)).toEqual(expected)
    expect(body(res)).not.toHaveProperty('emailSent')
    expect(body(res)).not.toHaveProperty('error')
  })
})
