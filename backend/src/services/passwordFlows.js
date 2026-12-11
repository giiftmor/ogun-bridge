import crypto from 'crypto'
import { pool } from '../lib/db.js'
import { sendPasswordCreationEmail } from './emailService.js'
import { ldapClient } from './ldapClient.js'
import { authentikClient } from './authentikClient.js'
import { deleteUserSessions } from '../middleware/auth.js'
import { AppError } from '../utils/AppError.js'

export const TOKEN_KINDS = ['invite', 'force_reset', 'self_service', 'temp']
export const DEFAULT_TTL_HOURS = { invite: 168, force_reset: 24, self_service: 24, temp: 24 }
export const PLACEHOLDER_HASH = '$2a$10$placeholderfordummyuseonly'

export async function issueToken({ username, kind, ttlHours, createdBy = null }) {
  if (!TOKEN_KINDS.includes(kind)) {
    throw new AppError('VALIDATION_ERROR', 'Unknown token kind')
  }

  const hours = ttlHours ?? DEFAULT_TTL_HOURS[kind]
  const token = crypto.randomBytes(32).toString('hex')

  await pool.query('DELETE FROM password_reset_tokens WHERE username = $1', [username])

  const result = await pool.query(
    `INSERT INTO password_reset_tokens (username, token, expires_at, kind, created_by)
     VALUES ($1, $2, NOW() + ($3 || ' hours')::interval, $4, $5)
     RETURNING expires_at`,
    [username, token, hours, kind, createdBy]
  )

  return { token, expiresAt: result.rows[0].expires_at }
}

export function buildLink(token) {
  const appUrl = (process.env.APP_URL || 'https://ogun.spectres.co.za').replace(/\/+$/, '')
  return appUrl + '/create-password/' + token
}

export async function sendFlowEmail({ to, username, name = null, token, altEmail = null, services = [], kind }) {
  return sendPasswordCreationEmail(to, username, name, token, altEmail, services, { kind })
}

// Rotate the password on both backends to a caller-supplied secret.
// LDAP runs first: a hard LDAP failure never leaves a rotated Authentik secret behind.
// The secret itself is never returned, logged or audited.
export async function rotatePassword(username, password) {
  let ldapResult
  try {
    ldapResult = await ldapClient.setUserPassword(username, password)
  } catch (error) {
    return {
      ldap: false,
      ldapSkipped: false,
      authentik: false,
      error: error.message || String(error),
    }
  }

  let ldap = false
  let ldapSkipped = false
  if (ldapResult?.success) {
    ldap = true
  } else if (ldapResult?.error === 'dn-not-found') {
    // No LDAP entry: the user may exist only in Authentik. Not a failure.
    ldapSkipped = true
  } else {
    return {
      ldap: false,
      ldapSkipped: false,
      authentik: false,
      error: ldapResult?.errorMessage || 'LDAP password rotation failed',
    }
  }

  let authentik = false
  let error = null
  try {
    const user = await authentikClient.getUserByUsername(username)
    // A user with no Authentik pk counts as rotated: there is nothing to rotate.
    if (!user?.pk) {
      authentik = true
    } else {
      await authentikClient.setPassword(user.pk, password)
      authentik = true
    }
  } catch (err) {
    authentik = false
    error = err.message || String(err)
  }

  return { ldap, ldapSkipped, authentik, error }
}

// Revoke every live session for a user in Authentik and in Ogun's own store.
// Counts are kept for whichever side actually succeeded; `error` is a short
// string when either side failed, null otherwise. Both sides are always
// attempted.
export async function revokeSessions(username) {
  let authentik = 0
  let ogun = 0
  const failures = []

  try {
    const user = await authentikClient.getUserByUsername(username)
    if (user?.pk) {
      const result = await authentikClient.revokeUserSessions(user.pk)
      authentik = result?.revoked || 0
      if ((result?.failed || 0) > 0) {
        failures.push(result.failed + ' session(s) could not be revoked')
      }
    }
  } catch (error) {
    failures.push('Authentik revocation failed: ' + (error.message || String(error)))
  }

  try {
    const result = await pool.query('SELECT id FROM auth_users WHERE username = $1', [username])
    const userId = result?.rows?.[0]?.id
    if (userId != null) {
      ogun = (await deleteUserSessions(userId)) || 0
    }
  } catch (error) {
    failures.push('Ogun revocation failed: ' + (error.message || String(error)))
  }

  return { authentik, ogun, error: failures.length > 0 ? failures.join('; ') : null }
}

// Kill a user's old password: rotate both backends to a random secret, then
// revoke every live session. The secret is discarded, never returned.
// No rollback: a partial rotation is reported and left for the next action to heal.
// A revocation failure does not un-lock — the old password is already dead —
// but it is reported in `error`.
export async function lockAccount(username) {
  const secret = crypto.randomBytes(32).toString('base64url')

  const rotation = await rotatePassword(username, secret)
  const ldapRotated = rotation.ldap || rotation.ldapSkipped
  const locked = ldapRotated && rotation.authentik
  let error = rotation.error || null

  let sessionsRevoked = 0
  if (locked) {
    try {
      const sessions = await revokeSessions(username)
      sessionsRevoked = (sessions.authentik || 0) + (sessions.ogun || 0)
      if (!error && sessions.error) error = sessions.error
    } catch (err) {
      if (!error) error = err.message || String(err)
    }
  }

  return {
    locked,
    sessionsRevoked,
    ldapRotated,
    authentikRotated: rotation.authentik,
    error,
  }
}
