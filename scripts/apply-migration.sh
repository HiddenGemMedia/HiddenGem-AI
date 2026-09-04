#!/usr/bin/env bash
# Apply one SQL migration file to the hiddengem Supabase project through the
# Management API, using SUPABASE_ACCESS_TOKEN from .env.
#
# Migrations in supabase/migrations are NOT run by the Netlify build; they are
# applied by hand. This script is that hand: it reads the file, posts it as one
# query, and prints the API response. The token is never printed.
#
# Usage:  bash scripts/apply-migration.sh supabase/migrations/00095_pms_reporting_sheet_parity.sql
set -euo pipefail

FILE="${1:-}"
if [[ -z "$FILE" || ! -f "$FILE" ]]; then
  echo "usage: bash scripts/apply-migration.sh <path/to/migration.sql>" >&2
  exit 2
fi

cd "$(dirname "$0")/.."
REF="$(grep -m1 '^NEXT_PUBLIC_SUPABASE_URL=' .env | sed -E 's#.*https://([a-z0-9]+)\.supabase\.co.*#\1#')"
TOKEN="$(grep -m1 '^SUPABASE_ACCESS_TOKEN=' .env | cut -d= -f2- | tr -d '"'"'"' ')"
if [[ -z "$REF" || -z "$TOKEN" ]]; then
  echo "NEXT_PUBLIC_SUPABASE_URL or SUPABASE_ACCESS_TOKEN missing from .env" >&2
  exit 2
fi

echo "applying $FILE to project $REF"
python3 -c 'import json,sys; print(json.dumps({"query": open(sys.argv[1]).read()}))' "$FILE" \
  | curl -sS --max-time 300 -X POST "https://api.supabase.com/v1/projects/$REF/database/query" \
      -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" --data-binary @- \
  | head -c 2000
echo
echo "done: $FILE"
