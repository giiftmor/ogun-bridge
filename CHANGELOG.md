# Changelog

## [Unreleased]

### Added
- 2026-12-13: Add the unified password token pipeline and single set-password email template — `issueToken` in `passwordFlows.js` issues 32-byte random tokens (`crypto.randomBytes`) tagged by `TOKEN_KINDS` (`invite`, `force_reset`, `self_service`, `temp`) with per-kind `DEFAULT_TTL_HOURS` (24 hours for `force_reset`/`self_service`/`temp`, 168 hours for `invite`) and replaces prior tokens per user, `buildLink` builds `/create-password/<token>` under `APP_URL` with trailing slashes stripped, and `sendFlowEmail` delegates to `sendPasswordCreationEmail` in `emailService.js`, which selects subject, heading, button, and plain-text copy from `PASSWORD_CREATION_COPY[options.kind]`
- 2026-12-11: Add `scripts/authentik-branding.sh`, an idempotent script that restyles Authentik's sign-in (crimson brand, Inter font, "Trouble signing in?" footer link, flow retitled "Sign in to Spectres")
- 2026-12-11: Add readable break-glass temp passwords and the 72-hour expiry sweep in `passwordFlows.js` — `generateTempPassword` (word-pair + digits + `!` via `crypto.randomInt`, always policy-valid), `tempPassword` (email link sent before any rotation; a failed send discards the token and touches no password, a rotation failure after a successful send still leaves the user the link), `rotateToRandomAndSendLink` + `sweepExpiredTempPasswords` (retires temp passwords whose `ogun_temp_password_set_at` marker is older than 72h, skips users with no deliverable email, continues past failures), `startTempPasswordSweep` (immediate + 6-hourly, unref'd, never throws), and `authentikClient.getAllUsers()` pagination; routes are not rewired yet (Task 5)
- 2026-12-11: Add password flow orchestration in `passwordFlows.js` — `invite` (token + email, local user/profile/audit on success), `forceReset` (email first; on send failure the token is discarded and no password is touched, on success a usable old password is locked via the Task 2 primitives while placeholder-only accounts are left alone), privacy-preserving `selfService` (always `{success:true}`, sends nothing on a miss), plus `getServicesForUser` copied from the invite route with its full service shape, `resolveRecipient`, `hasUsablePassword`, and `ensureLocalUser`; routes are not rewired yet (Task 5)
- 2026-12-11: Add real account lock primitives — `rotatePassword` rotates 389 DS then Authentik to a random secret (LDAP-first so a hard LDAP failure never leaves a rotated Authentik secret), `revokeSessions` clears Authentik authenticated sessions plus Ogun `auth_sessions`, `lockAccount` combines both under a `locked` flag, and `authentikClient.revokeUserSessions()` deletes `/api/v3/core/authenticated_sessions/` entries
- 2026-12-04: Add mobile drill-down pattern to SchemaMapper.jsx — tap-to-navigate list/detail views with swipe-back, matching UserBrowser pattern
- 2026-12-04: Add ServiceDetail.jsx component for Services drill-down with tabs and detail view
- 2026-12-04: Add mobile drill-down pattern to UserBrowser.jsx — tap-to-navigate user cards with swipe-back gesture (MIN_SWIPE_DISTANCE = 50px)
- 2026-12-03: Update machine name references from spectres to nexus across all documentation (AGENTS.md, PROJECT-SCOPE.md) and plan files
- 2026-12-03: Add specific failure reason strings to three password write endpoints — generate-temp-password, invite-user, sync-password report LDAP connection, DN lookup, hash mismatch, verify, timeout, authentication, and DN not found as distinct causes
- 2026-12-03: Add mobile UI polish to PasswordManagement.jsx — tab labels hidden on small screens (hidden md:inline), min-w-[400px] removed to prevent horizontal scroll, responsive heading/text/spacing
- 2026-11-22: Add admin UI on /roles/:slug to rotate an app's RBAC API key, optionally email it to a developer, and copy a POST /api/authorize integration snippet
- 2026-07-05: Add `ldapClient.createUser()` — creates LDAP entry via `client.add()` with SSHA temp password, uidNumber auto-assignment, and all required posixAccount attributes
- 2026-06-29: Add DELETE endpoint for app_users removal (`DELETE /api/rbac/users/:appSlug/:sub`)
- 2026-06-29: Add "Remove" button in RBAC app Users table with confirmation dialog
- 2026-06-29: Add `deleteRbacUser()` to frontend API client
- 2026-06-29: Add bulk actions (checkboxes, select-all, bulk delete, bulk override role) to Users table in AppRoleDetail.jsx

### Changed
- 2026-12-13: Simplify UserBrowser password actions to Send set-password link and Force reset (temporary password moves to an overflow menu; force-reset confirm and toasts now state the lock outcome plainly), move the resend form into CreatePassword's invalid-link screen, and redirect ResetPassword to CreatePassword so old reset links land on the single set-password page
- 2026-12-11: Delegate invite, force-reset, temp-password, and self-service routes to the passwordFlows pipeline; force reset now reports lock status and self-service responses no longer reveal account existence
- 2026-06-29: Improve logger console transport to show metadata (error details now visible in console output)
- 2026-06-29: Restructure `syncUsersForApp()` to use explicit find-then-act pattern — always query existing user by OIDC sub before acting, skip users with failed resolveRole

### Fixed
- 2026-12-13: Fix the Authentik sign-in recovery dead end — `/forgot-password` and the `/create-password` set-password page are reachable again, and the Authentik footer link ("Trouble signing in?") points to `https://ogun.spectres.co.za/forgot-password`
- 2026-12-11: Clear the temp-password marker on every password write path and revoke sessions on token reset, so the 72-hour sweep no longer rotates a user's new password
- 2026-12-08: Fix SSHA password hashing and `setUserPassword` handling across all four backend copies — tests now import the real helper instead of a buggy local copy (`salt.toString('binary')`) and assert cryptographic round-trips (high-byte salt, non-ASCII password); the hash helper is extracted to `src/lib/ldapPassword.js` and shared by `ldapClient.js` and `syncService.js`; `setUserPassword` returns `{ success, error, errorMessage }` everywhere with a DN-existence guard that detects a missing LDAP entry instead of silently succeeding; every caller now branches on `.success`, including `routes/users.js` bulk import and `scripts/migrate-ldap-hashes.js`, which previously ignored the result.
- 2026-11-22: Fix red CI backend suite (164/164 tests now pass) — stale test mocks and an unconsumed async handler were masking regressions in RBAC routes, authorizer role resolution, and Authentik sync; the missing-token error now names the real `AUTHENTIK_TOKEN` env var
- 2026-11-22: Fix backend silently entering god-mode after a transient Authentik failure at boot — critical service verification is now retried 3 times, limited mode self-recovers every 60s and reports HTTP 503 instead of 200, shutdown is hardened against stuck Socket.IO connections, and stray unhandled rejections no longer stop the server
- 2026-11-19: Fix Authentik OIDC showing "offline" at startup — the backend resolved `auth.spectres.co.za` to 0 IPv4 and 48 IPv6 addresses (47 `fe80::` link-local), so `/api/v3/core/users/` failed with `AggregateError [EINVAL]`. Pinned backend/frontend DNS to `1.1.1.1` (service-level) for IPv4-only resolution; Authentik API now returns 200.
- 2026-07-05: Fix SSHA hash encoding bug in `ldapClient.js` and `syncService.js` — `salt.toString('binary')` caused bytes > 127 to expand to multi-byte UTF-8, making LDAP password verification always fail 0x31; replaced with `Buffer.concat([Buffer.from(password), salt])` to preserve raw bytes
- 2026-07-05: Fix audit log at `password.js:198` — `ldap` field now reflects `verifyPassword()` result instead of being hardcoded to `'success'`
- 2026-07-05: Create migration script `backend/scripts/migrate-ldap-hashes.js` that re-sets all existing broken LDAP hashes with corrected SSHA computation; ran against tammymhlahlo — verification now passes
- 2026-07-05: Fix new users having no LDAP entry — `POST /api/users/` and `POST /onboarding` now call `ldapClient.createUser()` (add) instead of `ldapClient.updateUser()` (modify on non-existent DN), ensuring LDAP entry exists before any password operation
- 2026-07-05: Fix sync service `createLDAPUser()` to use SSHA (consistent with ldapClient) instead of bcrypt for `userPassword` attribute
- 2026-06-29: Fix `POST /api/rbac/sync/:appSlug` - replace non-existent Authentik API endpoints (`/groups/{pk}/users/`, `/users/{pk}/groups/`) with correct group/user detail endpoints using `users_obj`/`groups_obj` embedded fields
- 2026-06-29: Fix same Authentik API pattern in `getUserOgunRole()` for consistency
- 2026-06-29: Remove test users `test@example.com` and `test@test.com` from app_users across all apps
- 2026-06-29: Fix audit log tab for apps — pass `entity_type=rbac_app&entity_id=slug` instead of `entity_type=slug`
- 2026-06-29: Add missing `entity_id` filter to `getAuditLogs()` in auditService.js
