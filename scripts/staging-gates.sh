#!/usr/bin/env bash
set -euo pipefail

# Staging Pass Gates Runner
# Runs gates 1-3 sequentially. Exits non-zero on any failure.
# See docs/staging-pass-gates.md for pass criteria.

RED='\033[0;31m'
GREEN='\033[0;32m'
BOLD='\033[1m'
RESET='\033[0m'

PASS=0
FAIL=0

run_gate() {
  local gate_num="$1"
  local gate_name="$2"
  shift 2
  echo ""
  echo -e "${BOLD}=== Gate ${gate_num}: ${gate_name} ===${RESET}"
  if "$@"; then
    echo -e "${GREEN}PASS${RESET} — Gate ${gate_num}: ${gate_name}"
    PASS=$((PASS + 1))
  else
    echo -e "${RED}FAIL${RESET} — Gate ${gate_num}: ${gate_name}"
    FAIL=$((FAIL + 1))
    echo ""
    echo -e "${RED}Gate ${gate_num} failed. Stopping.${RESET}"
    print_summary
    exit 1
  fi
}

print_summary() {
  echo ""
  echo -e "${BOLD}=== Summary ===${RESET}"
  echo "Passed: ${PASS}"
  echo "Failed: ${FAIL}"
  if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}All automated gates passed.${RESET}"
    echo "Proceed to Gate 4 (manual verification) before Go/No-Go decision."
  else
    echo -e "${RED}Gate failure detected. Do not proceed.${RESET}"
    echo "See docs/staging-pass-gates.md for failure protocol."
  fi
}

# Gate 1: Unit & Integration Tests
run_gate 1 "Unit & Integration Tests" bun run test

# Gate 2: E2E Tests (3 consecutive runs)
run_e2e_3x() {
  for i in 1 2 3; do
    echo "  E2E run ${i}/3..."
    bun run test:e2e:ci
  done
}
run_gate 2 "E2E Tests (3 consecutive runs)" run_e2e_3x

# Gate 3: DB Load Profile
run_gate 3 "DB Load Profile" env LOAD_DB_CONFIRM=yes bun run test:load:db

print_summary
