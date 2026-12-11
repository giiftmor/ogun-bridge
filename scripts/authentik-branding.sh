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
  # Tolerate .env lines that are not valid shell (e.g. unquoted values
  # containing spaces): the source runs in a `|| true` context so later
  # lines still load, and the Authentik vars are parsed directly below
  # if they did not come through.
  # shellcheck disable=SC1091
  . "./.env" 2>/dev/null || true
  set +a
fi

# Fallback: extract AUTHENTIK_URL / AUTHENTIK_TOKEN straight from .env
# if sourcing did not provide them.
for _var in AUTHENTIK_URL AUTHENTIK_TOKEN; do
  if [[ -z "${!_var:-}" && -f ".env" ]]; then
    _raw="$(grep -E "^${_var}=" ".env" | tail -n 1 | cut -d= -f2- | tr -d '\r' || true)"
    _raw="${_raw#[\"\']}"
    _raw="${_raw%[\"\']}"
    printf -v "${_var}" '%s' "${_raw}"
    export "${_var}"
  fi
done
unset _var _raw

if [[ -z "${AUTHENTIK_URL:-}" ]]; then
  echo "ERROR: AUTHENTIK_URL is unset (expected in .env at repo root)" >&2
  exit 1
fi

if [[ -z "${AUTHENTIK_TOKEN:-}" ]]; then
  echo "ERROR: AUTHENTIK_TOKEN is unset (expected in .env at repo root)" >&2
  exit 1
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

python3 - <<'PYEOF'
import json
import os
import sys
import urllib.error
import urllib.request

BASE_URL = os.environ["AUTHENTIK_URL"].rstrip("/")
TOKEN = os.environ["AUTHENTIK_TOKEN"]
DRY_RUN = os.environ.get("DRY_RUN", "0") == "1"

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


def request(method, path, payload=None, quiet=False):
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
            return resp.status, (json.loads(body) if body.strip() else {})
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        if quiet:
            return exc.code, {}
        print(f"ERROR: {method} {path} failed with HTTP {exc.code}", file=sys.stderr)
        print(f"Response body: {body}", file=sys.stderr)
        sys.exit(1)
    except urllib.error.URLError as exc:
        if quiet:
            return 0, {}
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
    status, _ = request(method, path, payload)
    print(f"{method} {path} -> HTTP {status}")

# Verify: read back brand + settings and report the resulting state.
_, brand = request("GET", f"/api/v3/core/brands/{BRAND_ID}/")
_, settings = request("GET", "/api/v3/admin/settings/")
_, flow = request("GET", "/api/v3/flows/instances/default-authentication-flow/")

css = brand.get("branding_custom_css") or ""
print(f"branding_title={brand.get('branding_title')}")
print(f"branding_custom_css length: {len(css)} characters")
print(f"footer_links={json.dumps(settings.get('footer_links'))}")
print(f"flow title={flow.get('title')}")
# ui_theme / default_locale are read-only and only exposed on the
# "current brand" representation, not the by-ID brand used above.
_, current = request("GET", "/api/v3/core/brands/current/", quiet=True)
ui_theme = current.get("ui_theme") or "automatic"
default_locale = current.get("default_locale") or ""
print(
    "ui_theme and default_locale are not settable via the API in this "
    "Authentik version \u2014 left at their current values "
    f'(ui_theme={ui_theme}, default_locale="{default_locale}").'
)
PYEOF
