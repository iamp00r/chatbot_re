---
paths:
  - "supabase/**"
  - "src/lib/db/**"
  - "tests/db/**"
  - "scripts/db-test-local.sh"
---

# DB 규칙 (M0-2에서 정함, 상세: docs/작업기록/M0-2_DB_RLS.md)

DB 구조를 바꿀 때는 `db-change` 스킬의 절차를 따른다. 핵심만:

- SQL 마이그레이션 파일이 기준이다. 이미 적용된 파일은 고치지 않고 새 파일을 추가한다.
- `src/lib/db/schema.ts`(Drizzle)는 컬럼·PK·FK만 옮긴다. 제약·트리거·RLS는 SQL에만 둔다. `tests/db/schema-sync.test.ts`가 어긋남을 잡는다.
- 자동 파이프라인 전용 테이블(`memory_ops`, `memory_jobs`, `generation_logs`, `room_summaries`)은 사용자 읽기 전용(RLS). 쓰기는 서버 Drizzle로 한다.
- `DATABASE_URL`은 Transaction pooler(6543)라 `prepare: false`.
- `DB` CI 검사는 DB 파일을 고친 PR에서만 돈다.
