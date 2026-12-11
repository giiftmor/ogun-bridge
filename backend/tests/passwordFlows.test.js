import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockSend = vi.fn()
vi.mock('../src/services/emailService.js', () => ({
  sendPasswordCreationEmail: mockSend,
  sendPasswordResetEmail: vi.fn(),
  sendBulkPasswordEmails: vi.fn(),
}))

let flows
beforeEach(async () => {
  vi.resetModules()
  mockQuery.mockReset()
  mockSend.mockReset()
  mockQuery.mockResolvedValue({ rows: [{ expires_at: new Date('2026-12-11T00:00:00Z') }], rowCount: 1 })
  mockSend.mockResolvedValue({ success: true, messageId: 'm1' })
  flows = await import('../src/services/passwordFlows.js')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('issueToken', () => {
  it('deletes prior tokens then inserts one with the kind and a 64-char token', async () => {
    const { token } = await flows.issueToken({ username: 'thabo', kind: 'force_reset' })
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(mockQuery).toHaveBeenCalledTimes(2)
    expect(mockQuery.mock.calls[0][0]).toMatch(/DELETE FROM password_reset_tokens/)
    const [sql, params] = mockQuery.mock.calls[1]
    expect(sql).toMatch(/INSERT INTO password_reset_tokens/)
    expect(params[0]).toBe('thabo')
    expect(params[1]).toBe(token)
    expect(params).toContain('force_reset')
  })

  it('rejects an unknown kind', async () => {
    await expect(flows.issueToken({ username: 'thabo', kind: 'nope' })).rejects.toThrow(/kind/i)
  })

  it('uses the documented TTL when none is passed', async () => {
    await flows.issueToken({ username: 'thabo', kind: 'invite' })
    expect(mockQuery.mock.calls[1][1]).toContain(168)
  })
})

describe('buildLink', () => {
  it('points at the create-password page under APP_URL', () => {
    vi.stubEnv('APP_URL', 'https://ogun.spectres.co.za')
    expect(flows.buildLink('abc')).toBe('https://ogun.spectres.co.za/create-password/abc')
  })

  it('strips a trailing slash from APP_URL', () => {
    vi.stubEnv('APP_URL', 'https://ogun.spectres.co.za/')
    expect(flows.buildLink('abc')).toBe('https://ogun.spectres.co.za/create-password/abc')
  })
})

describe('sendFlowEmail', () => {
  it('passes the kind through so the template can pick its copy', async () => {
    const result = await flows.sendFlowEmail({
      to: 'a@b.c', username: 'thabo', name: 'Thabo', token: 't', kind: 'force_reset', services: [],
    })
    expect(result.success).toBe(true)
    expect(mockSend.mock.calls[0][6]).toEqual({ kind: 'force_reset' })
  })
})
