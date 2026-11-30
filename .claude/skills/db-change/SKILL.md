---
name: db-change
description: DB 구조(테이블, 컬럼, 인덱스, 트리거, RLS 정책)를 바꾸는 절차. 마이그레이션 SQL 추가, Drizzle 스키마 동기화, 로컬·CI 테스트, Supabase 적용(커넥터)까지. supabase/ 나 src/lib/db/schema.ts 를 고칠 때 쓴다.
---

# DB 변경

상세 배경: `docs/작업기록/M0-2_DB_RLS.md`. 설계 원본: `docs/02_기술명세서.md` §4.2(DDL) · §4.3(RLS) · §4.4(정합성).

## 1. 마이그레이션 파일 추가
- 이미 적용된 파일(`supabase/migrations/*.sql`)은 **고치지 않는다.** 새 파일을 추가한다.
- 이름: `YYYYMMDDNNNNNN_설명.sql` — 기존 마지막 번호 다음(예: `20261127000003_rls.sql` 다음이면 날짜를 오늘로, 끝 6자리는 `000001`부터).
- 다시 실행해도 안전하게(`if not exists`, `drop policy if exists` 등) 쓸 수 있으면 그렇게 한다.
- 새 테이블이면 같은 파일에서 RLS를 켜고(`alter table … enable row level security`) 정책을 만든다. 정책은 `authenticated`에게만, 소유권은 `private` 스키마의 `security definer` 함수(`owns_room` 등)로 판정한다.
- 자동 파이프라인 전용 테이블은 사용자에게 읽기만 준다.

## 2. Drizzle 스키마 맞추기
- `src/lib/db/schema.ts`에 컬럼·PK·FK만 옮긴다(제약·트리거·RLS는 SQL에만).
- `tests/db/schema-sync.test.ts`가 DB와 컬럼 이름·not null을 비교한다.

## 3. 테스트
- RLS·정합성 테스트를 `supabase/tests/*.test.sql`에 추가한다(기존 파일의 `NOTICE 'ok …'` 형식).
- 클라우드 세션에는 Postgres 16이 깔려 있지만 꺼져 있고 pgvector가 없다. 먼저(한 번):
```bash
service postgresql start && su postgres -c "psql -c \"alter user postgres password 'postgres'\"" && apt-get install -y postgresql-16-pgvector
```
- 로컬 Postgres가 있으면:
```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres scripts/db-test-local.sh
```
```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/loom_test pnpm exec vitest run tests/db
```
- 없으면 PR의 `DB` CI 검사(`.github/workflows/db.yml`, DB 파일을 고친 PR에서만 돈다)로 확인한다. 실제 Supabase 주소에는 스크립트가 실행을 거부한다.

## 4. Supabase에 적용 (Claude가 직접, 머지 전에)
Supabase 커넥터가 연결돼 있다(프로젝트 id는 `list_projects`로 확인). 미리보기와 운영이 **같은 DB**를 쓰므로 적용하는 순간 운영에도 반영된다.
1. 무엇을 실행할지 사용자에게 알린다(함수·테이블·정책 이름, 데이터가 바뀌는지). **데이터를 지우거나 고치는 SQL은 실행 전에 따로 묻는다.**
2. `apply_migration`(name = 파일 이름의 설명 부분)으로 새 마이그레이션 파일 내용을 그대로 적용한다.
3. 추가한 `.test.sql`을 `execute_sql`로 한 번에 실행한다(`begin … rollback`이라 데이터는 남지 않음. NOTICE는 안 보이므로 끝에 `select 'ALL_PASSED'`를 넣어 확인). 실행 뒤 테스트 데이터가 남지 않았는지 조회로 확인한다.
4. `get_advisors`(security)로 새 경고가 없는지 본다.
5. PR 본문에 "DB 적용 완료(Claude, 날짜)"를 적는다.
- 커넥터가 끊겨 있으면 예전처럼 사용자에게 안내한다: Supabase → 프로젝트 → **SQL Editor** → **New query** → 파일 내용 붙여 넣고 **Run**(`Success. No rows returned`) → 테스트 파일도 Run.
- 기존 코드가 깨지지 않는 순서(컬럼 추가 → 코드 배포 → 옛 컬럼 삭제)로 나눈다.

## 5. 문서
- `docs/02` §4.2·§4.3을 실제 SQL과 맞게 고친다.
