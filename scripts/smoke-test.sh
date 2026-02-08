#!/bin/bash
# scripts/smoke-test.sh — Post-deployment smoke tests for HogCaster
set -euo pipefail

APP_URL="${1:?Usage: scripts/smoke-test.sh <APP_URL>}"
PASS=0
FAIL=0

check() {
  local description="$1"
  local expected="$2"
  local actual="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS: $description (got $actual)"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $description (expected $expected, got $actual)"
    FAIL=$((FAIL + 1))
  fi
}

echo "Running smoke tests against $APP_URL"
echo "--------------------------------------"

# 1. Health endpoint returns 200
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -f "$APP_URL/api/health" || echo "000")
check "Health endpoint returns 200" "200" "$STATUS"

# 2. Auth works — unauthenticated request returns 401
STATUS=$(curl -s -o /dev/null -w '%{http_code}' "$APP_URL/api/broadcasts")
check "Unauthenticated /api/broadcasts returns 401" "401" "$STATUS"

# 3. Webhook endpoint rejects unsigned requests
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$APP_URL/api/webhooks/resend")
check "Unsigned webhook POST returns 401" "401" "$STATUS"

# 4. Static assets load
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -f "$APP_URL/static/htmx.min.js" || echo "000")
check "Static htmx.min.js returns 200" "200" "$STATUS"

echo "--------------------------------------"
echo "Results: $PASS passed, $FAIL failed"

# 5. Inngest registration (manual check)
echo ""
echo "MANUAL CHECK: Verify Inngest function registration"
echo "  -> Open the Inngest dashboard and confirm 'send-broadcast' and 'send-batch' are listed."

if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
