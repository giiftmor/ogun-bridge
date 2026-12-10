# Password & User Flow Consolidation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collapse Ogun's four password paths into one token pipeline, turn force-reset into a real account lock, and restyle Authentik so sign-in looks like Ogun.

**Architecture:** A new `backend/src/services/passwordFlows.js` owns token issuance, link building, email dispatch, password rotation across 389 DS + Authentik, and session revocation. Routes become thin delegators. Authentik is re-branded by an idempotent script that PATCHes one brand and one flow title.

**Tech Stack:** Node 26 (ESM), Vitest 4.1.6, Express, `ldapts`, PostgreSQL, Authentik 2026.11 REST API, React + Tailwind frontend.

**Spec:** `docs/superpowers/specs/2026-12-10-password-flows-design.md`

## Global Constraints

- ESM only. `node --check <file>` validates syntax without running.
- Tests: `cd backend && npx vitest run <path>`. `tests/setup.js` already mocks the logger.
- Mock dependencies with `vi.mock('../src/lib/db.js', () => ({ pool: { query: mockPoolQuery } }))` and `vi.mock('../src/services/<x>.js', ...)`; reset with `vi.mockReset()` + `vi.resetModules()` in `beforeEach`.
- `AppError` signature is `new AppError(CODE, message)` from `../src/utils/AppError.js`.
- DB changes are additive only: `ALTER TABLE … ADD COLUMN IF NOT EXISTS`.
- Link base: `process.env.APP_URL || 'https://ogun.spectres.co.za'`, path `/create-password/<token>`.
- Tokens: 32 random bytes, hex, 64 chars. TTLs — invite 168h, force_reset 24h, self_service 24h, temp 24h.
- Password policy is `PASSWORD_POLICY` in `src/routes/password.js` (minLength 10, upper, lower, number, special, no spaces). Never change it.
- Placeholder hash constant: `'$2a$10$placeholderfordummyuseonly'`.
- Authentik IDs: brand `54af68ac-72ec-4f62-a61b-81b4412ac421` (`auth.spectres.co.za`), flow slug `default-authentication-flow`.
- Never use `localhost`/`127.0.0.1` in code, config, or URLs. Never run `npm run dev`.
- Do not touch the `password-ldap/`, `mobile-ui/`, `password-history/` submodules. Do not `git add -A`; `frontend/src/pages/UserBrowser.jsx` has pre-existing uncommitted work — read it before editing and stage only the intended file.
- Commit convention: `feat(password-flows): …`, `fix(password-flows): …`, `chore(auth): …`.

## Review Focus

1. **Email delivery fails during a force reset** — the account must stay unlocked and the token must be discarded. Pinned in Task 3.
2. **Authentik rotation fails while LDAP rotation succeeds** — must report `locked: false`, because `InbuiltBackend` is checked before `LDAPBackend` and the old password would still authenticate. Pinned in Task 2.
3. **User exists in Authentik with no 389 DS entry** — `dn-not-found` is not a failure; the lock still applies through Authentik. Pinned in Task 2.
4. **Unknown username on self-service** — returns the generic success message, never reveals existence. Pinned in Task 3.
5. **Temp password older than 72 hours** — no longer valid; a fresh link is emailed. Pinned in Task 4.

---

### Task 1: Token store, links, and email copy

**Files:**
- Create: `backend/src/services/passwordFlows.js`
- Modify: `backend/src/lib/db.js:461-475` (add two columns after the existing `ALTER TABLE`s)
- Modify: `backend/src/services/emailService.js:155` (`sendPasswordCreationEmail` gains a copy variant)
- Test: `backend/tests/passwordFlows.test.js`

**Interfaces:**
- Produces: `TOKEN_KINDS: string[]`, `DEFAULT_TTL_HOURS: Record<string, number>`, `PLACEHOLDER_HASH: string`, `issueToken({ username, kind, ttlHours, createdBy }) -> Promise<{ token, expiresAt }>`, `buildLink(token) -> string`, `sendFlowEmail({ to, username, name, token, altEmail, services, kind }) -> Promise<{ success, messageId, error }>`.

- [ ] **Step 1: Write the failing test**

```js
// backend/tests/passwordFlows.test.js
import { describe, it, expect, vi, beforeEach } from 'vitest'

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
    process.env.APP_URL = 'https://ogun.spectres.co.za'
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run tests/passwordFlows.test.js`
Expected: FAIL — `Cannot find module '../src/services/passwordFlows.js'`.

- [ ] **Step 3: Add the schema columns**

In `src/lib/db.js`, directly after the existing `ALTER TABLE user_profiles … email_invite_sent_at` lines:

```sql
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS kind VARCHAR(32) DEFAULT 'invite';
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS created_by VARCHAR(255);
```

- [ ] **Step 4: Implement `passwordFlows.js`**

```js
export const TOKEN_KINDS = ['invite', 'force_reset', 'self_service', 'temp']
export const DEFAULT_TTL_HOURS = { invite: 168, force_reset: 24, self_service: 24, temp: 24 }
export const PLACEHOLDER_HASH = '$2a$10$placeholderfordummyuseonly'

export async function issueToken({ username, kind, ttlHours, createdBy = null }) { … }
export function buildLink(token) { … }
export async function sendFlowEmail({ to, username, name = null, token, altEmail = null, services = [], kind }) { … }
```

