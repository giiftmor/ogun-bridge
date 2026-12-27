import crypto from 'crypto'
import { pool } from '../lib/db.js'
import { sendPasswordCreationEmail } from './emailService.js'
import { ldapClient } from './ldapClient.js'
import { authentikClient } from './authentikClient.js'
import { deleteUserSessions } from '../middleware/auth.js'
import { AppError } from '../utils/AppError.js'
import { createAuditLog } from './auditService.js'
import { ensureUserProfile, updateUserProfile } from './userProfileService.js'
import { logger } from '../utils/logger.js'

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

function getAccessMethod(serviceType) {
  const methods = {
    web: 'Login with your Ogun Bridge credentials',
    vpn: 'WireGuard config from administrator',
    api: 'API credentials from administrator',
    database: 'Database credentials from administrator',
  }
  return methods[serviceType] || 'Contact administrator for access'
}

// Services a user can reach, derived from their Authentik groups.
// Copied from routes/invite.js getUserServicesFromAuthentik; the route copy
// is deleted when the routes are rewired. Never throws: [] on any failure.
export async function getServicesForUser(username) {
  try {
    const aUser = await authentikClient.getUserByUsername(username)
    if (!aUser) {
      logger.info('User not found in Authentik', { username })
      return []
    }

    const allGroups = await authentikClient.getGroups()
    const userGroups = allGroups.filter(g =>
      g.users && aUser.pk && g.users.includes(aUser.pk)
    ).map(g => g.name)

    if (userGroups.length === 0) {
      logger.info('No groups found for user in Authentik', { username })
      return []
    }

    const servicesResult = await pool.query(
      `SELECT service_name, service_url, service_type, description, icon
       FROM group_services
       WHERE group_name = ANY($1) AND is_active = true AND is_public = true
       ORDER BY service_name`,
      [userGroups]
    )

    return servicesResult.rows.map(row => ({
      id: row.service_name.toLowerCase().replace(/\s+/g, '-'),
      name: row.service_name,
      url: row.service_url,
      type: row.service_type,
      description: row.description,
      icon: row.icon || 'default',
      accessMethod: getAccessMethod(row.service_type),
    }))
  } catch (error) {
    logger.error('Error fetching user services from Authentik:', { error: error.message, username })
    return []
  }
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

// --- Identity helpers ---

// The Authentik user and the address a flow email should go to:
// attributes.alt_email when present, otherwise the primary email.
export async function resolveRecipient(username) {
  const aUser = await authentikClient.getUserByUsername(username)
  if (!aUser) {
    throw new AppError('NOT_FOUND', 'User not found in Authentik')
  }
  const email = aUser.attributes?.alt_email || aUser.email || null
  if (!email) {
    throw new AppError('VALIDATION_ERROR', 'User has no email address')
  }
  return { aUser, email }
}

// False only when a local row exists carrying the invite placeholder hash.
// A missing row and the OIDC sentinel '*' both count as usable: declaring
// an account passwordless when it is not would leave a live credential behind.
export async function hasUsablePassword(username) {
  const result = await pool.query(
    'SELECT password_hash FROM auth_users WHERE username = $1',
    [username]
  )
  const row = result?.rows?.[0]
  if (!row) return true
  return row.password_hash !== PLACEHOLDER_HASH
}

export async function ensureLocalUser(username, email) {
  await pool.query(
    'INSERT INTO auth_users (username, password_hash, email, role, active) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (username) DO NOTHING',
    [username, PLACEHOLDER_HASH, email, 'viewer', true]
  )
  const result = await pool.query('SELECT id FROM auth_users WHERE username = $1', [username])
  return result?.rows?.[0]?.id ?? null
}

// --- Temporary passwords ---

const TEMP_ADJECTIVES = [
  'swift', 'brave', 'bright', 'calm', 'eager', 'gentle', 'happy', 'rapid',
  'sunny', 'vivid', 'bold', 'keen', 'lucid', 'merry', 'noble', 'prime',
  'proud', 'quick', 'silent', 'steady', 'sturdy', 'tender', 'wise', 'young',
]
const TEMP_NOUNS = [
  'river', 'stone', 'ember', 'falcon', 'cloud', 'forest', 'harbor', 'island',
  'juniper', 'kettle', 'lantern', 'meadow', 'mosaic', 'nutmeg', 'ocean', 'pebble',
  'quartz', 'raven', 'saddle', 'summit', 'timber', 'tundra', 'velvet', 'zephyr',
]

function capitalise(word) {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

// Readable-aloud break-glass password, e.g. Swift-River-4821!
// Always satisfies the password policy: >= 10 chars, upper, lower, number, '!'.
export function generateTempPassword() {
  const adj = TEMP_ADJECTIVES[crypto.randomInt(TEMP_ADJECTIVES.length)]
  const noun = TEMP_NOUNS[crypto.randomInt(TEMP_NOUNS.length)]
  return `${capitalise(adj)}-${capitalise(noun)}-${crypto.randomInt(1000, 10000)}!`
}

async function stampTempPasswordMarker(aUser) {
  await authentikClient.updateUser(aUser.pk, {
    attributes: {
      ...(aUser.attributes || {}),
      ogun_temp_password_set_at: new Date().toISOString(),
    },
  })
}

// Remove the temp-password marker after a real password is set, so the
// 72-hour sweep does not rotate the user's new password out from under them.
// Never throws: a failed cleanup must never fail a password change.
export async function clearTempMarker(username) {
  try {
    const aUser = await authentikClient.getUserByUsername(username)
    if (!aUser) return false
    const attributes = { ...(aUser.attributes || {}) }
    delete attributes.ogun_temp_password_set_at
    await authentikClient.updateUser(aUser.pk, { attributes })
    return true
  } catch (error) {
    logger.warn('Failed to clear temp password marker', {
      username, error: error?.message || String(error),
    })
    return false
  }
}

// Break-glass: the link email goes out before the password is touched, so a
// failed send never leaves the user with an unusable password and no link.
// A rotation failure after a successful send still leaves the user the link,
// and the plaintext is withheld from the caller in that case.
export async function tempPassword({ username, createdBy = null }) {
  const { aUser, email } = await resolveRecipient(username)
  const altEmail = aUser.attributes?.alt_email || null
  const password = generateTempPassword()
  const { token } = await issueToken({ username, kind: 'temp', createdBy })
  const services = await getServicesForUser(username)
  let result
  try {
    result = await sendFlowEmail({
      to: email, username, name: aUser.name, token, altEmail, services, kind: 'temp',
    })
  } catch (error) {
    result = { success: false, error: error.message || String(error) }
  }

  if (!result?.success) {
    await pool.query('DELETE FROM password_reset_tokens WHERE token = $1', [token])
    return {
      success: false,
      password: null,
      emailSent: false,
      email,
      error: result?.error || 'Failed to send temp password email',
    }
  }

  const rotation = await rotatePassword(username, password)
  const ldapOk = rotation.ldap || rotation.ldapSkipped
  if (!ldapOk || !rotation.authentik) {
    const error = rotation.error || 'Failed to rotate password'
    logger.error('Temp password rotation failed after email sent', { username, error })
    return { success: false, password: null, emailSent: true, email, error }
  }

  // Post-rotation bookkeeping must never fail the flow: the credential has
  // already changed and the link is mailed. Warn and still succeed.
  try {
    await stampTempPasswordMarker(aUser)
  } catch (error) {
    logger.warn('Failed to stamp temp password marker after rotation', {
      username, error: error.message || String(error),
    })
  }

  try {
    await createAuditLog({
      action: 'password_temp_generated',
      actor: createdBy || 'api',
      entity_type: 'user',
      entity_id: username,
      changes: { email, altEmail },
      source: 'api',
      success: true,
    })
  } catch (error) {
    logger.warn('Failed to audit temp password generation', {
      username, error: error.message || String(error),
    })
  }

  return { success: true, password, emailSent: true, email, error: null }
}

// Used by the sweep: send the link first, then rotate to a random secret
// nobody knows. Never rotates when there is no deliverable email — the user
// would be locked out with nobody able to tell them the new password.
export async function rotateToRandomAndSendLink(username) {
  let aUser
  let email
  try {
    ;({ aUser, email } = await resolveRecipient(username))
  } catch (error) {
    logger.warn('Skipping temp-password retirement: no deliverable email', {
      username, error: error.message || String(error),
    })
    return { rotated: false, emailSent: false }
  }
  const altEmail = aUser.attributes?.alt_email || null
  const { token } = await issueToken({ username, kind: 'temp' })
  const services = await getServicesForUser(username)
  let result
  try {
    result = await sendFlowEmail({
      to: email, username, name: aUser.name, token, altEmail, services, kind: 'temp',
    })
  } catch (error) {
    result = { success: false, error: error.message || String(error) }
  }

  if (!result?.success) {
    await pool.query('DELETE FROM password_reset_tokens WHERE token = $1', [token])
    return { rotated: false, emailSent: false }
  }

  const secret = crypto.randomBytes(32).toString('base64url')
  const rotation = await rotatePassword(username, secret)
  const ldapOk = rotation.ldap || rotation.ldapSkipped
  if (!ldapOk || !rotation.authentik) {
    logger.error('Temp password rotation failed after email sent', {
      username, error: rotation.error || 'Failed to rotate password',
    })
    return { rotated: false, emailSent: true }
  }

  // Post-rotation bookkeeping must never fail the flow (see tempPassword).
  try {
    const sessions = await revokeSessions(username)
    if (sessions.error) {
      logger.warn('Failed to revoke sessions after temp password retirement', {
        username, authentik: sessions.authentik, ogun: sessions.ogun, error: sessions.error,
      })
    }
  } catch (error) {
    logger.warn('Failed to revoke sessions after temp password retirement', {
      username, error: error?.message || String(error),
    })
  }
  try {
    await stampTempPasswordMarker(aUser)
  } catch (error) {
    logger.warn('Failed to stamp temp password marker after rotation', {
      username, error: error.message || String(error),
    })
  }
  return { rotated: true, emailSent: true }
}

// Retire temp passwords older than 72 hours. Failures are logged and the
// sweep moves on; a rotation failure leaves the marker untouched, so the
// next run retries.
export async function sweepExpiredTempPasswords() {
  const users = await authentikClient.getAllUsers()
  const cutoff = Date.now() - 72 * 3600 * 1000
  let rotated = 0
  for (const user of users || []) {
    const stampedAt = user?.attributes?.ogun_temp_password_set_at
    if (!stampedAt) continue
    const stampedMs = Date.parse(stampedAt)
    if (Number.isNaN(stampedMs) || stampedMs >= cutoff) continue
    try {
      const r = await rotateToRandomAndSendLink(user.username)
      if (r.rotated) rotated++
    } catch (error) {
      logger.error('Failed to retire expired temp password', {
        username: user.username, error: error.message || String(error),
      })
    }
  }
  return { rotated }
}

export function startTempPasswordSweep() {
  const run = () => {
    sweepExpiredTempPasswords().catch((error) => {
      logger.error('Temp password sweep failed', { error: error.message || String(error) })
    })
  }
  const timer = setInterval(run, 6 * 3600 * 1000)
  timer.unref()
  run()
  return timer
}

// --- Flows ---

export async function invite({ username, createdBy = null }) {
  const { aUser, email } = await resolveRecipient(username)
  const altEmail = aUser.attributes?.alt_email || null
  const { token, expiresAt } = await issueToken({ username, kind: 'invite', createdBy })
  const services = await getServicesForUser(username)
  let result
  try {
    result = await sendFlowEmail({
      to: email, username, name: aUser.name, token, altEmail, services, kind: 'invite',
    })
  } catch (error) {
    await pool.query('DELETE FROM password_reset_tokens WHERE token = $1', [token])
    return {
      success: false,
      emailSent: false,
      email,
      token: null,
      expiresAt: null,
      messageId: null,
      error: error.message || String(error),
    }
  }

  if (!result?.success) {
    await pool.query('DELETE FROM password_reset_tokens WHERE token = $1', [token])
    return {
      success: false,
      emailSent: false,
      email,
      token: null,
      expiresAt: null,
      messageId: null,
      error: result?.error || 'Failed to send invite email',
    }
  }

  await ensureLocalUser(username, email)
  await ensureUserProfile(username, altEmail)
  await updateUserProfile(username, {
    email_invite_sent: true,
    email_invite_sent_at: new Date(),
  })

  await createAuditLog({
    action: 'password_invite_sent',
    actor: createdBy || 'api',
    entity_type: 'user',
    entity_id: username,
    changes: { email, altEmail },
    source: 'api',
    success: true,
  })

  return {
    success: true,
    emailSent: true,
    email,
    token,
    expiresAt,
    messageId: result.messageId,
    error: null,
  }
}

// Ordering is the point: the reset email must be deliverable before the old
// password is killed. When the send fails the token is discarded and no
// password is touched. When it succeeds, a usable old password is locked
// out; a placeholder-only account (never had a password) is left alone.
export async function forceReset({ username, createdBy = null }) {
  const { aUser, email } = await resolveRecipient(username)
  const altEmail = aUser.attributes?.alt_email || null
  const { token } = await issueToken({ username, kind: 'force_reset', createdBy })
  const services = await getServicesForUser(username)
  let result
  try {
    result = await sendFlowEmail({
      to: email, username, name: aUser.name, token, altEmail, services, kind: 'force_reset',
    })
  } catch (error) {
    result = { success: false, error: error.message || String(error) }
  }

  if (!result?.success) {
    await pool.query('DELETE FROM password_reset_tokens WHERE token = $1', [token])
    return {
      success: false,
      emailSent: false,
      locked: false,
      error: result?.error || 'Failed to send reset email',
    }
  }

  let locked = false
  let sessionsRevoked = 0
  let error = null
  if (await hasUsablePassword(username)) {
    const lockResult = await lockAccount(username)
    locked = !!lockResult.locked
    sessionsRevoked = lockResult.sessionsRevoked || 0
    error = lockResult.error || null
  }

  try {
    await createAuditLog({
      action: 'password_force_reset',
      actor: createdBy || 'api',
      entity_type: 'user',
      entity_id: username,
      changes: { email, locked, sessionsRevoked },
      source: 'api',
      success: true,
    })
  } catch (error) {
    logger.warn('Failed to audit force reset', {
      username, error: error?.message || String(error),
    })
  }

  return {
    success: true,
    emailSent: true,
    locked,
    sessionsRevoked,
    email,
    error,
  }
}

// Self-service reset request. Must never reveal whether the account exists:
// every path resolves { success: true, emailSent } and a miss sends nothing.
export async function selfService({ usernameOrEmail }) {
  try {
    let username = null
    let localEmail = null
    let aUser = null

    const byUsername = await pool.query(
      'SELECT id, username, email FROM auth_users WHERE username = $1',
      [usernameOrEmail]
    )
    if (byUsername.rows.length > 0) {
      username = byUsername.rows[0].username || usernameOrEmail
      localEmail = byUsername.rows[0].email || null
    } else {
      const byEmail = await pool.query(
        'SELECT id, username, email FROM auth_users WHERE email = $1',
        [usernameOrEmail]
      )
      if (byEmail.rows.length > 0) {
        username = byEmail.rows[0].username || null
        localEmail = byEmail.rows[0].email || usernameOrEmail
      }
    }

    if (!username) {
      aUser = await authentikClient.getUserByUsername(usernameOrEmail)
      if (aUser) username = aUser.username || usernameOrEmail
    }

    if (!username) {
      return { success: true, emailSent: false }
    }

    let email = null
    let altEmail = null
    if (aUser) {
      altEmail = aUser.attributes?.alt_email || null
      email = altEmail || aUser.email || localEmail || null
    } else {
      try {
        const resolved = await resolveRecipient(username)
        aUser = resolved.aUser
        email = resolved.email
        altEmail = aUser.attributes?.alt_email || null
      } catch {
        email = localEmail
      }
    }

    if (!email) {
      return { success: true, emailSent: false }
    }

    const { token } = await issueToken({ username, kind: 'self_service' })
    const services = await getServicesForUser(username)
    const result = await sendFlowEmail({
      to: email, username, name: aUser?.name || null, token, altEmail, services, kind: 'self_service',
    })
    return { success: true, emailSent: !!result?.success }
  } catch {
    return { success: true, emailSent: false }
  }
}
