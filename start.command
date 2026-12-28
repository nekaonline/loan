#!/usr/bin/env bash
ROOT="$(cd -- "$(dirname -- "$0")" && pwd)"
cd "$ROOT"
node "$ROOT/scripts/start.mjs" "$@"
STATUS=$?
if [ "$STATUS" -ne 0 ]; then
  printf '\nراه‌اندازی ناموفق بود. برای بستن این پنجره Enter را بزنید. '
  read -r _
fi
exit "$STATUS"
