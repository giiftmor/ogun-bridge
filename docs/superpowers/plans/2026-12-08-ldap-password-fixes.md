# LDAP Password Module Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the SSHA hashing, `setUserPassword` return contract, and LDAP-entry handling correct and identical across the four Ogun Bridge backend copies.

**Architecture:** Extract one SSHA helper per module root into `src/lib/ldapPassword.js`, import it from `ldapClient.js` and `syncService.js` (removing three duplicate copies), standardize `setUserPassword` on an object result, add a DN-existence guard before `modify`, and update every caller to branch on `.success`. Tests import the real helper and assert cryptographic round-trips.

**Tech Stack:** Node 26 (ESM), built-in `crypto`, `ldapts@8.1.8`, Vitest 4. 389 Directory Server is the LDAP target.

**Spec:** `docs/superpowers/specs/2026-12-08-ldap-password-fixes-design.md`

## Global Constraints

- SSHA format: `{SSHA}` + base64( SHA1( utf8(password) || salt ) || salt ), 8-byte salt, 20-byte SHA-1 digest.
- Hashing MUST use `Buffer.concat([Buffer.from(password), salt])`. Never `password + salt.toString('binary')`.
- `setUserPassword` returns `{ success: boolean, error: string|null, errorMessage: string|null }` in ALL four roots.
- Error codes: `dn-not-found`, `connection-failed`, `ssha-mismatch`, `ldap-write-failed`.
- Four independent roots: `backend/`, `password-ldap/backend/`, `mobile-ui/backend/`, `password-history/backend/`. Apply identically to all four.
- `password-ldap` is a nested git repo (gitlink, mode 160000) with pre-existing uncommitted edits and NO `.gitmodules`. Commit inside it, and stage ONLY files this plan touches — never `git add -A`.
- Do not run `npm run dev`. Do not use `localhost`.
- Node is v26; `node --check <file>` validates syntax without installing dependencies.
- Each root has a `package-lock.json`; tests need `npm ci` before `npx vitest run`.
- Do not change the vendored `vendor/@spectres/auth` package, password policy, routes, or HTTP response shapes.

## Review Focus

Inputs/conditions the spec implies but no unit test exercises end-to-end; each line is pinned to a task below.

1. **Password or salt containing bytes > 0x7F** — the stored SSHA must still verify against the plaintext. Pinned in Task 1 tests (`high-byte salt`, `non-ASCII password`).
2. **Missing LDAP entry (DN not found)** — `setUserPassword` must return `{ success: false, error: 'dn-not-found' }`, never a silent success. Pinned in Task 2/4-6 by the DN guard code and the "no boolean checks remain" grep.
3. **A caller testing an object result with `if (!result)`** — must not exist; failure objects are truthy. Pinned by the Task 7 grep assertion.
4. **`verifyPassword` connection cleanup** — must not regress. No code change; Task 7 runs the existing tests and Task 2 keeps the method untouched.
5. **Migration script failure detection** — `scripts/migrate-ldap-hashes.js` must abort when a write fails. Pinned in Task 3 (and mirrored in Tasks 4-6).

---

### Task 1: Shared SSHA module + real tests in `password-ldap/backend` (reference)

**Files:**
- Create: `password-ldap/backend/src/lib/ldapPassword.js`
- Modify: `password-ldap/backend/tests/ldapClient.test.js:1-10` (replace local `hashPasswordLDAP` with import; extend its describe block)

**Interfaces:**
- Produces: `export function hashPasswordLDAP(password: string, salt?: Buffer): string`
- Produces: `export function parseSSHA(ssha: string): { hash: Buffer, salt: Buffer }`

- [ ] **Step 1: Install dependencies**

Run: `cd password-ldap/backend && npm ci --no-audit --no-fund`
Expected: exits 0; `node_modules/vitest` exists.

- [ ] **Step 2: Write the failing test**

Replace lines 1-10 of `password-ldap/backend/tests/ldapClient.test.js` (the `import crypto` line stays) and extend the `describe('hashPasswordLDAP')` block:

