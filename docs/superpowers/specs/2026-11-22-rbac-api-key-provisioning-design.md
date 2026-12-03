# RBAC API key provisioning for admins — design

## Intent / why

Admins need to provision consuming apps and hand their API keys to developers from inside Ogun. Today:
- `/roles` can create an app and shows the key once (working).
- `POST /api/rbac/apps/:slug/rotate-key` exists but has no UI.
- "Show API Key" on `/roles/:slug` reads `selectedApp.api_key`, which `GET /rbac/apps` never returns — the button is dead.
- There is no way to deliver a key to a developer, and no integration example to copy.

## Goals

- From `/roles/:slug`, an admin can generate a new key, email it to a developer, and see/copy it once.
- Provide a copy-ready `X-Api-Key` + `POST /api/authorize` snippet for that app.
- Keep an audit record of every rotation and its delivery outcome.

## Non-goals

- No self-service developer portal, public registration, or unauthenticated key retrieval.
- No changes to the roles, mappings, users, or schema tabs.
- No OpenAPI/Swagger generation.

## Anti-goals

- Never persist, log, or return a raw key from a GET endpoint — only the bcrypt hash is stored.
- Email delivery must never block or undo a rotation.

## Constraints

- Keys are bcrypt-hashed and cannot be recovered, so "send an existing key" is impossible; sending necessarily rotates.
- SMTP (Thoth gateway) is currently down, so email is best-effort and failures must be surfaced, not fatal.
- Backend auth: `requireModule('rbac', 'write')`. UI actions should stay behind the existing super-admin gate used on the app-detail page.
- Reuse `emailService.js` (`createTransporterFromConfig`, `getMailConfig`, `SERVICE_SMTP`); do not add a second mail stack.
- Frontend has no test runner; backend uses Vitest.

## Approaches

- **A (chosen): Extend `/roles/:slug`.** Add an "API Key" card with a *Rotate & send* dialog (recipient email + confirmation) and a copyable integration snippet. Extend the existing rotate endpoint with an optional email. Smallest change, reuses existing auth and UI, one new backend endpoint behaviour.
- **B: Full provisioning wizard in `/roles`.** Rejected — duplicates the existing Create App dialog and app-detail tabs.
- **C: Integration guide page only.** Rejected — does not solve rotation or delivery.

## How it will be built

### Backend

1. `backend/src/services/emailService.js`
   - Add `sendApiKeyEmail({ to, appName, slug, rawKey, actor })` using the existing transporter.
   - Return `{ sent: boolean, error?: string }`; swallow SMTP failures after logging so rotation still succeeds.
   - HTML-escape all interpolated values with the existing `escapeHtml`.
2. `backend/src/routes/rbac.js`
   - Extend `POST /api/rbac/apps/:slug/rotate-key` to accept optional `{ email }`.
   - Rotate as today; if email supplied, call `sendApiKeyEmail`.
   - Extend the `rbac_api_key_rotated` audit entry with `delivered` / `deliveryError` — never include the raw key.
   - Respond `{ success, api_key, emailSent, emailError? }`.
3. Tests (Vitest, focused file): rotation returns a fresh raw key; email failure still yields 200 with `emailSent: false`; audit log records delivery outcome without the key. Mock only the DB pool and mail helper — the DB call is unavoidable in a unit test.

### Frontend

1. `frontend/src/services/api.js`
   - Add `rotateRbacAppKey(slug, email)` → `POST /rbac/apps/:slug/rotate-key`.
2. `frontend/src/pages/AppRoleDetail.jsx`
   - Replace the dead "Show API Key" button with "Rotate & send": dialog asks for recipient email, warns that the current key stops working immediately.
   - On success show the returned key once in a copyable `<code>` block, plus a toast indicating whether email succeeded or failed.
   - Add an "Integration" block with a copyable curl example using `appSlug` and a `X-Api-Key: <key>` placeholder, pointed at `${window.location.origin}/api/authorize`.
   - Keep the existing super-admin gate and visual style (Card / Dialog / Button / toast).

## What is left to the builder

- Exact snippet wording and styling, consistent with the existing card/dialog components.
- Decide whether to also offer "email only" for the key just created in the Create App dialog; default is no, since that dialog already shows the key once.
