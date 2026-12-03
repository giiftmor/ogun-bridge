# RBAC API key provisioning for admins — implementation plan

## Goal

From the existing `/roles/:slug` admin page, an admin can rotate a consuming app's API key, optionally email it to a developer, see/copy the new key once, and copy a working `POST /api/authorize` integration snippet. Email delivery is best-effort and never blocks rotation.

Spec: `docs/superpowers/specs/2026-11-22-rbac-api-key-provisioning-design.md` (approved).

## Context / exact current state

- `backend/src/routes/rbac.js:956` — `POST /api/rbac/apps/:slug/rotate-key` already generates `crypto.randomBytes(24).toString('hex')`, bcrypt-hashes it, updates `apps.api_key`, writes an `rbac_api_key_rotated` audit entry, and returns `{ success: true, api_key: rawKey }`. It takes no email and has no UI.
- `backend/src/services/emailService.js:16` — `createTransporterFromConfig(config)` returns a nodemailer transport or `null`; `getMailConfig()` (line 91) loads SMTP config; `escapeHtml` (line 6) exists. Reuse these.
- `frontend/src/services/api.js:770-792` — flat list of `apiClient` RBAC methods; no rotate method.
- `frontend/src/pages/AppRoleDetail.jsx:129` — `showApiKey` state; lines 428-447 — the broken "Show API Key" button (reads `selectedApp.api_key`, which `GET /rbac/apps` never returns). Super-admin gate is `currentUser?.role === 'super_admin'`.
- Frontend has no test runner. Backend uses Vitest (`cd backend && npm test -- --run <files>`).
- **Pre-existing, unrelated failures:** `tests/rbac-apps.test.js` has 30 failures at HEAD (its `vi.mock('../src/middleware/auth.js')` omits `requireModule`), plus an unhandled rejection in `tests/auth-middleware.test.js`. Do not fix them here; confirm the new tests pass and the failure count does not increase.
- The working tree already contains unrelated uncommitted work (`docker-compose.yml` DNS override, backend crash fix, changelog). Stage only the files named in each task — never `git add -A`.

---

## Task 1 — Backend: best-effort API key email helper (TDD)

**Files:** Create `backend/tests/api-key-email.test.js`; modify `backend/src/services/emailService.js`.

**Step 1 — Write the failing test**

```js
import { describe, it, expect, vi, beforeEach } from 'vitest'

const sendMail = vi.fn()
const createTransport = vi.fn(() => ({ sendMail }))
vi.mock('nodemailer', () => ({ default: { createTransport } }))

const mockGetServiceConfig = vi.fn()
vi.mock('../src/services/config.js', () => ({
  getServiceConfig: mockGetServiceConfig,
  SERVICE_SMTP: 'smtp',
}))
vi.mock('../src/lib/db.js', () => ({
  default: { query: vi.fn().mockResolvedValue({ rows: [] }) },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockGetServiceConfig.mockResolvedValue({
    host: 'smtp.spectres.co.za', port: 587, user: 'noreply@spectres.co.za',
    password: 'secret', fromName: 'Spectres', fromAddress: 'noreply@spectres.co.za',
  })
  sendMail.mockResolvedValue({ messageId: 'test-id' })
})

describe('sendApiKeyEmail', () => {
  it('sends an escaped key email and reports success', async () => {
    const { sendApiKeyEmail } = await import('../src/services/emailService.js')
    const result = await sendApiKeyEmail({
      to: 'dev@example.com', appName: '<b>Thoth</b>', slug: 'thoth',
      rawKey: 'abc&123', actor: 'admin',
    })
    expect(result).toEqual({ sent: true })
    expect(sendMail).toHaveBeenCalledTimes(1)
    const msg = sendMail.mock.calls[0][0]
    expect(msg.to).toBe('dev@example.com')
    expect(msg.text).toContain('abc&123')
    expect(msg.html).toContain('&lt;b&gt;Thoth&lt;/b&gt;')
    expect(msg.html).not.toContain('<b>Thoth</b>')
  })

  it('reports failure rather than throwing when SMTP is unconfigured', async () => {
    mockGetServiceConfig.mockResolvedValue({})
    const { sendApiKeyEmail } = await import('../src/services/emailService.js')
    const result = await sendApiKeyEmail({ to: 'dev@example.com', appName: 'Thoth', slug: 'thoth', rawKey: 'abc' })
    expect(result.sent).toBe(false)
    expect(result.error).toBeTruthy()
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('reports failure rather than throwing when sendMail rejects', async () => {
    sendMail.mockRejectedValue(new Error('SMTP down'))
    const { sendApiKeyEmail } = await import('../src/services/emailService.js')
    const result = await sendApiKeyEmail({ to: 'dev@example.com', appName: 'Thoth', slug: 'thoth', rawKey: 'abc' })
    expect(result.sent).toBe(false)
    expect(result.error).toContain('SMTP down')
  })
})
```