`issueToken`: throw `new AppError('VALIDATION_ERROR', 'Unknown token kind')` when `kind` is not in `TOKEN_KINDS`; TTL defaults to `DEFAULT_TTL_HOURS[kind]`; token is `crypto.randomBytes(32).toString('hex')`; `DELETE` then `INSERT … NOW() + ($3 || ' hours')::interval … RETURNING expires_at`. Params order: `[username, token, ttlHours, kind, createdBy]`.

`sendFlowEmail`: `return sendPasswordCreationEmail(to, username, name, token, altEmail, services, { kind })`.

- [ ] **Step 5: Add copy variants to `sendPasswordCreationEmail`**

Signature becomes `(to, username, name, token, altEmail, services, options = {})`. Add three maps keyed by `options.kind || 'invite'`:

| kind | subject | heading | button |
|---|---|---|---|
| `invite` | `Your Spectres account is ready` | `Welcome to Spectres. An account has been created for you.` | `Create Your Password` |
| `force_reset` | `Set a new Spectres password` | `Your password has been reset. Choose a new one to continue.` | `Choose a New Password` |
| `self_service` | `Set a new Spectres password` | `We received a request to reset your password.` | `Choose a New Password` |
| `temp` | `Your temporary Spectres password` | `A temporary password was issued for your account. Set a permanent one now.` | `Set a Permanent Password` |

While in the file, restyle the template to the design tokens: accent line `#667eea` → `#C3125C`, CTA background `#1a1a1a` → `#C3125C`, font stack gains `'Inter', ` at the front. Do not change the logo, layout, or the fallback link block.

- [ ] **Step 6: Run the test to verify it passes**

Run: `cd backend && npx vitest run tests/passwordFlows.test.js`
Expected: PASS (5 tests).

- [ ] **Step 7: Commit**

```bash
git add backend/src/services/passwordFlows.js backend/src/services/emailService.js backend/src/lib/db.js backend/tests/passwordFlows.test.js
git commit -m "feat(password-flows): single token store, link builder, and email copy variants"
```

---

### Task 2: Account lock primitives

**Files:**
- Modify: `backend/src/services/passwordFlows.js`
- Modify: `backend/src/services/authentikClient.js` (add `revokeUserSessions` after `setPassword`)
- Modify: `backend/src/middleware/auth.js:111-118` (`deleteUserSessions` returns the deleted count)
- Test: `backend/tests/passwordFlowsLock.test.js`

**Interfaces:**
- Consumes: Task 1's module.
- Produces: `rotatePassword(username, password) -> Promise<{ ldap, ldapSkipped, authentik, error }>`, `revokeSessions(username) -> Promise<{ authentik, ogun }>`, `lockAccount(username) -> Promise<{ locked, sessionsRevoked, ldapRotated, authentikRotated, error }>`, `authentikClient.revokeUserSessions(userPk) -> Promise<number>`.

- [ ] **Step 1: Write the failing test**

```js
// backend/tests/passwordFlowsLock.test.js
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockSetLdap = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({
  ldapClient: { setUserPassword: mockSetLdap },
}))

const mockGetUser = vi.fn()
const mockSetPassword = vi.fn()
const mockRevokeSessions = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetUser,
    setPassword: mockSetPassword,
    revokeUserSessions: mockRevokeSessions,
  },
}))

const mockDeleteOgunSessions = vi.fn()
vi.mock('../src/middleware/auth.js', () => ({ deleteUserSessions: mockDeleteOgunSessions }))

vi.mock('../src/services/emailService.js', () => ({ sendPasswordCreationEmail: vi.fn() }))
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: vi.fn() }))
vi.mock('../src/services/userProfileService.js', () => ({
  ensureUserProfile: vi.fn(), updateUserProfile: vi.fn(),
}))

let flows
beforeEach(async () => {
  vi.resetModules()
  ;[mockQuery, mockSetLdap, mockGetUser, mockSetPassword, mockRevokeSessions, mockDeleteOgunSessions]
    .forEach((m) => m.mockReset())
  mockGetUser.mockResolvedValue({ pk: 9, username: 'thabo' })
  mockSetLdap.mockResolvedValue({ success: true, error: null, errorMessage: null })
  mockSetPassword.mockResolvedValue({ success: true })
  mockRevokeSessions.mockResolvedValue(2)
  mockDeleteOgunSessions.mockResolvedValue(1)
  mockQuery.mockResolvedValue({ rows: [{ id: 5 }], rowCount: 1 })
  flows = await import('../src/services/passwordFlows.js')
})

describe('rotatePassword', () => {
  it('rotates both backends', async () => {
    const r = await flows.rotatePassword('thabo', 'S3cret-value')
    expect(r).toMatchObject({ ldap: true, ldapSkipped: false, authentik: true, error: null })
    expect(mockSetLdap).toHaveBeenCalledWith('thabo', 'S3cret-value')
    expect(mockSetPassword).toHaveBeenCalledWith(9, 'S3cret-value')
  })

  it('treats a missing LDAP entry as skipped, not failed', async () => {
    mockSetLdap.mockResolvedValue({ success: false, error: 'dn-not-found', errorMessage: 'no entry' })
    const r = await flows.rotatePassword('thabo', 'S3cret-value')
    expect(r).toMatchObject({ ldap: false, ldapSkipped: true, authentik: true, error: null })
  })

  it('stops and reports when the LDAP write fails for any other reason', async () => {
    mockSetLdap.mockResolvedValue({ success: false, error: 'ldap-write-failed', errorMessage: 'boom' })
    const r = await flows.rotatePassword('thabo', 'S3cret-value')
    expect(r).toMatchObject({ ldap: false, ldapSkipped: false, authentik: false, error: 'boom' })
    expect(mockSetPassword).not.toHaveBeenCalled()
  })
})

describe('lockAccount', () => {
  it('locks, revokes both session stores, and never returns the secret', async () => {
    const r = await flows.lockAccount('thabo')
    expect(r).toMatchObject({ locked: true, sessionsRevoked: 3, ldapRotated: true, authentikRotated: true })
    const secret = mockSetLdap.mock.calls[0][1]
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(r)).not.toContain(secret)
  })

  it('reports unlocked when Authentik rotation fails, and names the side that succeeded', async () => {
    mockSetPassword.mockRejectedValue(new Error('authentik down'))
    const r = await flows.lockAccount('thabo')
    expect(r).toMatchObject({ locked: false, ldapRotated: true, authentikRotated: false })
    expect(r.error).toMatch(/authentik down/)
    expect(mockRevokeSessions).not.toHaveBeenCalled()
  })

  it('still locks when the user has no LDAP entry', async () => {
    mockSetLdap.mockResolvedValue({ success: false, error: 'dn-not-found', errorMessage: 'no entry' })
    const r = await flows.lockAccount('thabo')
    expect(r.locked).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run tests/passwordFlowsLock.test.js`
