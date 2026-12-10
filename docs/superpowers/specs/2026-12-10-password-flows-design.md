# Password & User Flow Consolidation — Design

**Date:** 2026-12-10
**Status:** Approved
**Branch:** handling-minor-bugs

## Intent

Ogun Bridge currently offers four unrelated ways to give someone a password —
invite, force reset, generated temp password, and set password — implemented as
four near-identical code paths with two different token semantics and three
different email templates. "Force reset" does not actually force anything:
the old password keeps working everywhere, forever.

Authentik and Ogun also look like two different products, so users experience
a jarring hand-off between them, and the Endpoint Authentik skin is the
stock "Welcome to authentik!" screen with no branding beyond a logo.

This change consolidates password handling into one token pipeline, makes
force-reset a real account lock, and restyles Authentik so the two systems
are visually indistinguishable.

## Why now

- A locked-out user currently has no self-service path from Authentik's login
  screen: the identification stage has `recovery_flow = None`, so there is no
  "Forgot password?" link at all.
- `POST /auth/forgot-password` exists, is reachable at `/forgot-password`,
  but nothing in the product links to it. It is a third, unreachable reset
  implementation.
- The temp-password path returns a plaintext password with no expiry and no
  change requirement — an immortal credential.
- The user base is non-technical. Every extra screen or choice is a support
  call.

## What exists today

| Flow | Endpoint | Token | Email | Lock |
|---|---|---|---|---|
| Invite | `POST /api/invite/send/:username` | 7 days | Creation template | none |
| Force reset | `POST /api/invite/force-reset/:username` | 24 hours | Reset template | **none** |
| Temp password | `POST /api/auth/generate-temp-password` | none | none | none |
| Self-service forgot | `POST /api/auth/forgot-password` | 24 hours | Reset template | none |
| Resend | `POST /api/auth/resend-reset-token` | 24 hours | Reset template | none |
| Set password | `POST /api/auth/reset-password` | from token | n/a | n/a |
| Change password | `POST /api/password/change` | n/a | n/a | n/a |
| Admin sync | `POST /api/password/sync/:username` | n/a | n/a | n/a |

All password-setting paths converge on the same three writes: 389 DS
(`ldapClient.setUserPassword`, verified by bind), Authentik
(`authentikClient.setPassword`), and a bcrypt hash in `auth_users`.

## The constraint that shapes the design

Authentik's password stage (`caa41471`) authenticates through, in order:

```
InbuiltBackend  →  Kerberos  →  LDAPBackend (source: spectres-389ds)  →  Token
```

The LDAP **source** imports users from 389 DS. It cannot write passwords back.
Authentik's own "Change password" flow therefore writes only to Authentik's
database, leaving 389 DS stale — and because `InbuiltBackend` is checked
first, the stale Authentik password would win.

**Consequence:** Ogun must remain the only password writer. It is the only
component that can update 389 DS and Authentik in one transaction. "Hand
password setting to Authentik" is not implementable without silently breaking
the directory.

What *can* be removed is the duplication around it.

## Approaches considered

**A. Ogun owns the password, Authentik owns the face** — chosen.
One token pipeline in Ogun, one email template, one set-password page.
Authentik is restyled to match Ogun and remains the single sign-on entry point,
so one login opens Ogun, Nextcloud, Mailcow and Grafana.

**B. Authentik owns password setting** — rejected. Impossible while 389 DS is
the directory (see above). Any implementation would desync LDAP.

**C. Native one-screen login inside Ogun** — rejected. A native Ogun login
does not create an Authentik session, so users would have to type the password
again at the next app. More code, worse experience across the stack.

## Goals

1. One token table, one pipeline, one email template, one set-password page.
2. Force reset genuinely locks the account until the new password is set.
3. The Authentik sign-in is visually identical to Ogun, with no extra screens.
4. A locked-out or expired-link user can recover without an admin.
5. Every outcome is auditable and attributable.

## Non-goals

- Changing password policy (10 chars, upper, lower, number, special, no spaces).
- Consolidating the four backend copies (`password-ldap/`, `mobile-ui/`,
  `password-history/`) — this design targets `backend/` only.
- Migrating Authentik's password stage backends or the LDAP source.
- Replacing Authentik with Ogun for SSO into other apps.
- Touching `new-user-initial-setup` or `user-enrollment` flows.

## Anti-goals