**Step 2 — Verify RED:** `cd backend && npm test -- --run tests/api-key-email.test.js 2>&1 | tail -20` → fails importing the missing `sendApiKeyEmail`.

**Step 3 — Implement in `backend/src/services/emailService.js`** (append after `getMailConfig`):

```js
export async function sendApiKeyEmail({ to, appName, slug, rawKey, actor }) {
  try {
    const config = await getMailConfig()
    const transporter = await createTransporterFromConfig(config)
    if (!transporter) return { sent: false, error: 'SMTP not configured' }

    const safeApp = escapeHtml(appName)
    const safeSlug = escapeHtml(slug)
    const safeKey = escapeHtml(rawKey)
    const text = `A new Ogun Bridge API key was generated for ${appName} (${slug}).\n\nAPI key: ${rawKey}\n\nThis key is shown only once. Store it securely; it cannot be recovered later. Rotating it invalidates the previous key immediately.\n\nGenerated by ${actor || 'an administrator'}.`
    const html = `<p>A new Ogun Bridge API key was generated for <strong>${safeApp}</strong> (<code>${safeSlug}</code>).</p><p>API key: <code>${safeKey}</code></p><p><strong>This key is shown only once.</strong> Store it securely; it cannot be recovered later. Rotating it invalidates the previous key immediately.</p><p>Generated by ${escapeHtml(actor || 'an administrator')}.</p>`

    await transporter.sendMail({
      from: `"${config.fromName || 'Spectres'}" <${config.fromAddress || 'noreply@spectres.co.za'}>`,
      to,
      subject: `Ogun Bridge API key for ${appName}`,
      text,
      html,
    })
    logger.info('API key email sent', { to, slug, actor })
    return { sent: true }
  } catch (error) {
    logger.warn('API key email failed', { to, slug, error: error.message })
    return { sent: false, error: error.message }
  }
}
```
Never log `rawKey`. `escapeHtml` already exists at line 6.

**Step 4 — Verify GREEN:** same command → 3 tests pass.

**Step 5 — Commit:** `git add backend/tests/api-key-email.test.js backend/src/services/emailService.js && git commit -m "test: best-effort API key email delivery for RBAC apps"`.

---

## Task 2 — Backend: extend rotate-key endpoint (TDD)

**Files:** Create `backend/tests/rbac-key-rotation.test.js`; modify `backend/src/routes/rbac.js`.

**Step 1 — Write the failing test**

Mirror the mocks from `backend/tests/rbac-apps.test.js:1-31` **but include `requireModule`** (the omission is why that file fails at HEAD):

```js
const mockPoolQuery = vi.fn()
vi.mock('../src/lib/db.js', () => ({ pool: { query: mockPoolQuery, connect: vi.fn() } }))
const mockAudit = vi.fn()
vi.mock('../src/services/auditService.js', () => ({ createAuditLog: mockAudit }))
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req, res, next) => next(),
  requireSuperAdmin: (req, res, next) => next(),
  requireAppApiKey: (req, res, next) => next(),
  requireRole: () => (req, res, next) => next(),
  requireModule: () => (req, res, next) => next(),
}))
const mockSendApiKeyEmail = vi.fn()
vi.mock('../src/services/emailService.js', () => ({ sendApiKeyEmail: mockSendApiKeyEmail }))
```

Write a `callRoute(method, path, reqOverrides)` helper whose `next()` **returns** the next handler's result (`return handlers[index](req, res, createNext(index + 1))`) so the async route handler is awaited; `makeRes()` should expose `statusCode` via `status = vi.fn(code => { res.statusCode = code; return res })`. Find the route with `rbacRouter.stack.find(l => l.route?.path === '/apps/:slug/rotate-key' && l.route.methods.post)`.

