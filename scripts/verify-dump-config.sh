#!/usr/bin/env bash
# Verify the bundle patch in a throwaway DSH_HOME, without touching ~/.dsh or
# any running dsh/AgentDock. Two modes:
#   1. --patch overlay   (manual install path)
#   2. bundle selected   (package placed in profile node_modules and listed in
#                         dsh.profile.bundles)
#
# Requires: a built lib/ (pnpm run build) and a `dsh` on PATH whose version
# matches engines.dsh. Prints the two dump-config files and asserts that the
# official `acp` row is disabled and the `acp-stream` row is present.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DSH_BIN="${DSH_BIN:-dsh}"
PKG_NAME="dsh-acp-live"

if [[ ! -f "$ROOT/lib/index.js" ]]; then
  echo "error: $ROOT/lib/index.js is missing; run 'pnpm run build' first" >&2
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/dsh-acp-live-verify.XXXXXX")"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

echo "dsh binary: $($DSH_BIN --version 2>/dev/null || echo unknown)"
echo "scratch home: $WORK"

dumpA="$WORK/dump-patch.txt"
dumpB="$WORK/dump-bundle.txt"

# --- Mode 1: --patch overlay -------------------------------------------------
cat >"$WORK/overlay.yml" <<YAML
- id: acp
  name: '@deepseek-ai/dsh-acp'
  disabled: true
- insert:
    - id: acp-stream
      name: '$ROOT/lib/index.js'
      inject: [acpAppStartup]
YAML
DSH_HOME="$WORK/home-patch" "$DSH_BIN" --profile acp --patch "$WORK/overlay.yml" --dump-config >"$dumpA" 2>"$WORK/err-patch.txt"
echo "--- mode 1 (--patch) dump: $dumpA"

# --- Mode 2: bundle selected -------------------------------------------------
prof="$WORK/home-bundle/profiles/acp"
mkdir -p "$prof/node_modules/$PKG_NAME"
cp "$ROOT/package.json" "$ROOT/cordis.patch.yml" "$prof/node_modules/$PKG_NAME/"
cp -R "$ROOT/lib" "$prof/node_modules/$PKG_NAME/lib"
cat >"$prof/package.json" <<JSON
{
  "name": "dsh-profile-acp",
  "private": true,
  "dependencies": { "$PKG_NAME": "link:./node_modules/$PKG_NAME" },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app", "$PKG_NAME"]
    }
  }
}
JSON
DSH_HOME="$WORK/home-bundle" "$DSH_BIN" --profile acp --dump-config >"$dumpB" 2>"$WORK/err-bundle.txt"
echo "--- mode 2 (bundle selected) dump: $dumpB"

fail() { echo "ASSERTION FAILED: $1" >&2; exit 1; }

check() {
  local file="$1" label="$2"
  grep -Eq '^[[:space:]]*-[[:space:]]+id:[[:space:]]+acp$' "$file" || fail "$label: no acp row"
  # The acp row block must carry disabled: true somewhere after its id line.
  awk '
    /^[[:space:]]*-[[:space:]]+id:[[:space:]]+acp$/ {inblk=1; next}
    inblk && /^[[:space:]]*-[[:space:]]+id:/ {inblk=0}
    inblk && /disabled:[[:space:]]+true/ {found=1}
    END {exit found?0:1}
  ' "$file" || fail "$label: acp row is not disabled"
  grep -Eq '^[[:space:]]*-[[:space:]]+id:[[:space:]]+acp-stream$' "$file" || fail "$label: no acp-stream row"
  grep -Eq 'acpAppStartup' "$file" || fail "$label: acpAppStartup inject missing"
}

check "$dumpA" "mode 1 (--patch)"
check "$dumpB" "mode 2 (bundle)"

echo
echo "OK: both modes disable the official acp row and insert acp-stream."
echo "=== mode 1 excerpt ==="; grep -n -A4 'id: acp$' "$dumpA" | tail -20 || true
echo "=== mode 2 excerpt ==="; grep -n -A4 'id: acp$' "$dumpB" | tail -20 || true
