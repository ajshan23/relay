#!/usr/bin/env bash
#
# After a web build: gives Sentry the source maps, so an error in a browser shows our own code, and
# deletes them, so they are never on the site. Does nothing without its three settings (in .env or the
# environment): SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT_WEB. SENTRY_URL for a server other than sentry.io.
#
#   scripts/upload-source-maps.sh
#
# A failed upload never fails a deploy: errors are still reported, only harder to read. The maps are
# deleted either way.

set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
CLI_VERSION="4.9.0"
STATIC="apps/web/.next/static"

# One setting from .env, unless the environment has it. The value is never printed.
setting() {
  local name="$1"
  [ -n "${!name:-}" ] && { printf '%s' "${!name}"; return; }
  [ -f .env ] && grep -E "^$name=" .env | tail -1 | cut -d= -f2- | sed -E "s/^[\"'](.*)[\"']\$/\1/"
}

SENTRY_AUTH_TOKEN="$(setting SENTRY_AUTH_TOKEN)"
org="$(setting SENTRY_ORG)"
project="$(setting SENTRY_PROJECT_WEB)"
SENTRY_URL="$(setting SENTRY_URL)"
[ -n "$SENTRY_URL" ] && export SENTRY_URL

if [ -n "$SENTRY_AUTH_TOKEN" ] && [ -n "$org" ] && [ -n "$project" ]; then
  export SENTRY_AUTH_TOKEN
  if timeout 300 npx --yes "@sentry/cli@$CLI_VERSION" sourcemap upload \
    --release "$(git rev-parse HEAD | cut -c1-12)" "$org/$project" "$STATIC"; then
    echo "source maps uploaded"
  else
    echo "source maps NOT uploaded; errors will show shrunk code until the next build"
  fi
else
  echo "source maps: no Sentry settings, nothing to upload"
fi

find "$STATIC" -name '*.map' -delete
