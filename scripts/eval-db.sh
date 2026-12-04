#!/usr/bin/env bash
# 평가 하네스(eval/, M2-12)용 로컬 Postgres DB를 새로 만든다: 마이그레이션까지(테스트 SQL은 돌리지 않음).
#   DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres scripts/eval-db.sh
# 그다음: EVAL_DATABASE_URL=postgres://postgres:postgres@localhost:5432/loom_eval pnpm eval -- --label v1
# 실제 Supabase DB에는 쓰지 않는다.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL 이 필요합니다 (로컬 Postgres 관리자 접속 주소)}"
case "$DATABASE_URL" in
  *supabase.co*|*supabase.com*) echo "실제 Supabase 주소에는 실행하지 않습니다." >&2; exit 1 ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB=loom_eval
EVAL_URL="${DATABASE_URL%/*}/$DB"
PSQL=(psql -v ON_ERROR_STOP=1 -q -X -v VERBOSITY=terse)
export PGOPTIONS="-c client_min_messages=warning"

"${PSQL[@]}" "$DATABASE_URL" -c "drop database if exists $DB with (force)" -c "create database $DB"
"${PSQL[@]}" "$EVAL_URL" -f "$ROOT/supabase/tests/local_supabase_stub.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  "${PSQL[@]}" "$EVAL_URL" -f "$f" >/dev/null
done
"${PSQL[@]}" "$EVAL_URL" -f "$ROOT/supabase/tests/local_supabase_grants.sql"
echo "평가 DB 준비: $EVAL_URL"