- Any change that locks an account without a working recovery path.
- Any change that reports a lock when rotation only partly succeeded.
- Any change that leaves an old password valid after a "force reset".

## Design

### 1. One token pipeline

New `backend/src/services/passwordFlows.js`:

- `issueToken({ username, kind, ttlHours, createdBy })` — deletes prior tokens
  for the user, inserts a new 32-byte hex token, returns it.
- `buildLink(token)` — `${APP_URL}/create-password/${token}`. `APP_URL`
  defaults to `https://ogun.spectres.co.za`.
- `sendFlowEmail({ username, kind, to })` — single template
  (`sendPasswordCreationEmail`, already the richest one) with copy selected by
  `kind`.
- `lockAccount(username)` — rotates both backends, revokes sessions, returns
  `{ locked, sessionsRevoked, error }`.

`routes/invite.js`, `routes/auth.js` and `routes/onboarding.js` delegate to it.
The four near-identical implementations collapse into one.

### 2. Invite

`POST /api/invite/send/:username` → `kind = 'invite'`, 7-day token, no lock.
Unchanged behaviour, now sharing the pipeline.

### 3. Force reset — the lock

`POST /api/invite/force-reset/:username`:

```
1. Resolve send-to address (alt_email, else primary). Missing → 400.
2. Issue token (kind = 'force_reset', 24h).
3. Send the email. Failure → 502, nothing else happens, account untouched.
4. Unless the user has never had a password, lockAccount(username):
     a. rotate 389 DS to crypto.randomBytes(32).toString('base64url')
     b. rotate Authentik to the same secret
     c. revoke all Authentik sessions   (GET /core/authenticated_sessions/?user=<pk>, DELETE each)
     d. revoke all Ogun sessions        (deleteUserSessions)
5. Audit password_force_reset { locked, sessionsRevoked, emailSent, ldapRotated, authentikRotated }.
6. Respond 200 { success, locked, sessionsRevoked, message }.
```

**"Never had a password" is defined narrowly:** only a local
`auth_users.password_hash` equal to the invite placeholder
(`$2a$10$placeholderfordummyuseonly`) skips the lock. A missing row or the
OIDC sentinel `'*'` is treated as *has a password and must be locked*, because
a wrong "no password" verdict leaves a working credential in place while a
wrong "has password" verdict only costs the user a trip through the link.

Both rotations are mandatory for a lock to count. If either fails the response
reports `locked: false` and the audit records which side succeeded
(`ldapRotated`, `authentikRotated`), because Authentik checks
`InbuiltBackend` before `LDAPBackend` — a half-rotated account still
authenticates with the old password and must not be reported as locked.

**No compensation, by design.** The previous secret is never retained, so it
cannot be restored. A partial rotation desyncs the two backends but leaves the
account reachable, and it heals on the next action: a retried force reset
rotates the remaining side, and a completed link reset writes the user's own
password to both. The token remains valid either way.

**Ordering is deliberate:** email first, lock second. A lock without a
delivered recovery link is a support incident.

### 4. Temp password — break-glass only

`POST /api/auth/generate-temp-password` keeps its response shape (plaintext
returned once, for an admin reading it down a phone) and additionally:

- generates a policy-passing passphrase (`Otter-Crimson-4821!`) instead of 16
  random characters, because it has to be dictated aloud;
- writes it to 389 DS then Authentik, as today;
- issues a `kind = 'temp'` token and emails the same set-password link;
- stamps `attributes.ogun_temp_password_set_at` on the Authentik user.

A 6-hourly sweep (same `setInterval` pattern as the existing session cleanup in
`index.js`) retires any temp password still in place after 72 hours: it rotates
the account to a fresh random secret — **not** a new dictated passphrase,
since nobody is on the phone to read it — and emails a fresh set-password link.

**"Still in place" is tracked by the marker, so every write path must clear
it.** `attributes.ogun_temp_password_set_at` is removed by the token reset,
the self-service change, the admin password sync, and the password-change
route. A path that forgets to clear it will get the user's new password
rotated out from under them.

The sweep skips any user with no deliverable email address and logs it. It
never creates records and never locks anyone out with no route back — an
unusable temp password is the lesser failure.

### 5. Set password — one page

`/create-password/:token` (`CreatePassword.jsx`) becomes the only set-password
page. It gains an inline "link expired? send me a new one" field, absorbing
that capability from `ResetPassword.jsx`, which becomes a redirect to
`/create-password/:token`.

