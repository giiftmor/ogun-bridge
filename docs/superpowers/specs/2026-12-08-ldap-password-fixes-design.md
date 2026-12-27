# LDAP Password Module Fixes — Design

**Date:** 2026-12-08
**Status:** Approved
**Branch:** handling-minor-bugs

## Intent

The Ogun Bridge LDAP password stack exists in four near-identical copies:
`backend/`, `password-ldap/backend/`, `mobile-ui/backend/`, and
`password-history/backend/`. An audit of the "generate temp password" path
found a cryptographic correctness issue, an inconsistent return contract that
leaves several failure paths silently optimistic, a missing LDAP-entry guard,
and duplicated hash logic. This change makes the four copies behave identically
and correctly, and makes the tests actually exercise production code.

## Why now

- The SSHA test copy disagrees with production for ~99.6% of salts, so the test
  suite gives false confidence about the exact code that writes real passwords.
- Changing the return contract naively (boolean → object) turns failed LDAP
  writes into reported successes at ~20 call sites. This must be done as one
  coordinated change or not at all.
- Two call sites in `password-ldap` are already broken today (object return
  checked with `if (!result)`).

## Goals

1. One SSHA implementation per module, imported by both production code and tests.
2. A single, consistent `setUserPassword` return contract across all four modules.
3. LDAP-entry existence check before `modify` in every module.
4. Tests that fail if SSHA hashing is wrong (round-trip, including high-byte salt).
5. No silent-failure paths remain for password writes.

## Non-goals

- Consolidating the four modules into a shared package/workspace (larger refactor,
  follow-up).
- Changing password policy, routes, HTTP contracts, or the Authentik flow.
- Refactoring `verifyPassword` (verified correct; see Findings).
- Touching the vendored `@spectres/auth` package.

## Anti-goals

- Any change that reports an LDAP password-write failure as success.
- Extracting the hash function without updating every caller of `setUserPassword`.
- "Fixing" tests by editing a local duplicate while production stays untested.

## Constraints

- No local `node_modules`; production container image has no `vitest`.
  Tests need `npm ci` (or a dependency-free `node --check`/assert script).
- All four modules are separate roots; each must be edited independently.
  `password-ldap` is a git submodule.
- Runtime is Node with `ldapts@8.1.8`; `Client` exposes `isConnected`, not `bound`.
- 389 Directory Server returns a non-zero LDAP result code for a base-scope
  search on a missing DN; ldapts surfaces non-zero codes as thrown
  `ResultCodeError` subclasses.

## Findings from verification (evidence)

| Finding | Evidence |
|---------|----------|
| Test-local hash diverges from production | 200k random salts → 99.626% mismatch; diverges when a salt byte > 0x7F |
| Production hash is correct/consistent | `ldapClient.js` and `syncService.js` in all four modules use `Buffer.concat` |
| Object return is truthy | `if (!objResult)` never fires on `{ success: false }` |
| `verifyPassword` already unlinks | catch block calls `unbind()` (`ldapClient.js:141-143`, `160-162`) |
| `bound` is not a Client property | ldapts `index.d.ts`: `get isConnected(): boolean` |
| Two password-ldap sites already broken | `routes/test.js:47`, `scripts/migrate-ldap-hashes.js:55` |

## Approaches considered

### Hashing (Issue 1)

- **A. Fix the test copy only.** Rejected: tests a duplicate, not production.
- **B. Extract shared `hashPasswordLDAP` into a module, export it, import in
  `ldapClient.js`, `syncService.js`, and tests; optional salt injection.**
  Chosen. Removes three duplicates, makes tests real and deterministic.
- **C. Change production to string concatenation.** Rejected: reintroduces the
  UTF-8 double-encoding bug the migration script was written to repair.

### Return contract (Issue 2)

- **A. Standardize on `{ success, error, errorMessage }` and update every call
  site.** Chosen. Preserves structured error codes; deterministic and greppable.
- **B. Revert `password-ldap` to booleans.** Rejected: loses error classification
  and still requires editing its 5 `.success` sites.
- **C. Throw on failure, keep boolean success return.** Rejected: larger semantic
  change to every caller's error handling for no added benefit.

### DN existence (Issue 3)

- **A. Base-scope search before `modify`, treating both a thrown error and an
  empty result as "not found".** Chosen. Robust across result-code behavior.
- **B. Rely on `modify` failing.** Rejected: message is less actionable and does
  not distinguish missing entry from authorization failure.

### `verifyPassword` cleanup (Issue 4)

- **No change.** Verified already correct. Any `finally` rewrite is cosmetic only
  and risks double-unbind confusion. Not part of this change.

## Decisions

1. **Shared hash module per root.** Add `src/lib/ldapPassword.js` exporting
   `hashPasswordLDAP(password, salt = crypto.randomBytes(8))` and SSHA parsing
   helpers if useful. `ldapClient.js` and `syncService.js` import it; the test
   imports it. Repeat in all four roots.
2. **Object contract everywhere.** `setUserPassword` returns
   `{ success: boolean, error: string|null, errorMessage: string|null }`.
   Success: `{ success: true, error: null, errorMessage: null }`.
   Errors classified at minimum as `dn-not-found`, `connection-failed`,
   `ssha-mismatch`, `ldap-write-failed`.
3. **Update every call site** in all four roots to branch on `.success`.
   Files: `routes/auth.js`, `routes/password.js`, `routes/test.js`,
   `scripts/migrate-ldap-hashes.js`. `routes/users.js` ignores the return and
   needs no change, though it should be confirmed to still compile.
4. **DN check** inserted in `setUserPassword` before hashing/modifying:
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
     return { success: false, error: 'dn-not-found',
              errorMessage: 'LDAP user entry not found: ' + username }
   }
   ```
5. **Tests:** decode `{SSHA}` payload into 20-byte SHA-1 + salt, recompute with the
   embedded salt, assert equality; add a case with salt containing `0x80` via the
   optional salt argument; keep existing format/uniqueness assertions.
6. **Verification:** `node --check` on every modified file (no deps), `npm ci`
   then `npx vitest run tests/ldapClient.test.js` for `password-ldap`, and a
   repo-wide grep asserting no `if (!<x>Result)`/`if (!<x>Ok)` remains on
   `setUserPassword` in the three data-path roots.

## What is left to the builder

- Exact module filename/location (proposal: `src/lib/ldapPassword.js`).
- Whether to also migrate `syncService.js`'s local copy to the shared module in
  this change (yes, cheap, removes a duplicate) or defer.
- Test runner plumbing (`npm ci` vs. a lightweight Node assert script).
- Whether the DN search should request `attributes: ['1.1']`; harmless if omitted.
- Changelog placement (root + per-module changelogs both updated).

## Risk and rollback

- Risk is concentrated in the call-site sweep. Mitigate with a repo-wide grep and
  `node --check`; rollback is per-file `git checkout`.
- No schema, route, or config changes, so no migration/rollback concerns.
