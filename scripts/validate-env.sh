#!/bin/bash
# scripts/validate-env.sh

REQUIRED_VARS=(
  "DATABASE_URL"
  "SUPABASE_URL"
  "SUPABASE_ANON_KEY"
  "SUPABASE_SERVICE_ROLE_KEY"
  "INNGEST_EVENT_KEY"
  "INNGEST_SIGNING_KEY"
  "APP_URL"
  "RESEND_WEBHOOK_SECRET"
)

missing=0
for var in "${REQUIRED_VARS[@]}"; do
  if [ -z "${!var}" ]; then
    echo "ERROR: $var is not set"
    missing=$((missing + 1))
  else
    echo "OK: $var is set"
  fi
done

if [ $missing -gt 0 ]; then
  echo ""
  echo "$missing required variable(s) missing"
  exit 1
fi

echo ""
echo "All required variables are set"
