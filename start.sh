#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ArchSpace] Node.js is not installed."
  echo "Please download and install Node.js 20+ LTS from https://nodejs.org"
  exit 1
fi

exec node start.mjs "$@"