```js
import crypto from 'crypto'
import { describe, it, expect } from 'vitest'
import { hashPasswordLDAP, parseSSHA } from '../src/lib/ldapPassword.js'
```

Add these cases inside `describe('hashPasswordLDAP')`:

```js
it('round-trips: embedded hash equals SHA1(password || salt)', () => {
  const result = hashPasswordLDAP('test123')
  const { hash, salt } = parseSSHA(result)
  const expected = crypto.createHash('sha1')
    .update(Buffer.concat([Buffer.from('test123'), salt])).digest()
  expect(hash.equals(expected)).toBe(true)
})

it('round-trips with a high-byte salt (0x80+)', () => {
  const salt = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x80])
  const result = hashPasswordLDAP('test123', salt)
  const { hash, salt: parsedSalt } = parseSSHA(result)
  expect(parsedSalt.equals(salt)).toBe(true)
  const expected = crypto.createHash('sha1')
    .update(Buffer.concat([Buffer.from('test123'), salt])).digest()
  expect(hash.equals(expected)).toBe(true)
})

it('round-trips a non-ASCII password', () => {
  const salt = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  const result = hashPasswordLDAP('pässwörd', salt)
  const { hash } = parseSSHA(result)
  const expected = crypto.createHash('sha1')
    .update(Buffer.concat([Buffer.from('pässwörd'), salt])).digest()
  expect(hash.equals(expected)).toBe(true)
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cd password-ldap/backend && npx vitest run tests/ldapClient.test.js`
Expected: FAIL — `Failed to resolve import "../src/lib/ldapPassword.js"`.

- [ ] **Step 4: Implement the module**

Create `password-ldap/backend/src/lib/ldapPassword.js`:

```js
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
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd password-ldap/backend && npx vitest run tests/ldapClient.test.js`
Expected: PASS, all `hashPasswordLDAP` cases green.

- [ ] **Step 6: Commit (inside `password-ldap`)**

```bash
cd password-ldap
git add backend/src/lib/ldapPassword.js backend/tests/ldapClient.test.js
git commit -m "test: add real SSHA round-trip tests and shared helper"
```

---

### Task 2: Wire the helper into `password-ldap` services + normalize contract

**Files:**
- Modify: `password-ldap/backend/src/services/ldapClient.js:1-12` (import + remove local hash), `:94-137` (return contract + DN guard)
- Modify: `password-ldap/backend/src/services/syncService.js:1-21` (import + remove local hash and unused `crypto`)
- Modify: `password-ldap/backend/src/routes/test.js:45-49`
- Modify: `password-ldap/backend/scripts/migrate-ldap-hashes.js:53-56`

**Interfaces:**
- Consumes: `hashPasswordLDAP` from Task 1.
- Produces: `setUserPassword` always returns `{ success, error, errorMessage }` (already true here; DN guard hardened).

- [ ] **Step 1: Update `ldapClient.js` imports**

Replace the local `function hashPasswordLDAP(password) { ... }` (lines 6-12) with:

```js
import { hashPasswordLDAP } from '../lib/ldapPassword.js'
```

Keep `import crypto from 'crypto'` — `createUser` still uses `crypto.randomBytes`.

- [ ] **Step 2: Replace the DN check with a result-aware guard**

In `setUserPassword`, replace the existing `try { await this.client.search(...) } catch (dnCheck) { ... }` block with:

```js
let exists = false
try {
  const { searchEntries } = await this.client.search(userDN, {
    scope: 'base',
    filter: '(objectClass=*)',
    attributes: ['1.1'],
  })
  exists = searchEntries.length > 0
} catch {
  exists = false
}
if (!exists) {
  logger.warn('LDAP entry not found for ' + username + ': ' + userDN)
  return { success: false, error: 'dn-not-found', errorMessage: 'LDAP user entry not found: ' + username }
}
```

- [ ] **Step 3: Update `syncService.js`**

Replace its local `function hashPasswordLDAP(password) { ... }` (lines 15-21) with:

```js
import { hashPasswordLDAP } from '../lib/ldapPassword.js'
```