Required cases:
1. No email → `res.statusCode === 200`, `res.json` called with `{ success: true, api_key: expect.stringMatching(/^[0-9a-f]{48}$/), emailSent: false }`; `mockSendApiKeyEmail` not called; audit `changes` has `key_rotated: true`, no `api_key` field anywhere in the audit call.
2. Valid email, send succeeds → mock resolves `{ sent: true }`; response has `emailSent: true`; helper called with `{ to: 'dev@example.com', appName: expect.any(String), slug: 'thoth', rawKey: <same key as response>, actor: 'testadmin' }`; audit `changes.delivered === true`.
3. Email fails → mock resolves `{ sent: false, error: 'SMTP down' }`; response still 200 with `emailSent: false`, `emailError: 'SMTP down'`; audit `changes.delivered === false` and `changes.deliveryError === 'SMTP down'`.
4. Invalid email (`'not-an-email'`) → 400, no UPDATE query, no email, no audit.
5. App not found (first query returns `{ rows: [] }`) → 404.

Note: query 1 selects the app (`SELECT id FROM apps`), query 2 is the `UPDATE apps SET api_key`; configure `mockPoolQuery.mockResolvedValueOnce(...)` accordingly. `req.user` default `{ role: 'super_admin', username: 'testadmin' }`.

**Step 2 — Verify RED:** `cd backend && npm test -- --run tests/rbac-key-rotation.test.js 2>&1 | tail -25` → fails on response shape / missing email behaviour.

**Step 3 — Modify `backend/src/routes/rbac.js:956-986`:**

- Import `sendApiKeyEmail` alongside the existing imports (line 9 area).
- Destructure `{ email } = req.body` (guard `req.body || {}`).
- Validate: `const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/`; if email is provided and fails → `throw new AppError('VALIDATION_ERROR', 'A valid email address is required')`.
- Keep key generation/hash/update exactly as-is.
- After the update:
  ```js
  let delivery = { sent: false, error: null }
  if (email) {
    delivery = await sendApiKeyEmail({
      to: email,
      appName: app.rows[0].name || slug, // add `name` to the SELECT at line 959
      slug,
      rawKey,
      actor: req.user?.username || 'system',
    })
  }
  ```
  Change the SELECT to `SELECT id, name FROM apps WHERE slug = $1`.
- Extend audit `changes` to `{ key_rotated: true, email_requested: !!email, delivered: delivery.sent, deliveryError: delivery.error || null }`. Never put `rawKey` in the audit entry.
- Respond:
  ```js
  return res.json({
    success: true,
    api_key: rawKey,
    emailSent: delivery.sent,
    ...(delivery.error ? { emailError: delivery.error } : {}),
  })
  ```
- Leave the existing catch/error mapping untouched.

**Step 4 — Verify GREEN:** same command → 5 tests pass. Then `npm run test:syntax`.

**Step 5 — Commit:** `git add backend/tests/rbac-key-rotation.test.js backend/src/routes/rbac.js && git commit -m "feat: rotate and email RBAC app API keys from admin API"`.

---

## Task 3 — Frontend: API client method and "Rotate & send" UI

**Files:** Modify `frontend/src/services/api.js`, `frontend/src/pages/AppRoleDetail.jsx`.

**Step 1 — `frontend/src/services/api.js:774`**, after `updateRbacApp`:

```js
async rotateRbacAppKey(slug, email) {
  return this.request(`/rbac/apps/${slug}/rotate-key`, { method: 'POST', body: JSON.stringify({ email }) })
}
```
(`JSON.stringify` drops `undefined`, so omitting email sends `{}`.)

**Step 2 — `frontend/src/pages/AppRoleDetail.jsx`:**

- At line ~129 replace `const [showApiKey, setShowApiKey] = useState(false)` with:
  ```js
  const [keyDialogOpen, setKeyDialogOpen] = useState(false)
  const [keyEmail, setKeyEmail] = useState('')
  const [rotatedKey, setRotatedKey] = useState(null)
  ```
- Add a mutation next to `updateApp` (line 183):
  ```js
  const rotateKey = useMutation({
    mutationFn: ({ slug, email }) => apiClient.rotateRbacAppKey(slug, email),
    onSuccess: (data) => {
      setRotatedKey(data.api_key)
      setKeyDialogOpen(false)
      setKeyEmail('')
      queryClient.invalidateQueries({ queryKey: ['rbac-audit', slug] })
      if (data.emailSent) toast.success('Key rotated and emailed to the developer')
      else if (keyEmail) toast.success('Key rotated — email failed: ' + (data.emailError || 'unknown error'))
      else toast.success('Key rotated — copy it now')
    },
    onError: (e) => toast.error(e.message),
  })
  ```
