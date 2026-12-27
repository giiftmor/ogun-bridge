# Ogun Bridge — Rebrand Child Doc

**Parent (SSOT):** [`/opt/docs/REBRAND-MASTER.md`](../../../../opt/docs/REBRAND-MASTER.md) — full information, task list, rename matrix, prod-safety rules.
**Sources used:** Parent doc; `/opt/docs/rename-rebrand/BRIEFING-source.md` (name, accent, locked-mark rule); `/store/Branding/business apps/ogun-bridge-*` (assets).
**Host / path:** nexus `~/projects/ogun-bridge` (`/home/ghost/projects/ogun-bridge`). **Prod: yes, dual dev+prod in same repo.**

## Information for this repo
- Name **unchanged: Ogun Bridge**. Accent `#F59E0B`. Mark: crest shield with 26° diagonal bar and central circular node.
- Assets: `ogun-bridge-mark.svg`, `ogun-bridge-mark-mono.svg`, `ogun-bridge-lockup-{h,v}-{dark,light}.svg`, `ogun-bridge-favicon.ico` in `/store/Branding/business apps/`. Locked-mark rule (26°, glow, 16px QA) applies.
- Stacks: root `docker-compose.yml` = prod (`ogun-bridge-backend` :3333, `ogun-bridge-frontend` :3331, networks `ogun-network` + external `thoth-esu-gateway_thoth-network`; OIDC redirect `https://ogun.spectres.co.za/auth/callback`). Dev/nested compose stacks: `mobile-ui/docker-compose.yml`, `password-history/docker-compose.yml`, `password-ldap/docker-compose.yml` (nested git repos).
- **Gate 0 git state (important):** on `handling-minor-bugs` (+30 ahead), **dirty** — `M AGENTS.md`, `M PROJECT-SCOPE.md`, `M docs/superpowers/plans/2026-11-22-rbac-api-key-provisioning.md`, `M frontend/src/pages/SchemaMapper.jsx`, `m password-ldap`, `?? PLAN-webfetch-escalation.md`, `?? frontend/src/pages/ServiceDetail.jsx`; nested `password-ldap` has 4 modified backend files. **Do not clobber or reset.**
- Old-name hits: ~26 files (mostly cross-references to Tailnet Portal / Spectres Pantheon).

## Tasks for this repo
1. [x] Fork from current HEAD onto a new isolated branch/worktree; leave all existing dirty work and nested subrepo changes intact. — `rebrand/ogun-bridge` worktree `/home/ghost/projects/ogun-bridge-rebrand` (from `d88f5376`); original `/home/ghost/projects/ogun-bridge` (`handling-minor-bugs`, dirty) untouched.
2. [x] Inventory brand touchpoints: `frontend/index.html`, `frontend/public/*`, manifests, favicons, OG, CSS tokens, navbar/login/loading, backend mail/templates, `mobile-ui/`, `password-history/`, `password-ldap/`, README/docs. — frontend public/index/src/copy audited; `mobile-ui/`, `password-history/`, `password-ldap/` are empty gitlink placeholders in this checkout (no brand assets).
3. [x] Apply `ogun-bridge-*` assets (dark/light/mono/ico; 16px QA; transparent glow padding) and accent `#F59E0B`. — locked assets byte-identical (`cmp`) in `frontend/public/brand/` + favicon/ico/png/apple-touch/maskable; manifest + theme-color `#F59E0B`; CSS accent tokens switched to Ogun amber family (light+dark); Sidebar/Login use locked mark `<img>` (composition only).
4. [x] Align cross-references to the new product names (**Mesh Ops**, **Pantheon Hub**) where this repo mentions them; keep `thoth-esu-gateway_thoth-network` external link working. — Spectres Pantheon display/copy aligned to Pantheon Hub in `AGENTS.md`, `PROJECT-SCOPE.md`, `ARCHITECTURE.html`, `backend/src/lib/db.js` seed display name, `backend/tests/rbac-apps.test.js` fixture name; compat slugs/IDs/URLs/callbacks/ports/network kept (`spectres-pantheon` slug, `thoth-esu-gateway_thoth-network`, `https://ogun.spectres.co.za/auth/callback`).
5. [x] Build/test on a dev/nested stack only; prod stays untouched. — `frontend`: `npm ci` + `npm run build` PASS (`vite build`, built in 7.15s). `backend`: `npm ci` + `npm test` PASS (vitest: 25 files, 251 tests). No prod compose/containers touched; nested stacks are empty gitlink placeholders in this checkout.
6. [ ] **HALT — Auth phase:** Ogun Bridge is the central authorizer — verify Authentik application/provider names, OIDC redirect URIs, RBAC/LDAP app references; explicit go-ahead before changing shared Authentik state.
7. [ ] **Prod gate (explicit confirmation only):** snapshot, rebuild/redeploy prod, verify :3331/:3333 health + login.
8. [ ] Update this stack's `CHANGELOG.md` and `/opt/CHANGELOG.md` (child + master); commit on branch.

**Parent ↔ Child:** child links to parent above; parent lists this child in its Child documents table.