Expected: FAIL — `flows.rotatePassword is not a function`.

- [ ] **Step 3: Implement the three functions**

`rotatePassword` runs LDAP first; on failure other than `dn-not-found` it returns immediately with `ldapSkipped: false`. On `dn-not-found` it sets `ldapSkipped: true` and continues. Then it resolves the Authentik user and calls `setPassword`; a missing Authentik user counts as rotated.

`revokeSessions` resolves the Authentik user and calls `revokeUserSessions(pk)` (0 when absent), then deletes Ogun sessions for `auth_users.id` found by username using `deleteUserSessions(id)`. Return both counts.

`lockAccount` generates `crypto.randomBytes(32).toString('base64url')`, calls `rotatePassword`, computes `locked = (ldap || ldapSkipped) && authentik`, and only calls `revokeSessions` when locked. Returns `{ locked, sessionsRevoked, ldapRotated: ldap || ldapSkipped, authentikRotated: authentik, error }`. There is no rollback: the old secret is not retained, so a partial rotation is reported and left for the next action to heal.

- [ ] **Step 4: Add `revokeUserSessions` to `authentikClient.js`**

List `GET /api/v3/core/authenticated_sessions/?user=<pk>`, then `DELETE /api/v3/core/authenticated_sessions/<uuid>/` for each result; return the count. `request()` throws on non-2xx, so let it propagate.

- [ ] **Step 5: Make `deleteUserSessions` return the count**

```js
export async function deleteUserSessions(userId) {
  try {
    const result = await pool.query('DELETE FROM auth_sessions WHERE user_id = $1', [userId])
    return result.rowCount || 0
  } catch (error) {
    logger.error('User sessions deletion error', { error: error.message })
    return 0
  }
}
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `cd backend && npx vitest run tests/passwordFlowsLock.test.js`
Expected: PASS (6 tests).

- [ ] **Step 7: Commit**

```bash
git add backend/src/services/passwordFlows.js backend/src/services/authentikClient.js backend/src/middleware/auth.js backend/tests/passwordFlowsLock.test.js
git commit -m "feat(password-flows): real account lock with rotation and session revocation"
```

---

### Task 3: Invite, force-reset, and self-service orchestration

**Files:**
- Modify: `backend/src/services/passwordFlows.js`
- Test: `backend/tests/passwordFlowsFlows.test.js`

**Interfaces:**
- Consumes: Tasks 1-2.
- Produces: `getServicesForUser(username) -> Promise<Array<{ name, description, url }>>`, `resolveRecipient(username) -> Promise<{ aUser, email }>`, `hasUsablePassword(username) -> Promise<boolean>`, `ensureLocalUser(username, email) -> Promise<number|null>`, `invite({ username, createdBy }) -> Promise<{ success, emailSent, email, token, expiresAt, messageId, error }>`, `forceReset({ username, createdBy }) -> Promise<{ success, emailSent, locked, sessionsRevoked, email, error }>`, `selfService({ usernameOrEmail }) -> Promise<{ success, emailSent }>`.

- [ ] **Step 1: Write the failing test**

```js
// backend/tests/passwordFlowsFlows.test.js
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockGetUser = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetUser,
    getUsers: vi.fn(),
    setPassword: vi.fn(),
    revokeUserSessions: vi.fn(),
    getGroups: vi.fn(),
  },
}))

