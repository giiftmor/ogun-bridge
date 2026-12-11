import crypto from 'crypto'
import { pool } from '../lib/db.js'
import { sendPasswordCreationEmail } from './emailService.js'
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
