#!/bin/bash
# scripts/dev-stop.sh — Stop all HogCaster dev services
set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

info()  { echo -e "${BLUE}[info]${NC}  $1"; }
ok()    { echo -e "${GREEN}[ok]${NC}    $1"; }
warn()  { echo -e "${YELLOW}[warn]${NC}  $1"; }

stop_port() {
  local port=$1
  local name=$2
  local pid
  pid=$(lsof -ti ":$port" -sTCP:LISTEN 2>/dev/null || true)
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null
    ok "Stopped $name (PID $pid on :$port)"
  else
    warn "$name not running on :$port"
  fi
}

info "Stopping HogCaster dev services..."

stop_port 3000 "App server"
stop_port 8288 "Inngest dev server"

if supabase status >/dev/null 2>&1; then
  info "Stopping Supabase (this may take a moment)..."
  supabase stop
  ok "Supabase stopped"
else
  warn "Supabase not running"
fi

echo ""
ok "All services stopped"