const mockSetLdap = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({ ldapClient: { setUserPassword: mockSetLdap } }))
vi.mock('../src/middleware/auth.js', () => ({ deleteUserSessions: vi.fn() }))
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: vi.fn() }))
vi.mock('../src/services/userProfileService.js', () => ({
  ensureUserProfile: vi.fn(), updateUserProfile: vi.fn(),
}))

const mockSend = vi.fn()
vi.mock('../src/services/emailService.js', () => ({
  sendPasswordCreationEmail: mockSend,
  sendPasswordResetEmail: vi.fn(),
  sendBulkPasswordEmails: vi.fn(),
}))

let flows
beforeEach(async () => {
  vi.resetModules()
  ;[mockQuery, mockGetUser, mockSend, mockSetLdap].forEach((m) => m.mockReset())
  mockGetUser.mockResolvedValue({
    pk: 9, username: 'thabo', name: 'Thabo', email: 'thabo@spectres.co.za',
    attributes: { alt_email: null }, groups: [],
  })
  mockSetLdap.mockResolvedValue({ success: true, error: null, errorMessage: null })
  mockQuery.mockResolvedValue({ rows: [{ id: 5, password_hash: 'realhash' }], rowCount: 1 })
  mockSend.mockResolvedValue({ success: true, messageId: 'm1' })
  flows = await import('../src/services/passwordFlows.js')
})

describe('forceReset', () => {
  it('sends the email before touching the password', async () => {
    await flows.forceReset({ username: 'thabo' })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockSend.mock.invocationCallOrder[0])
      .toBeLessThan(mockSetLdap.mock.invocationCallOrder[0])
  })

  it('leaves the account unlocked and discards the token when the email fails', async () => {
    mockSend.mockResolvedValue({ success: false, error: 'SMTP down' })
    const r = await flows.forceReset({ username: 'thabo' })
    expect(r).toMatchObject({ success: false, emailSent: false, locked: false })
    expect(mockQuery.mock.calls.some(([sql]) => /DELETE FROM password_reset_tokens WHERE token/.test(sql))).toBe(true)
  })

  it('reports locked true after a successful send and lock', async () => {
    const r = await flows.forceReset({ username: 'thabo' })
    expect(r).toMatchObject({ success: true, emailSent: true, locked: true })
  })
})

describe('hasUsablePassword', () => {
  it('treats the OIDC sentinel and a missing local row as usable', async () => {
    mockQuery.mockResolvedValue({ rows: [{ password_hash: '*' }], rowCount: 1 })
    expect(await flows.hasUsablePassword('thabo')).toBe(true)
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    expect(await flows.hasUsablePassword('thabo')).toBe(true)
  })

  it('treats the invite placeholder as no password', async () => {
    mockQuery.mockResolvedValue({ rows: [{ password_hash: '$2a$10$placeholderfordummyuseonly' }], rowCount: 1 })
    expect(await flows.hasUsablePassword('thabo')).toBe(false)
  })
})

