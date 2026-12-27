import crypto from 'crypto'

export function hashPasswordLDAP(password, salt = crypto.randomBytes(8)) {
  const hash = crypto.createHash('sha1')
    .update(Buffer.concat([Buffer.from(password), salt]))
    .digest()
  return '{SSHA}' + Buffer.concat([hash, salt]).toString('base64')
}

export function parseSSHA(ssha) {
  if (typeof ssha !== 'string' || !ssha.startsWith('{SSHA}')) {
    throw new Error('Not an SSHA password')
  }
  const raw = Buffer.from(ssha.slice('{SSHA}'.length), 'base64')
  return { hash: raw.subarray(0, 20), salt: raw.subarray(20) }
}