- Replace lines 433-435 with a single super-admin action:
  ```jsx
  <Button variant="ghost" size="sm" onClick={() => { setRotatedKey(null); setKeyDialogOpen(true) }}>
    <Key className="h-3.5 w-3.5 mr-1" /> Rotate &amp; send API Key
  </Button>
  ```
- Replace the dead `showApiKey && selectedApp?.api_key` block (443-447) with:
  - A key-result block shown when `rotatedKey` exists: `<code className="... select-all break-all">` with the raw key, a `Copy` button (`navigator.clipboard.writeText(rotatedKey)` + toast), and a warning line "This key is shown once — the old key no longer works." Import `Copy` from `lucide-react` (line 4-7 import list).
  - An "Integration" block for non-`ogun` apps, always visible, with a copyable `<pre>`:
    ```js
    const authorizeSnippet = `curl -X POST ${window.location.origin}/api/authorize \\
      -H "Content-Type: application/json" \\
      -H "X-Api-Key: <API_KEY>" \\
      -d '{"appSlug":"${slug}","user":{"sub":"<oidc-sub>","email":"<email>"},"groups":["<group>"]}'`
    ```
    (Compute inside the component after `slug` is defined.) Use the same `Copy` button pattern.
- Add the confirmation `Dialog` near the other dialogs at the bottom: `DialogHeader/Title/Description`, an `<Input type="email" placeholder="developer@example.com" value={keyEmail} ...>` (empty allowed = no email), explanatory text "The current key stops working immediately. The new key can never be retrieved after you close this page.", `DialogFooter` with Cancel (`setKeyDialogOpen(false)`) and Confirm (`rotateKey.mutate({ slug, email: keyEmail || undefined })`, `disabled={rotateKey.isPending}`).
- Keep the existing super-admin gate and Card/Dialog/Button/toast styling. Do not touch the Roles/Users/Mappings/Schema/Audit tabs.

**Step 3 — Verify:** `cd frontend && npm run lint` and `npm run build` (both must exit 0). Then manually load `spectres:3331/roles/<slug>` (super-admin), confirm the old button is gone, the rotate dialog works, and the snippet renders with the correct app slug.

**Step 4 — Commit:** `git add frontend/src/services/api.js frontend/src/pages/AppRoleDetail.jsx && git commit -m "feat: rotate and send RBAC app API keys from app detail page"`.

---

## Task 4 — Changelog, deploy, end-to-end verification

**Files:** Modify `CHANGELOG.md` (under `## [Unreleased]` → `### Added`):

```
- 2026-11-22: Add admin UI on /roles/:slug to rotate an app's RBAC API key, optionally email it to a developer, and copy a POST /api/authorize integration snippet
```

Do not run `release.sh` unless all verification passes. Attempt the central changelog on evo (`ssh evo@100.85.216.53 ...`); if SSH still fails with `tailscale: failed to look up local user "evo"`, report it rather than blocking.

**Verification order:**

1. `cd backend && npm test -- --run tests/api-key-email.test.js tests/rbac-key-rotation.test.js tests/startup-health.test.js tests/liveness.test.js` → 0 failures.
2. `cd backend && npm test 2>&1 | tee /tmp/opencode/ogun-keyprov-full.log | tail -15` → new failures 0; known pre-existing 30 failures in `rbac-apps.test.js` plus the auth-middleware unhandled rejection may remain.
3. `cd frontend && npm run lint && npm run build` → exit 0.
4. `docker compose up -d --build backend frontend` from repo root; wait for `curl -fsS http://spectres:3333/health` to return `{"status":"healthy"}`.
5. Confirm routes are mounted: `curl -s -o /dev/null -w '%{http_code}\n' http://spectres:3333/api/rbac/apps` → `401` (not `404`).
6. In the UI, rotate a non-production test app's key with an email, confirm the one-time key appears, the toast reports the SMTP failure honestly (SMTP is currently down), and an `rbac_api_key_rotated` audit entry appears with `delivered: false` and no key. If a real key is rotated, notify the app owner out of band.

**Completion claim requires:** fresh output from steps 1–5 in this message. If step 4 or 5 fails, do not claim completion — investigate with `docker logs --tail 100 ogun-bridge-backend`.

Commit the changelog entry with `git add CHANGELOG.md && git commit -m "docs: changelog for RBAC API key provisioning"` only if the whole file's staged content is intended; otherwise leave it uncommitted and say so.
