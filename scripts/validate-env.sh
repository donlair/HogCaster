#!/usr/bin/env bash
set -euo pipefail

pnpm exec varlock run -- node -e "process.exit(0)"
echo ""
echo "Varlock environment validation passed"
