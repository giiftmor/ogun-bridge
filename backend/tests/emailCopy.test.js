import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockSendMail = vi.hoisted(() => vi.fn())
vi.mock('nodemailer', () => ({
  default: { createTransport: vi.fn(() => ({ sendMail: mockSendMail })) },
}))

vi.mock('../src/services/config.js', () => ({
  SERVICE_SMTP: 'smtp',
  getServiceConfig: vi.fn(async () => ({
    host: 'smtp.spectres.co.za',
    port: 587,
    secure: false,
    requireTLS: true,
    username: 'noreply@spectres.co.za',
    user: 'noreply@spectres.co.za',
    password: 'not-a-real-password',
    fromName: 'Spectres',
    fromAddress: 'noreply@spectres.co.za',
  })),
}))

vi.mock('../src/lib/db.js', () => ({ pool: { query: vi.fn() } }))

const EXPECTED = {
  invite: {
    subject: 'Your Spectres account is ready',
    heading: 'Welcome to Spectres. An account has been created for you.',
    button: 'Create Your Password',
    textCta: 'create your password',
  },
  force_reset: {
    subject: 'Set a new Spectres password',
    heading: 'Your password has been reset. Choose a new one to continue.',
    button: 'Choose a New Password',
    textCta: 'choose a new password',
  },
  self_service: {
    subject: 'Set a new Spectres password',
    heading: 'We received a request to reset your password.',
    button: 'Choose a New Password',
    textCta: 'choose a new password',
  },
  temp: {
    subject: 'Your temporary Spectres password',
    heading: 'A temporary password was issued for your account. Set a permanent one now.',
    button: 'Set a Permanent Password',
    textCta: 'set a permanent password',
  },
}

let emailService

beforeEach(async () => {
  vi.resetModules()
  mockSendMail.mockReset()
  mockSendMail.mockResolvedValue({ messageId: 'm1' })
  vi.stubEnv('APP_URL', 'https://ogun.spectres.co.za')
  emailService = await import('../src/services/emailService.js')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

async function sendWithKind(kind) {
  const result = await emailService.sendPasswordCreationEmail(
    'a@b.c', 'thabo', 'Thabo', 'tok123', null, [], { kind }
  )
  expect(result).toEqual({ success: true, messageId: 'm1' })
  expect(mockSendMail).toHaveBeenCalledTimes(1)
  return mockSendMail.mock.calls[0][0]
}

describe('sendPasswordCreationEmail copy variants', () => {
  for (const [kind, exp] of Object.entries(EXPECTED)) {
    it(`renders ${kind} subject, HTML heading, HTML button and plain-text body`, async () => {
      const msg = await sendWithKind(kind)

      expect(msg.subject).toBe(exp.subject)
      expect(msg.html).toContain('<p>' + exp.heading + '</p>')
      expect(msg.html).toContain('>' + exp.button + '</a>')
      expect(msg.text).toContain(exp.heading)
      expect(msg.text).toContain('to ' + exp.textCta + '.')
    })
  }

  it('plain-text body differs per kind and is not invite wording for non-invites', async () => {
    const texts = {}
    for (const kind of Object.keys(EXPECTED)) {
      mockSendMail.mockClear()
      texts[kind] = (await sendWithKind(kind)).text
    }

    expect(new Set(Object.values(texts)).size).toBe(4)
    for (const kind of ['force_reset', 'self_service', 'temp']) {
      expect(texts[kind]).not.toContain('account has been created')
    }
  })
})