Remove `import crypto from 'crypto'` (line 2) — the grep in Step 6 must confirm no remaining `crypto.` usage.

- [ ] **Step 4: Fix the two broken call sites**

`password-ldap/backend/src/routes/test.js` — change `if (!ldapResult) {` to:

```js
if (!ldapResult.success) {
```

`password-ldap/backend/scripts/migrate-ldap-hashes.js` — change:

```js
if (!ldapOk) {
  throw new Error('LDAP setUserPassword returned false')
}
```

to:

```js
if (!ldapOk.success) {
  throw new Error(ldapOk.errorMessage || 'LDAP setUserPassword failed')
}
```

- [ ] **Step 5: Syntax-check and run tests**

Run:
```bash
cd password-ldap/backend
node --check src/services/ldapClient.js
node --check src/services/syncService.js
node --check src/routes/test.js
node --check scripts/migrate-ldap-hashes.js
npx vitest run tests/ldapClient.test.js
```
Expected: all `node --check` exit 0; Vitest PASS.

- [ ] **Step 6: Verify no duplicates or boolean checks remain**

Run:
```bash
cd password-ldap/backend
grep -rn "function hashPasswordLDAP" src/            # expect no output
grep -rn "crypto\." src/services/syncService.js      # expect no output
grep -rnE "if \(!ldap(Result|Ok)\)" src/ scripts/    # expect no output
```
Expected: three empty outputs.

- [ ] **Step 7: Commit (inside `password-ldap`, only these files)**

```bash
cd password-ldap
git add backend/src/services/ldapClient.js backend/src/services/syncService.js \
        backend/src/routes/test.js backend/scripts/migrate-ldap-hashes.js
git commit -m "fix: share SSHA helper, harden DN guard, fix object-result checks"
```

---

### Task 3: Port to `backend/` (ogun-bridge main module)

**Files:**
- Create: `backend/src/lib/ldapPassword.js` (copy of Task 1 module)
- Modify: `backend/tests/ldapClient.test.js:1-10` (import; add round-trip cases from Task 1)
- Modify: `backend/src/services/ldapClient.js:1-12,94-118` (import, object contract, DN guard)
- Modify: `backend/src/services/syncService.js:1-21` (import, remove local hash)
- Modify: `backend/src/routes/auth.js:406-407,556-557,680-681`
- Modify: `backend/src/routes/password.js:121-123,294-296`
- Modify: `backend/src/routes/test.js:45-47`
- Modify: `backend/src/routes/users.js:852-854` (bulk import; call site missed by the original draft — it ignored the return value)
- Modify: `backend/scripts/migrate-ldap-hashes.js:53-55`

**Interfaces:**
- Consumes: `hashPasswordLDAP` signature from Task 1.
- Produces: `setUserPassword` object contract for this root.

- [ ] **Step 1: Install deps**

Run: `cd backend && npm ci --no-audit --no-fund`
Expected: exits 0.

- [ ] **Step 2: Update the test file**

Apply the same edits as Task 1 Steps 2 and 4: replace the local `hashPasswordLDAP` (lines 4-10) with the import, add the three round-trip cases to the existing describe block, and create `backend/src/lib/ldapPassword.js` with the Task 1 content.

- [ ] **Step 3: Run the test to verify it passes**

Task 1 already proved the fail-first cycle. Run:
```bash
cd backend && npx vitest run tests/ldapClient.test.js
```
Expected: PASS, all `hashPasswordLDAP` cases green.

- [ ] **Step 4: Update `ldapClient.js`**

- Replace the local `hashPasswordLDAP` (lines 6-12) with `import { hashPasswordLDAP } from '../lib/ldapPassword.js'`. Keep `import crypto` (`createUser` uses it).
- Replace the entire `setUserPassword` body (lines 94-118) with:

```js
async setUserPassword(username, newPassword) {
  await this.connect()

  try {
    const baseDN = await this.getBaseDN()
    const userDN = 'uid=' + escapeLDAPDNValue(username) + ',ou=people,' + baseDN

    let exists = false
    try {
      const { searchEntries } = await this.client.search(userDN, {
        scope: 'base',
        filter: '(objectClass=*)',
        attributes: ['1.1'],
      })
      exists = searchEntries.length > 0
    } catch {
      exists = false
    }
    if (!exists) {
      logger.warn('LDAP entry not found for ' + username + ': ' + userDN)
      return { success: false, error: 'dn-not-found', errorMessage: 'LDAP user entry not found: ' + username }
    }

    const hashedPassword = hashPasswordLDAP(newPassword)

    await this.client.modify(userDN, [
      new Change({
        operation: 'replace',
        modification: new Attribute({
          type: 'userPassword',
          values: [hashedPassword],
        }),
      }),
    ])

    logger.info('Password set for LDAP user: ' + username + ' (SSHA)')
    return { success: true, error: null, errorMessage: null }
  } catch (error) {
    const errMsg = error.message || String(error)
    let errorCode = 'ldap-write-failed'
    if (errMsg.includes('Connection timeout') || errMsg.includes('connect ECONNREFUSED')) {
      errorCode = 'connection-failed'
    } else if (errMsg.includes('Invalid credentials') || errMsg.includes('SSHA mismatch')) {
      errorCode = 'ssha-mismatch'
    }
    logger.error('Failed to set LDAP password for ' + username + ': ' + errMsg)
    return { success: false, error: errorCode, errorMessage: 'Failed to set password in LDAP: ' + errMsg }
  }
}
```

- [ ] **Step 5: Update `syncService.js`**

Replace the local `hashPasswordLDAP` (lines 15-21) with `import { hashPasswordLDAP } from '../lib/ldapPassword.js'`; remove `import crypto from 'crypto'` only if Step 7's grep finds no other `crypto.` usage.

- [ ] **Step 6: Update every call site to `.success`**

Apply exactly these replacements:

| File:line | From | To |
|-----------|------|-----|
| `src/routes/auth.js:407` | `if (!ldapOk) throw new AppError('DEPENDENCY_FAILURE', 'Failed to set password in LDAP')` | `if (!ldapOk.success) throw new AppError('DEPENDENCY_FAILURE', ldapOk.errorMessage \|\| 'Failed to set password in LDAP')` |
| `src/routes/auth.js:557` | `if (!ldapOk) {` … `'Failed to update LDAP password'` | `if (!ldapOk.success) {` … `ldapOk.errorMessage \|\| 'Failed to update LDAP password'` |
| `src/routes/auth.js:681` | `if (!ldapOk) {` … `'Failed to update password'` | `if (!ldapOk.success) {` … `ldapOk.errorMessage \|\| 'Failed to update password'` |
| `src/routes/password.js:123` | `if (!ldapResult) {` (block throws `'Failed to set password in LDAP'`) | `if (!ldapResult.success) {` and use `ldapResult.errorMessage \|\| 'Failed to set password in LDAP'` in the thrown `AppError` and audit `error_message` |
| `src/routes/password.js:296` | `if (!ldapResult) {` (block throws `'Failed to set new password in LDAP'`) | `if (!ldapResult.success) {` and use `ldapResult.errorMessage \|\| 'Failed to set new password in LDAP'` |
| `src/routes/test.js:47` | `if (!ldapResult) {` | `if (!ldapResult.success) {` |
| `scripts/migrate-ldap-hashes.js:54` | `if (!ldapOk) {` … `'LDAP setUserPassword returned false'` | `if (!ldapOk.success) {` … `ldapOk.errorMessage \|\| 'LDAP setUserPassword failed'` |
| `src/routes/users.js:853` | `await ldapClient.setUserPassword(username, password)` (return value ignored) | `const pwResult = await ...` then `if (!pwResult.success) throw new Error(pwResult.errorMessage \|\| 'LDAP setUserPassword failed')` |

- [ ] **Step 7: Verify**