describe('selfService', () => {
  it('never reveals whether the account exists', async () => {
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    mockGetUser.mockResolvedValue(null)
    const r = await flows.selfService({ usernameOrEmail: 'ghost@nowhere' })
    expect(r).toEqual({ success: true, emailSent: false })
    expect(mockSend).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run tests/passwordFlowsFlows.test.js`
Expected: FAIL — `flows.forceReset is not a function`.

- [ ] **Step 3: Move the services helper**

Move `getUserServicesFromAuthentik` out of `src/routes/invite.js` into `passwordFlows.js` as `getServicesForUser`, unchanged in behaviour (reads Authentik groups, returns `{ name, description, url }[]`). Task 5 deletes the route copy.

- [ ] **Step 4: Implement the flow functions**

`resolveRecipient`: look up the Authentik user (`NOT_FOUND` if absent), prefer `attributes.alt_email`, then `email`; throw `new AppError('VALIDATION_ERROR', 'User has no email address')` when both are empty.

`hasUsablePassword`: `SELECT password_hash FROM auth_users WHERE username = $1`; return **false only** when a row exists and the hash equals `PLACEHOLDER_HASH`. A missing row and the OIDC sentinel `'*'` both return true — the unsafe direction is declaring an account passwordless and leaving a live credential behind.

`ensureLocalUser`: insert the placeholder row `ON CONFLICT (username) DO NOTHING`, then return the `auth_users.id`.

`invite`: resolve recipient → issue `kind: 'invite'` → send email → on success `ensureLocalUser`, `ensureUserProfile`, `updateUserProfile({ email_invite_sent: true, email_invite_sent_at: new Date() })`, audit `password_invite_sent` → return the result object.

`forceReset`: resolve recipient → `issueToken({ kind: 'force_reset' })` → send email → **if `!success`, delete the token row and return `{ success: false, emailSent: false, locked: false, error }`** → `await hasUsablePassword()`, and if usable `await lockAccount(username)` → audit `password_force_reset` with `{ email, locked, sessionsRevoked }` → return.

`selfService`: try `auth_users` by username, else by email; if neither, try `authentikClient.getUserByUsername`; if still nothing return `{ success: true, emailSent: false }` without sending. On a hit, `invite`-style issuance with `kind: 'self_service'` and return `{ success: true, emailSent }`.

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd backend && npx vitest run tests/passwordFlowsFlows.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/services/passwordFlows.js backend/tests/passwordFlowsFlows.test.js
git commit -m "feat(password-flows): invite, force-reset lock ordering, and self-service"
```

---

### Task 4: Temp password and the 72-hour sweep

**Files:**
- Modify: `backend/src/services/passwordFlows.js`
- Modify: `backend/src/index.js:270-278` (start the sweep beside the session cleanup)
- Test: `backend/tests/passwordFlowsTemp.test.js`

**Interfaces:**
- Produces: `generateTempPassword() -> string`, `tempPassword({ username, createdBy }) -> Promise<{ success, password, emailSent, email, error }>`, `rotateToRandomAndSendLink(username) -> Promise<{ rotated, emailSent }>`, `sweepExpiredTempPasswords() -> Promise<{ rotated }>`, `startTempPasswordSweep()`.

- [ ] **Step 1: Write the failing test**

```js
// backend/tests/passwordFlowsTemp.test.js
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { validatePassword } from '../src/routes/password.js'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))

const mockGetUser = vi.fn()
const mockGetUsers = vi.fn()
const mockUpdateUser = vi.fn()
vi.mock('../src/services/authentikClient.js', () => ({
  authentikClient: {
    getUserByUsername: mockGetUser,
    getUsers: mockGetUsers,
    updateUser: mockUpdateUser,
    setPassword: vi.fn(),
    revokeUserSessions: vi.fn(),
  },
}))

const mockSetLdap = vi.fn()
vi.mock('../src/services/ldapClient.js', () => ({ ldapClient: { setUserPassword: mockSetLdap } }))
vi.mock('../src/middleware/auth.js', () => ({ deleteUserSessions: vi.fn() }))
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: vi.fn() }))
vi.mock('../src/services/userProfileService.js', () => ({
  ensureUserProfile: vi.fn(), updateUserProfile: vi.fn(),
}))
vi.mock('../src/services/emailService.js', () => ({
  sendPasswordCreationEmail: vi.fn().mockResolvedValue({ success: true }),
  sendPasswordResetEmail: vi.fn(),
  sendBulkPasswordEmails: vi.fn(),
}))

let flows
beforeEach(async () => {
  vi.resetModules()
  ;[mockQuery, mockGetUser, mockGetUsers, mockUpdateUser, mockSetLdap].forEach((m) => m.mockReset())
  mockQuery.mockResolvedValue({ rows: [{ id: 5 }], rowCount: 1 })
  mockSetLdap.mockResolvedValue({ success: true, error: null, errorMessage: null })
  flows = await import('../src/services/passwordFlows.js')
})

describe('generateTempPassword', () => {
  it('always satisfies the password policy and is easy to read aloud', () => {
    for (let i = 0; i < 50; i++) {
      const pw = flows.generateTempPassword()
      expect(validatePassword(pw).valid).toBe(true)
      expect(pw).toMatch(/^[A-Z][a-z]{2,}-[A-Z][a-z]{2,}-\d{4}!$/)
    }
  })
})

describe('sweepExpiredTempPasswords', () => {
  it('rotates only users whose marker is older than 72 hours', async () => {
    const stale = new Date(Date.now() - 73 * 3600 * 1000).toISOString()
    const fresh = new Date(Date.now() - 10 * 3600 * 1000).toISOString()
    mockGetUsers.mockResolvedValue([
      { pk: 1, username: 'stale', attributes: { ogun_temp_password_set_at: stale } },
      { pk: 2, username: 'fresh', attributes: { ogun_temp_password_set_at: fresh } },
      { pk: 3, username: 'normal', attributes: {} },
    ])
    mockGetUser.mockImplementation(async (u) => ({ pk: 1, username: u, email: `${u}@spectres.co.za`, attributes: {} }))

    const r = await flows.sweepExpiredTempPasswords()

    expect(r.rotated).toBe(1)
    expect(mockSetLdap).toHaveBeenCalledTimes(1)
    expect(mockSetLdap.mock.calls[0][0]).toBe('stale')
  })

  it('skips a stale user with no deliverable email instead of locking them out', async () => {
    const stale = new Date(Date.now() - 73 * 3600 * 1000).toISOString()
    mockGetUsers.mockResolvedValue([
      { pk: 1, username: 'stale', attributes: { ogun_temp_password_set_at: stale } },
    ])
    mockGetUser.mockResolvedValue({ pk: 1, username: 'stale', email: null, attributes: {} })

    const r = await flows.sweepExpiredTempPasswords()

    expect(r.rotated).toBe(0)
    expect(mockSetLdap).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run tests/passwordFlowsTemp.test.js`
Expected: FAIL — `flows.generateTempPassword is not a function`.

- [ ] **Step 3: Implement the generator**

Two word lists (adjectives, nouns — 24 plain lowercase words each, no hyphens, 3-8 letters) and `crypto.randomInt`. Format: `` `${cap(adj)}-${cap(noun)}-${randomInt(1000, 10000)}!` ``. Capitalise with the first character only. This must always pass `validatePassword`.

- [ ] **Step 4: Implement `tempPassword`**

Resolve recipient → `generateTempPassword()` → rotate LDAP (hard fail returns `{ success: false, error }`) → rotate Authentik → `issueToken({ kind: 'temp' })` → `sendFlowEmail({ kind: 'temp' })` → `authentikClient.updateUser(pk, { attributes: { ...aUser.attributes, ogun_temp_password_set_at: new Date().toISOString() } })` → audit `password_temp_generated` (never include the password in `changes`) → return the plaintext once.

- [ ] **Step 5: Implement the sweep**

`rotateToRandomAndSendLink(username)`: resolve the recipient first and return `{ rotated: false }` when there is no deliverable email — never rotate a password nobody can be told about. Otherwise rotate both backends to `crypto.randomBytes(32).toString('base64url')`, issue a `kind: 'temp'` token, send the email, re-stamp `ogun_temp_password_set_at`, and return `{ rotated: true, emailSent }`. No dictated passphrase: the user is not on the phone.

`sweepExpiredTempPasswords`: `getUsers()`, keep users whose `attributes.ogun_temp_password_set_at` is older than 72 hours, call `rotateToRandomAndSendLink` for each, log failures and continue, and return `{ rotated }`.

`startTempPasswordSweep`: 6-hour `setInterval` that runs it immediately and then on each tick, with `.unref()`. Call it from `index.js` next to `startPasswordNotificationService(24)`.

- [ ] **Step 6: Run the test to verify it passes**

Run: `cd backend && npx vitest run tests/passwordFlowsTemp.test.js`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add backend/src/services/passwordFlows.js backend/src/index.js backend/tests/passwordFlowsTemp.test.js
git commit -m "feat(password-flows): readable temp passwords with 72-hour expiry sweep"
```

---

### Task 5: Rewire the routes to the pipeline

**Files:**
- Modify: `backend/src/routes/invite.js` (single send, bulk send, force-reset; delete the local services helper)
- Modify: `backend/src/routes/auth.js:395-452` (generate-temp-password), `:607-647` (forgot-password), `:715-end` (resend-reset-token)
- Modify: `backend/src/routes/onboarding.js:55-102` (inline invite block)
- Test: `backend/tests/passwordRoutes.test.js`

**Interfaces:**
- Consumes: `invite`, `forceReset`, `selfService`, `tempPassword` from Task 3-4.

- [ ] **Step 1: Write the failing test**

Reuse the `router.stack` handler-invocation pattern from `tests/logout.test.js`:

```js
// backend/tests/passwordRoutes.test.js
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockInvite = vi.fn()
const mockForce = vi.fn()
vi.mock('../src/services/passwordFlows.js', () => ({
  invite: mockInvite, forceReset: mockForce, selfService: vi.fn(), tempPassword: vi.fn(),
  getServicesForUser: vi.fn(),
}))
vi.mock('../src/lib/db.js', () => ({ pool: { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) } }))
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req, res, next) => next(),
  requireRole: () => (req, res, next) => next(),
  requireModule: () => (req, res, next) => next(),
  requireLDAPGroup: () => (req, res, next) => next(),
  protectPasswordOperation: (req, res, next) => next(),
}))

