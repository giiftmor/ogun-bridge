import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockGetUser = vi.fn()
const mockUpdateUser = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: { getUserByUsername: mockGetUser, updateUser: mockUpdateUser },
}))
vi.mock('../src/lib/db.js', () => ({ pool: { query: vi.fn() } }))
vi.mock('../src/services/emailService.js', () => ({
  sendPasswordCreationEmail: vi.fn(), sendPasswordResetEmail: vi.fn(), sendBulkPasswordEmails: vi.fn(),
}))
vi.mock('../src/services/ldapClient.js', () => ({ ldapClient: { setUserPassword: vi.fn() } }))
vi.mock('../src/middleware/auth.js', () => ({ deleteUserSessions: vi.fn() }))

let clearTempMarker
beforeEach(async () => {
  vi.resetModules()
  mockGetUser.mockReset()
  mockUpdateUser.mockReset()
  mockUpdateUser.mockResolvedValue({})
  ;({ clearTempMarker } = await import('../src/services/passwordFlows.js'))
})

describe('clearTempMarker', () => {
  it('patches the Authentik user without the marker key', async () => {
    mockGetUser.mockResolvedValue({ pk: 9, username: 'thabo', attributes: { ogun_temp_password_set_at: 'x', dn: 'uid=thabo' } })
    const ok = await clearTempMarker('thabo')
    expect(ok).toBe(true)
    const attrs = mockUpdateUser.mock.calls[0][1].attributes
    expect(attrs).not.toHaveProperty('ogun_temp_password_set_at')
    expect(attrs.dn).toBe('uid=thabo')
  })

  it('returns false instead of throwing when Authentik is unreachable', async () => {
    mockGetUser.mockRejectedValue(new Error('down'))
    await expect(clearTempMarker('thabo')).resolves.toBe(false)
  })
})