```bash
cd backend
node --check src/services/ldapClient.js
node --check src/services/syncService.js
node --check src/routes/auth.js
node --check src/routes/password.js
node --check src/routes/test.js
node --check scripts/migrate-ldap-hashes.js
npx vitest run tests/ldapClient.test.js
grep -rn "function hashPasswordLDAP" src/            # expect no output
grep -rn "crypto\." src/services/syncService.js      # remove crypto import if empty
grep -rnE "if \(!ldap(Result|Ok)\)" src/ scripts/    # expect no output
```
Expected: `node --check` all 0; Vitest PASS; no leftover duplicates or boolean checks.

- [ ] **Step 8: Commit**

```bash
git add backend/src/lib/ldapPassword.js backend/tests/ldapClient.test.js \
        backend/src/services/ldapClient.js backend/src/services/syncService.js \
        backend/src/routes/auth.js backend/src/routes/password.js \
        backend/src/routes/test.js backend/scripts/migrate-ldap-hashes.js
git commit -m "fix(backend): shared SSHA helper, object return contract, DN guard"
```

---

### Task 4: Port to `mobile-ui/backend/`

**Files:**
- Create: `mobile-ui/backend/src/lib/ldapPassword.js`
- Modify: `mobile-ui/backend/tests/ldapClient.test.js:1-10`
- Modify: `mobile-ui/backend/src/services/ldapClient.js:1-12,94-118`
- Modify: `mobile-ui/backend/src/services/syncService.js:1-21`
- Modify: `mobile-ui/backend/src/routes/auth.js:406-407,540-541,664-665`
- Modify: `mobile-ui/backend/src/routes/password.js:121-123,281-283`
- Modify: `mobile-ui/backend/src/routes/test.js:45-47`
- Modify: `mobile-ui/backend/scripts/migrate-ldap-hashes.js:53-55`

**Interfaces:** same as Task 3.

- [ ] **Step 1: Apply Task 3 to this root**

Run `cd mobile-ui/backend && npm ci --no-audit --no-fund`, then repeat Task 3 Steps 2-6 verbatim, substituting the line numbers above (auth.js uses 540/664 instead of 556/680; password.js uses 281 instead of 294).

- [ ] **Step 2: Verify**

Reuse Task 3 Step 7 with `cd mobile-ui/backend`. Expected: all checks clean.

- [ ] **Step 3: Commit**

```bash
git add mobile-ui/backend/src/lib/ldapPassword.js mobile-ui/backend/tests/ldapClient.test.js \
        mobile-ui/backend/src/services/ldapClient.js mobile-ui/backend/src/services/syncService.js \
        mobile-ui/backend/src/routes/auth.js mobile-ui/backend/src/routes/password.js \
        mobile-ui/backend/src/routes/test.js mobile-ui/backend/scripts/migrate-ldap-hashes.js
git commit -m "fix(mobile-ui): shared SSHA helper, object return contract, DN guard"
```

---

### Task 5: Port to `password-history/backend/`

**Files:**
- Create: `password-history/backend/src/lib/ldapPassword.js`
- Modify: `password-history/backend/tests/ldapClient.test.js:1-10`
- Modify: `password-history/backend/src/services/ldapClient.js:1-12,94-118`
- Modify: `password-history/backend/src/services/syncService.js:1-21`
- Modify: `password-history/backend/src/routes/auth.js:406-407,540-541,664-665`
- Modify: `password-history/backend/src/routes/password.js:121-123,281-283`
- Modify: `password-history/backend/src/routes/test.js:45-47`
- Modify: `password-history/backend/scripts/migrate-ldap-hashes.js:53-55`

**Interfaces:** same as Task 3.

- [ ] **Step 1: Apply Task 3 to this root**

Run `cd password-history/backend && npm ci --no-audit --no-fund`, then repeat Task 3 Steps 2-6 verbatim with the line numbers above.

- [ ] **Step 2: Verify**

Reuse Task 3 Step 7 with `cd password-history/backend`. Expected: all checks clean.

- [ ] **Step 3: Commit**

```bash
git add password-history/backend/src/lib/ldapPassword.js password-history/backend/tests/ldapClient.test.js \
        password-history/backend/src/services/ldapClient.js password-history/backend/src/services/syncService.js \
        password-history/backend/src/routes/auth.js password-history/backend/src/routes/password.js \
        password-history/backend/src/routes/test.js password-history/backend/scripts/migrate-ldap-hashes.js
git commit -m "fix(password-history): shared SSHA helper, object return contract, DN guard"
```

