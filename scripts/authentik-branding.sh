#!/usr/bin/env bash
# Idempotent Authentik branding + copy overrides for Ogun Bridge SSO.
# Restyles the live Authentik sign-in flow (crimson brand, Inter font,
# custom footer link, retitled flow) so it feels like part of Ogun Bridge.
#
# Usage: scripts/authentik-branding.sh [--dry-run]
# Reads AUTHENTIK_URL and AUTHENTIK_TOKEN from .env in the repo root.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

if [[ -f ".env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "./.env"
  set +a
fi

DRY_RUN=0
for arg in "$@"; do
  if [[ "${arg}" == "--dry-run" ]]; then
    DRY_RUN=1
  else
    echo "ERROR: unknown argument: ${arg} (only --dry-run is supported)" >&2
    exit 1
  fi
done

export DRY_RUN

# Credentials are only required for a live apply; --dry-run must work
# with no AUTHENTIK_* set at all.
if [[ "${DRY_RUN}" -ne 1 ]]; then
  if [[ -z "${AUTHENTIK_URL:-}" ]]; then
    echo "ERROR: AUTHENTIK_URL is unset (expected in .env at repo root)" >&2
    exit 1
  fi

  if [[ -z "${AUTHENTIK_TOKEN:-}" ]]; then
    echo "ERROR: AUTHENTIK_TOKEN is unset (expected in .env at repo root)" >&2
    exit 1
  fi
fi

python3 - <<'PYEOF'
import json
import os
import sys
import urllib.error
import urllib.request

DRY_RUN = os.environ.get("DRY_RUN", "0") == "1"

# Credentials are only read when actually applying; a dry run must not
# require AUTHENTIK_URL / AUTHENTIK_TOKEN (and never prints the token).
BASE_URL = ""
TOKEN = ""
if not DRY_RUN:
    BASE_URL = os.environ["AUTHENTIK_URL"].rstrip("/")
    TOKEN = os.environ["AUTHENTIK_TOKEN"]

BRAND_ID = "54af68ac-72ec-4f62-a61b-81b4412ac421"

CSS = """:root { --ak-accent: #C3125C; --ak-accent-light: #e0156a; }
body, .pf-c-login, .ak-flow-executor { font-family: Inter, "DM Sans", system-ui, sans-serif; }
.pf-c-button.pf-m-primary { background: #C3125C; border-color: #C3125C; border-radius: 6px; font-weight: 500; }
.pf-c-button.pf-m-primary:hover { background: #e0156a; border-color: #e0156a; }
.pf-c-form-control:focus { border-color: #C3125C; }
.ak-flow-executor .pf-c-card { border: 0.5px solid #e8e8ea; border-radius: 10px; }
.ak-brand-logo, .ak-brand { max-height: 44px; }
footer a[href*="goauthentik"], .pf-c-login__footer a[href*="goauthentik"] { display: none; }
"""

# Brand PATCH: exactly these two fields. ui_theme / default_locale /
# ui_footer_links are read-only in Authentik 2026.11.0 and must not be
# sent; branding_logo is left untouched. Footer links live in the
# global admin settings instead.
BRAND_PAYLOAD = {
    "branding_title": "Spectres",
    "branding_custom_css": CSS,
}

SETTINGS_PAYLOAD = {
    "footer_links": [
        {
            "name": "Trouble signing in?",
            "href": "https://ogun.spectres.co.za/forgot-password",
        }
    ],
}

FLOW_PAYLOAD = {"title": "Sign in to Spectres"}

OPERATIONS = [
    ("PATCH", f"/api/v3/core/brands/{BRAND_ID}/", BRAND_PAYLOAD),
    ("PATCH", "/api/v3/admin/settings/", SETTINGS_PAYLOAD),
    ("PATCH", "/api/v3/flows/instances/default-authentication-flow/", FLOW_PAYLOAD),
]


def request(method, path, payload=None, tolerant=False):
    """Return (status, parsed_body, error). Non-tolerant calls exit on error."""
    url = BASE_URL + path
    data = None
    headers = {
        "Authorization": f"Bearer {TOKEN}",
        "Accept": "application/json",
    }
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            return resp.status, (json.loads(body) if body.strip() else {}), None
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        if tolerant:
            return exc.code, {}, f"HTTP {exc.code}: {body[:300]}"
        print(f"ERROR: {method} {path} failed with HTTP {exc.code}", file=sys.stderr)
        print(f"Response body: {body}", file=sys.stderr)
        sys.exit(1)
    except urllib.error.URLError as exc:
        if tolerant:
            return 0, {}, f"request failed: {exc.reason}"
        print(f"ERROR: {method} {path} failed: {exc.reason}", file=sys.stderr)
        sys.exit(1)


if DRY_RUN:
    for method, path, payload in OPERATIONS:
        print(f"{method} {path}")
        print(json.dumps(payload, indent=2))
        print()
    print("Dry run: no HTTP requests made.")
    sys.exit(0)

for method, path, payload in OPERATIONS:
    status, _, _ = request(method, path, payload)
    print(f"{method} {path} -> HTTP {status}")

# Verify: read back brand + settings and report the resulting state.
_, brand, _ = request("GET", f"/api/v3/core/brands/{BRAND_ID}/")
_, settings, _ = request("GET", "/api/v3/admin/settings/")
_, flow, _ = request("GET", "/api/v3/flows/instances/default-authentication-flow/")

css = brand.get("branding_custom_css") or ""
print(f"branding_title={brand.get('branding_title')}")
print(f"branding_custom_css length: {len(css)} characters")
print(f"footer_links={json.dumps(settings.get('footer_links'))}")
print(f"flow title={flow.get('title')}")
# ui_theme / default_locale are read-only and only exposed on the
# "current brand" representation, not the by-ID brand used above.
status, current, err = request("GET", "/api/v3/core/brands/current/", tolerant=True)
if err is None and status == 200 and "ui_theme" in current and "default_locale" in current:
    print(
        "ui_theme and default_locale are not settable via the API in this "
        "Authentik version \u2014 left at their current values "
        f'(ui_theme={current.get("ui_theme")}, default_locale="{current.get("default_locale") or ""}").'
    )
else:
    reason = err if err is not None else f"unexpected response (HTTP {status})"
    print(
        "ui_theme and default_locale are not settable via the API in this "
        "Authentik version, but their current values could not be read "
        f"(GET /core/brands/current/ failed: {reason}); left unchanged."
    )
PYEOF