function handlerFor(router, path, method = 'post') {
  const route = router.stack.find((r) => r.route && r.route.path === path && r.route.methods[method])
  return route.route.stack.at(-1).handle
}

function makeRes() {
  const json = vi.fn()
  const status = vi.fn(() => ({ json }))
  return { status, json }
}

beforeEach(() => { vi.resetModules(); mockInvite.mockReset(); mockForce.mockReset() })

it('returns 502 when the force-reset email cannot be sent', async () => {
  mockForce.mockResolvedValue({ success: false, emailSent: false, locked: false, error: 'SMTP down' })
  const { inviteRouter } = await import('../src/routes/invite.js')
  const res = makeRes()
  await handlerFor(inviteRouter, '/force-reset/:username')({ params: { username: 'thabo' }, user: {} }, res, () => {})
  expect(res.status).toHaveBeenCalledWith(502)
})

it('reports the lock in the force-reset response', async () => {
  mockForce.mockResolvedValue({ success: true, emailSent: true, locked: true, sessionsRevoked: 3, email: 'a@b.c' })
  const { inviteRouter } = await import('../src/routes/invite.js')
  const res = makeRes()
  await handlerFor(inviteRouter, '/force-reset/:username')({ params: { username: 'thabo' }, user: {} }, res, () => {})
  expect(res.json.mock.calls[0][0]).toMatchObject({ locked: true, sessionsRevoked: 3 })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run tests/passwordRoutes.test.js`
Expected: FAIL — the force-reset handler still calls Authentik directly, so `res.status` is never called with 502.

- [ ] **Step 3: Replace the invite routes**

`POST /send/:username` → `const r = await invite({ username, createdBy: req.user?.username })`; 502 when `!r.emailSent`, else `res.json({ success: true, username, email: r.email, messageId: r.messageId, message: \`Password invite sent to ${r.email}\` })`.

`POST /bulk` → loop `invite()` per username, collecting `{ username, success, email, error }`; the per-user failures must not abort the batch.

`POST /force-reset/:username` → `forceReset()`; 502 when `!emailSent`; otherwise `res.json({ success: true, username, email, locked, sessionsRevoked, message })` where the message reads `"Password reset email sent to <email>"` and appends `" Account locked."` when `locked`.

Delete `getUserServicesFromAuthentik` and the now-unused imports from this file.

- [ ] **Step 4: Replace the auth routes**

`POST /generate-temp-password` → `tempPassword({ username, createdBy: req.user?.username })`; keep the existing response keys (`success, username, password, email, message`) and add `emailSent`.

`POST /forgot-password` and `POST /resend-reset-token` → `await selfService({ usernameOrEmail })` and always respond `{ success: true, message: 'If the user exists, a reset email has been sent' }`, including in the catch block.

- [ ] **Step 5: Replace the onboarding invite block**

Replace lines 55-102 with:

```js
let inviteResult = null
if (sendInvite) {
  inviteResult = await invite({ username, createdBy: req.user?.username })
}
```

Wrap it in the existing `try/catch` so a failed invite logs `'Invite failed during onboarding'` and leaves `inviteResult = { success: false, error }`.

- [ ] **Step 6: Run the tests**

Run: `cd backend && npx vitest run tests/passwordRoutes.test.js tests/passwordFlows.test.js tests/passwordFlowsFlows.test.js`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add backend/src/routes/invite.js backend/src/routes/auth.js backend/src/routes/onboarding.js backend/tests/passwordRoutes.test.js
git commit -m "refactor(password-flows): delegate invite, force-reset, temp and self-service routes"
```

---

### Task 6: Clear the temp marker on every write path

**Files:**
- Modify: `backend/src/services/passwordFlows.js` (add `clearTempMarker`)
- Modify: `backend/src/routes/auth.js:521-605` (`POST /reset-password`), `:649-714` (`POST /change-password`)
- Modify: `backend/src/routes/password.js:99` (`POST /sync/:username`), `:253` (`POST /change`)
- Test: `backend/tests/resetPassword.test.js`, `backend/tests/clearTempMarker.test.js`

**Interfaces:**
- Consumes: `revokeSessions` from Task 2.
- Produces: `clearTempMarker(username) -> Promise<boolean>` — never throws.

- [ ] **Step 1: Write the failing test**

```js
// backend/tests/resetPassword.test.js
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockQuery } }))
vi.mock('../src/services/ldapClient.js', () => ({
  ldapClient: { setUserPassword: vi.fn().mockResolvedValue({ success: true }) },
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
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: vi.fn() }))