---

### Task 6: Repo-wide verification and changelog

**Files:**
- Modify: `CHANGELOG.md`, `password-ldap/CHANGELOG.md`, `mobile-ui/CHANGELOG.md`, `password-history/CHANGELOG.md`

**Interfaces:** none.

- [ ] **Step 1: Whole-repo consistency sweep**

Run from the repo root:
```bash
grep -rn "function hashPasswordLDAP" --include='*.js' \
  backend/src password-ldap/backend/src mobile-ui/backend/src password-history/backend/src
# expect exactly 4 lines, all .../src/lib/ldapPassword.js

grep -rnE "if \(!ldap(Result|Ok)\)" \
  backend/src backend/scripts \
  password-ldap/backend/src password-ldap/backend/scripts \
  mobile-ui/backend/src mobile-ui/backend/scripts \
  password-history/backend/src password-history/backend/scripts
# expect no output
```
Expected: 4 helper definitions only; zero stale boolean checks.

- [ ] **Step 2: Syntax-check all touched service files**

```bash
for m in backend password-ldap/backend mobile-ui/backend password-history/backend; do
  node --check "$m/src/services/ldapClient.js" && \
  node --check "$m/src/services/syncService.js" && \
  node --check "$m/src/lib/ldapPassword.js"
done
```
Expected: all exit 0.

- [ ] **Step 3: Run each module's LDAP tests**

```bash
for m in backend password-ldap/backend mobile-ui/backend password-history/backend; do
  (cd "$m" && npx vitest run tests/ldapClient.test.js) || exit 1
done
```
Expected: PASS in all four.

- [ ] **Step 4: Update changelogs**

Under `## [Unreleased]` → `### Fixed`, add:

```markdown
- 2026-12-08: Fixed SSHA test hash mismatch (string vs buffer concatenation), normalized `setUserPassword` to an object result across all modules, added LDAP DN existence checks, and fixed object-result failure checks in `test.js` and `migrate-ldap-hashes.js`.
```

Apply to `CHANGELOG.md`, `password-ldap/CHANGELOG.md`, `mobile-ui/CHANGELOG.md`, `password-history/CHANGELOG.md`.

- [ ] **Step 5: Commit root and nested repo**

```bash
# Nested repo (only changelog remains)
cd password-ldap && git add CHANGELOG.md && git commit -m "docs: changelog for LDAP password fixes" && cd ..

# Parent repo: changelogs + design/plan docs + nested repo pointer
git add CHANGELOG.md mobile-ui/CHANGELOG.md password-history/CHANGELOG.md \
        docs/superpowers/specs/2026-12-08-ldap-password-fixes-design.md \
        docs/superpowers/plans/2026-12-08-ldap-password-fixes.md \
        password-ldap
git commit -m "fix: correct LDAP SSHA hashing and return contract across modules"
```

Note: after staging `password-ldap`, the parent `git status` may still show it as dirty because of unrelated pre-existing edits in the nested repo. That is expected; the gitlink now points at the commit from Tasks 1-2.

- [ ] **Step 6: Note the central changelog follow-up**

Per `AGENTS.md`, add a one-line summary to `~/projects/tailnet-changelog/CHANGELOG.md` on `evo`. This is outside this repo; do it if `evo` is reachable, otherwise report it as a follow-up.

---

## Self-Review Notes

- Spec coverage: shared helper (Tasks 1-5), object contract (Tasks 2-5), DN guard (Tasks 2-5), real tests (Task 1), existing-bug fixes (Task 2), verification/changelog (Task 6). `verifyPassword` intentionally unchanged.
- Type consistency: `hashPasswordLDAP(password, salt?)` and `parseSSHA(ssha)` are defined once (Task 1) and imported everywhere; `setUserPassword` returns the same object shape in every root.
- Review Focus items 1-5 each map to a named test or grep in Tasks 1/2/6.
