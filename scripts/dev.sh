#!/bin/bash
# scripts/dev.sh — Start all HogCaster dev services with a single command
set -euo pipefail

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

info()  { echo -e "${BLUE}[info]${NC}  $1"; }
ok()    { echo -e "${GREEN}[ok]${NC}    $1"; }
warn()  { echo -e "${YELLOW}[warn]${NC}  $1"; }
fail()  { echo -e "${RED}[fail]${NC}  $1"; exit 1; }

INNGEST_PID=""
APP_PID=""

cleanup() {
  echo ""
  info "Shutting down..."
  [[ -n "$APP_PID" ]]     && kill "$APP_PID" 2>/dev/null && info "Stopped app server"
  [[ -n "$INNGEST_PID" ]] && kill "$INNGEST_PID" 2>/dev/null && info "Stopped Inngest dev server"
  info "Supabase left running (use 'supabase stop' to shut down)"
}
trap cleanup SIGINT SIGTERM EXIT

# ──────────────────────────────────────────────
# 1. Preflight checks
# ──────────────────────────────────────────────
info "Running preflight checks..."

command -v node >/dev/null 2>&1 \
  || fail "node not found. Install Node.js 22+."

command -v pnpm >/dev/null 2>&1 \
  || fail "pnpm not found. Install via: corepack enable pnpm"

command -v docker >/dev/null 2>&1 \
  || fail "docker not found. Install Docker Desktop: https://docs.docker.com/get-docker/"

docker info >/dev/null 2>&1 \
  || fail "Docker daemon is not running. Start Docker Desktop first."

command -v supabase >/dev/null 2>&1 \
  || fail "supabase CLI not found. Install via: brew install supabase/tap/supabase"

if [[ ! -f .env.local && ! -f .env ]]; then
  warn "No .env.local or .env file found. Varlock can still resolve 1Password references if your environment is already configured."
fi

if [[ -z "${OP_TOKEN:-}" ]] && ! command -v op >/dev/null 2>&1; then
  warn "1Password CLI not found and OP_TOKEN is unset. Varlock local secret resolution may fail unless all secrets are provided directly."
fi

info "Validating env with Varlock..."
pnpm exec varlock run -- node -e "process.exit(0)" >/dev/null

ok "Preflight checks passed"

# ──────────────────────────────────────────────
# 2. Start Supabase (idempotent)
# ──────────────────────────────────────────────
info "Checking Supabase..."

if supabase status >/dev/null 2>&1; then
  ok "Supabase already running"
else
  info "Starting Supabase (this may take a moment)..."
  supabase start
  ok "Supabase started"
fi

# ──────────────────────────────────────────────
# 3. Start Inngest dev server (background)
# ──────────────────────────────────────────────
info "Checking Inngest dev server..."

if lsof -i :8288 -sTCP:LISTEN >/dev/null 2>&1; then
  ok "Inngest dev server already running on :8288"
else
  info "Starting Inngest dev server..."
  NPM_CONFIG_CACHE=$(mktemp -d) npx --yes inngest-cli@latest dev -u http://localhost:3000/api/inngest &
  INNGEST_PID=$!
  sleep 2
  ok "Inngest dev server starting (PID $INNGEST_PID)"
fi

# ──────────────────────────────────────────────
# 4. Start app server (background)
# ──────────────────────────────────────────────
info "Starting app server..."

pnpm run dev &
APP_PID=$!

# Poll health endpoint
attempts=0
max_attempts=30
until curl -sf http://localhost:3000/api/health >/dev/null 2>&1; do
  attempts=$((attempts + 1))
  if [[ $attempts -ge $max_attempts ]]; then
    fail "App server failed to start within ${max_attempts}s"
  fi
  sleep 1
done

ok "App server ready"

# ──────────────────────────────────────────────
# 5. Summary
# ──────────────────────────────────────────────
echo ""
echo -e "${GREEN}═══════════════════════════════════════════${NC}"
echo -e "${GREEN}  HogCaster dev environment ready${NC}"
echo -e "${GREEN}═══════════════════════════════════════════${NC}"
echo -e "  App:      ${BLUE}http://localhost:3000${NC}"
echo -e "  Inngest:  ${BLUE}http://localhost:8288${NC}"
echo -e "  Supabase: ${BLUE}http://localhost:54321${NC}"
echo -e "${GREEN}═══════════════════════════════════════════${NC}"
echo ""
info "Press Ctrl+C to stop"
echo ""

wait $APP_PID