function handlerFor(router, path) {
  const route = router.stack.find((r) => r.route?.path === path && r.route.methods.post)
  return route.route.stack.at(-1).handle
}

beforeEach(() => {
  vi.resetModules()
  mockQuery.mockReset()
  mockRevoke.mockReset()
  mockClearMarker.mockReset()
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
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run tests/resetPassword.test.js`
Expected: FAIL — `mockRevoke` is never called.

- [ ] **Step 3: Implement `clearTempMarker`**

Resolve the Authentik user; return false when absent. Copy `attributes`, `delete copy.ogun_temp_password_set_at`, `await updateUser(pk, { attributes: copy })`, return true. Wrap the whole body in `try/catch` that logs a warning and returns false — a failed cleanup must never fail a password change.

- [ ] **Step 4: Write its unit test in its own file**

```js
// backend/tests/clearTempMarker.test.js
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
```

- [ ] **Step 5: Update the reset-password handler**

After the token is marked used and the local hash is written: `await revokeSessions(username)` and `await clearTempMarker(username)`. Include `kind: row.kind` in the `password_reset` audit `changes`.

- [ ] **Step 6: Call `clearTempMarker` from the other three write paths**

`auth.js` `/change-password`, `password.js` `/change`, and `password.js` `/sync/:username` each call `await clearTempMarker(username)` immediately after their successful Authentik write. A path that forgets this gets the user's new password rotated out by the 72-hour sweep.

- [ ] **Step 7: Run the tests**

Run: `cd backend && npx vitest run tests/resetPassword.test.js tests/clearTempMarker.test.js`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add backend/src/services/passwordFlows.js backend/src/routes/auth.js backend/src/routes/password.js backend/tests/resetPassword.test.js backend/tests/clearTempMarker.test.js
git commit -m "fix(password-flows): revoke sessions and clear the temp marker on every write path"
```

---

### Task 7: Authentik branding script

**Files:**
- Create: `scripts/authentik-branding.sh`
- Test: manual dry run + live GET

**Interfaces:**
- Produces: `scripts/authentik-branding.sh [--dry-run]`, reading `AUTHENTIK_URL` and `AUTHENTIK_TOKEN` from `.env`.

- [ ] **Step 1: Write the script**

Bash wrapper; the JSON body is built and PATCHed by an inline `python3` heredoc so the CSS needs no escaping. It must:

1. `cd` to the repo root and source `.env` with `set -a`.
2. Fail loudly if `AUTHENTIK_URL` or `AUTHENTIK_TOKEN` is unset, without printing the token.
3. `PATCH /api/v3/core/brands/54af68ac-72ec-4f62-a61b-81b4412ac421/` with:

```json
{
  "branding_title": "Spectres",
  "ui_theme": "light",
  "default_locale": "en",
  "ui_footer_links": [
    { "name": "Trouble signing in?", "href": "https://ogun.spectres.co.za/forgot-password" }
  ],
  "branding_custom_css": "<css>"
}
```

4. `PATCH /api/v3/flows/instances/default-authentication-flow/` with `{"title": "Sign in to Spectres"}`.
5. With `--dry-run`, print both payloads and exit before any HTTP call.
6. Print the resulting `branding_title`, CSS length, and footer links from a `GET` after the PATCH.

The CSS targets only `ak-flow-*` selectors and must contain:

```css
:root { --ak-accent: #C3125C; --ak-accent-light: #e0156a; }
body, .pf-c-login, .ak-flow-executor { font-family: Inter, "DM Sans", system-ui, sans-serif; }
.pf-c-button.pf-m-primary { background: #C3125C; border-color: #C3125C; border-radius: 6px; font-weight: 500; }
.pf-c-button.pf-m-primary:hover { background: #e0156a; border-color: #e0156a; }
.pf-c-form-control:focus { border-color: #C3125C; }
.ak-flow-executor .pf-c-card { border: 0.5px solid #e8e8ea; border-radius: 10px; }
.ak-brand-logo, .ak-brand { max-height: 44px; }
footer a[href*="goauthentik"], .pf-c-login__footer a[href*="goauthentik"] { display: none; }
```

- [ ] **Step 2: Dry run**

Run: `bash scripts/authentik-branding.sh --dry-run`
Expected: two JSON payloads printed, CSS present, no token in the output.

- [ ] **Step 3: Apply**

Run: `bash scripts/authentik-branding.sh`
Expected: `branding_title=Spectres`, CSS length > 500, one footer link.

- [ ] **Step 4: Verify in the browser**

Open `https://auth.spectres.co.za/` from neomoruri. Expected: crimson primary button, Inter, "Spectres" title, "Trouble signing in?" footer link, no "Powered by authentik".

- [ ] **Step 5: Commit**

```bash
git add scripts/authentik-branding.sh
git commit -m "feat(auth): idempotent Authentik branding and copy overrides"
```

---

### Task 8: Frontend action menu and set-password page

**Files:**
- Modify: `frontend/src/pages/UserBrowser.jsx` (read it first — it has uncommitted work)
- Modify: `frontend/src/pages/CreatePassword.jsx`
- Modify: `frontend/src/pages/ResetPassword.jsx`

**Interfaces:**
- Consumes: `forcePasswordReset` (now returns `locked`), `inviteUser`, `generateTempPassword` from `frontend/src/services/api.js`, plus `resendResetToken` which already exists.

- [ ] **Step 1: Simplify the action menu**

In `UserBrowser.jsx`, keep two primary actions: **Send set-password link** and **Force reset**. Move the temp-password action into the overflow menu. The force-reset confirm copy must read: *"This signs the user out everywhere and locks their account. They'll get a 24-hour link to set a new password."* On success, toast `"Locked. Link sent to <email>."` when `locked`, otherwise `"Link sent to <email>. Account was not locked — check the logs."` with `toast.error`.

- [ ] **Step 2: Add inline resend to `CreatePassword.jsx`**

When token verification fails, render an input and a **Send me a new link** button that calls `apiClient.resendResetToken(value)`, then shows "If the account exists, a new link is on its way."

- [ ] **Step 3: Make `ResetPassword.jsx` a redirect**

Replace the component with one that reads `useParams().token` and `<Navigate to={\`/create-password/${token}\`} replace />`. Keep the file so the old email links keep working.

- [ ] **Step 4: Build check**

Run: `cd frontend && npm run build`
Expected: build succeeds with no unresolved imports.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/pages/UserBrowser.jsx frontend/src/pages/CreatePassword.jsx frontend/src/pages/ResetPassword.jsx
git commit -m "feat(ui): two-button password actions and single set-password page"
```

---

### Task 9: Changelog, rebuild, and end-to-end verification

**Files:**
- Modify: `CHANGELOG.md` (add under `[Unreleased]`)

- [ ] **Step 1: Add the changelog entries**

Under `[Unreleased]`, `Added`: consolidated password flows, account lock, 72-hour temp-password expiry, Authentik branding script. `Changed`: force reset now locks, one email template, `UserBrowser` action menu. `Fixed`: users can recover from the Authentik login screen.

- [ ] **Step 2: Rebuild**

Run: `docker compose up -d --build`
Expected: `ogun-bridge-backend` and `ogun-bridge-frontend` both healthy.

- [ ] **Step 3: Smoke test the lock with a throwaway account**

1. Create user `zz-lock-test` in the Ogun UI with a real address you control.
2. Set a password via the invite link; confirm login works.
3. Click **Force reset**; confirm the toast says locked and the old password fails at `https://auth.spectres.co.za/`.
4. Use the emailed link; confirm the new password logs into Ogun and one other SSO app.
5. Delete `zz-lock-test`.

- [ ] **Step 4: Verify the restyle**

Confirm the sign-in screens show Spectres/crimson on both steps and that the footer link lands on Ogun's forgot-password page.

- [ ] **Step 5: Commit**

```bash
git add CHANGELOG.md
git commit -m "docs(changelog): password flow consolidation"
```

- [ ] **Step 6: Release**

Run: `~/.agents/scripts/release.sh` once the smoke test passes, then add the one-line summary to `~/projects/tailnet-changelog/CHANGELOG.md` on evo.