`POST /api/auth/reset-password` is unchanged except that it:

- accepts any token `kind`;
- clears the temp-password marker;
- revokes every session for that user — all Ogun `auth_sessions` rows and all
  Authentik sessions — once the new password is written. A password change
  signs you out everywhere; that is the point of changing it.

`POST /api/auth/forgot-password` and `/resend-reset-token` delegate to
`issueToken` with `kind = 'self_service'`, 24h, and a deliberately generic
response (no account enumeration).

### 6. Authentik skin

Applied by an idempotent `scripts/authentik-branding.sh` (reads
`AUTHENTIK_URL` / `AUTHENTIK_TOKEN` from `.env`, PATCHes, prints a diff
summary). Nothing is edited by hand in the Authentik UI.

Brand `54af68ac-72ec-4f62-a61b-81b4412ac421` (`auth.spectres.co.za`):

| Field | Value |
|---|---|
| `branding_title` | `Spectres` |
| `branding_custom_css` | Ogun tokens (crimson `#C3125C`, Inter, `#faf7f4` surface, `#e8e8ea` hairline borders, 13px body) |
| `ui_footer_links` | `Trouble signing in?` → `https://ogun.spectres.co.za/forgot-password` |
| `ui_theme` | `light` |
| `default_locale` | `en` |

Flow `default-authentication-flow` retitled **"Sign in to Spectres"**.

Already correct and left alone: implicit consent on Ogun's provider,
`pretend_user_exists = true`, `not_configured_action = skip` on MFA,
`allow_show_password = false`, no enrollment flow, no recovery flow.

The CSS hides the "Powered by authentik" footer and the stock card chrome, and
reuses only stable `ak-flow-*` selectors so an Authentik upgrade degrades to
the stock look rather than breaking.

Result: two screens, both crimson-on-cream, username then password.

### 7. Admin UI

`UserBrowser.jsx` collapses to:

- **Send set-password link** (primary)
- **Force reset** (confirm dialog states plainly: "This locks the account and
  emails a 24-hour link.")
- a break-glass item for the temp password, moved out of the primary row.

### 8. Data changes

Additive only, in `lib/db.js` beside the existing `password_reset_tokens`
block:

```sql
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS kind VARCHAR(32) DEFAULT 'invite';
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS created_by VARCHAR(255);
```

Existing rows keep `kind = 'invite'`, which is accurate.

## Failure modes and recovery

| Situation | Outcome |
|---|---|
| Email send fails during force reset | 502, account untouched, no token consumed |
| LDAP rotation fails | `locked: false`, `ldapRotated: false`, token valid, admin retries |
| Authentik rotation fails | `locked: false`, `authentikRotated: false`, token valid, admin retries |
| LDAP rotated, Authentik failed (or the reverse) | No rollback; account stays reachable with the old password on the un-rotated side; audit records both flags; next reset heals the desync |
| Session revocation fails | `locked: true`, `sessionsRevoked: 0`, warning logged — password is still dead |
| User never had a password (placeholder hash) | Rotation skipped, link only |
| User loses the link | Authentik footer link → Ogun forgot-password → fresh 24h link |
| Link expires while locked | Same recovery path; no admin needed |
| Sweep finds a temp password with no deliverable email | Skipped and logged; the temp password stays valid rather than locking the user out |

## Security considerations

- Tokens stay 32-byte hex, single-use, 24h (force/self-service) or 7d (invite).
- The rotated secret is never logged, returned, or stored.
- Self-service responses never reveal whether an account exists.
- All locks pass through `protectPasswordOperation` and write an audit record
  with actor, entity, and outcome.
- No password ever leaves the server except the break-glass temp password,
  which is already today's behaviour and is now time-limited.

## Rollout

1. Branding script (reversible with one PATCH; can ship first, independently).
2. Backend: `passwordFlows.js`, migration columns, route delegation, session
   revocation, temp-password sweep.
3. Frontend: action menu, `CreatePassword` resend, `ResetPassword` redirect.
4. Rebuild containers; verify with a real user on a staging account:
   force reset → login fails → link works → login succeeds everywhere.

Each step is independently revertible; nothing is destructive.

## What's left to the builder

- The exact word lists for the temp-password passphrase (must satisfy policy).
- The CSS rule set, within the stated tokens and selector discipline.
- Copy for the confirm dialogs and the four email `kind` variants.
