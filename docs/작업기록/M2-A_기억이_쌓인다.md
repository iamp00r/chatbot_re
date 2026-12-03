# M2 묶음 A — 기억이 쌓인다 (M2-1·M2-2·M2-3·M2-8)

| PR | 이슈 | 완료일 | 주요 파일 |
|---|---|---|---|
| #73 | #72 | 2026-12-03 | `supabase/migrations/20261202000004_memory_pipeline.sql`, `src/lib/memory/*`, `src/app/api/rooms/[id]/generate/route.ts`, `src/components/chat/memory-view.tsx` |

## 개요

대화가 쌓이면 **인물·관계(호감도)·기억**이 자동으로 뽑혀 방에 쌓이고, 되감기·다시 생성을 하면 지운 대화에서 생긴 자동 기억이 **무효화**되며 그것이 대체했던 옛 기억은 **되살아난다**. 채팅 화면 ⋮ → **기억 보기**에서 읽기 전용 목록으로 확인한다.

| 항목 | 한 일 |
|---|---|
| M2-1 | 방을 만들 때 등장 캐릭터·나를 인물 노드로, 작품의 원작 기억(`canon_*`)이 있으면 복사 |
| M2-2 | 답 저장 뒤 `after()`에서 작업 등록·실행. 같은 구간 중복 방지, 3회 재시도 |
| M2-3 | LLM 1회(스키마 불일치면 1회 더) → 코드 검증 → 트랜잭션 적용, 모든 변경을 `memory_ops`에 |
| M2-8 | 되감기·다시 생성 시 그 뒤 근거의 자동 기억 무효화, 대체됐던 항목 되살리기 |
| + | 채팅 ⋮ "기억 보기(간단)" — 묶음 C에서 편집 가능한 표(M2-6)로 바뀐다 |

이번 묶음에서는 기억을 **쌓기만** 한다. 답할 때 기억을 프롬프트에 넣는 것(검색·주입)은 묶음 B.

## 동작 흐름

```
[사용자 보내기] → POST /api/rooms/:id/generate
   └─ 스트리밍 답 → onSettled에서 답 저장(replySaved = true) → generation_logs
   └─ after():  await s.logged → extractMemoriesAfterTurn(roomId)
                   │  (E2E 가짜 모델 / DATABASE_URL 없음 → 그냥 끝)
                   ▼
              runMemoryJobs (최대 3회 반복)
                ① enqueueExtractIfDue
                   - private.ensure_room_nodes(방)   ← 예전 방이면 기본 노드부터
                   - extracted_upto_seq 뒤 확정 메시지(마지막 사용자 메시지까지) ≥ 6 ?
                   - insert memory_jobs(from, to≤12개) on conflict do nothing
                ② claimExtractJob  (for update skip locked, 잠금 3분, attempts+1)
                ③ runExtractJob
                   - 대상 메시지·방 상태 읽기 → 짧은 참조(N1/E1/M1) 붙여 프롬프트
                   - generateStructured(purpose: extract)  ← 스키마 실패면 1회 더
                   - 트랜잭션: rooms 행 잠금 → 작업이 아직 running? → 상태 다시 읽기
                               → planExtraction(순수 함수) → applyPlan → memory_ops
                               → extracted_upto_seq = to, 작업 done
                ④ 실패하면 queued로(3회째면 failed), 바로 다음 반복에서 재시도

[되감기] rewind_room(방, S)  ─┐
[다시 생성] begin_regenerate ─┴→ private.invalidate_memory_after(방, S, 이유)
        2. 근거가 모두 S 뒤인 자동·안 잠긴 기억/관계/노드 → invalidated
        3. 근거 일부만 S 뒤 → source_seqs에서 S 뒤만 뺌
        6. 대체했던 항목이 무효화됐으면 옛 항목 → active (관계는 valid_to_seq = null)
        5·7. extracted_upto_seq ≤ S, 진행 중 extract 작업 → canceled
```

## 구현 내용

### DB (`20261202000004_memory_pipeline.sql`)

- **`private.ensure_room_nodes(방)`** — security definer. 방에 노드가 하나도 없을 때만 만든다(다시 불러도 0 반환). 등장 캐릭터(`kind 'character'`, `character_id`), 나(`kind 'user'`, 이름 = 방의 페르소나 이름 → 닉네임 → "나"), 그리고 원작 노드·관계·기억. 원작의 "나" 자리 노드(`is_user`)는 나 노드로, 캐릭터를 가리키는 원작 노드는 그 캐릭터 노드로 합친다. 기본 노드는 `origin 'canon'`이라 자동 무효화 대상이 아니다.
- **`start_room`** — 끝에 `perform private.ensure_room_nodes(v_room)` 한 줄.
- **`memory_jobs`** — 상태에 `canceled` 추가, `memory_jobs_one_active(room_id, kind) where status in ('queued','running')` 부분 유니크 인덱스.
- **`private.invalidate_memory_after(방, S, 이유)`** — 명세 §6.5. `with t as (update … returning id) insert into memory_ops select … from t` 모양으로 바꾼 행마다 기록을 남긴다.
- **`rewind_room`·`begin_regenerate`** — 위 함수를 같은 트랜잭션에서 부른다. 다시 생성은 그 답이 이미 추출에 반영됐을 때(`seq ≤ extracted_upto_seq`)만 `S = seq − 1`.
- **`public.room_memory_view(방)`** — security invoker, 한 번의 호출로 노드·관계·기억(최근 200개, 활성 먼저)·추출 위치·최근 작업을 JSON으로.

security definer 함수 두 개는 **사용자 JWT로 불리면 내 방인지 확인**한다:

```sql
select owner_id into v_owner from public.rooms where id = p_room_id for update;
if not found or (v_uid is not null and v_owner <> v_uid) then
  raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
end if;
```

`auth.uid()`가 없으면(서버의 Drizzle 연결) 통과한다 — 서버는 생성 API에서 방 주인을 이미 확인했다. `private` 스키마는 PostgREST에 노출되지 않지만, `authenticated`에 실행 권한이 있어야 invoker 함수(`start_room` 등) 안에서 부를 수 있으므로 이 확인이 필요하다(테스트: "남의 방의 기억은 보거나 무효화할 수 없다").

### 추출 (`src/lib/memory/`)

| 파일 | 역할 | DB |
|---|---|---|
| `extract-schema.ts` | LLM 출력 Zod 스키마(종류별 배열) | 없음 |
| `prompts/extract.ts` | 지시문 + 본문(사용자·기존 노드·관계·관련 기억·대상 메시지) | 없음 |
| `trigram.ts` | pg_trgm `similarity()`를 JS로 | 없음 |
| `plan.ts` | 추출 결과 → 적용 계획(검증·잠금·호감도 한도) | 없음(순수 함수) |
| `store.ts` | 방 상태 읽기, 프롬프트용 선택·참조, `applyPlan` | Drizzle |
| `pipeline.ts` | 큐(등록·잡기·실패)와 실행기 | Drizzle |
| `run.ts` | 생성 API에서 부르는 입구(E2E·DB 없음이면 건너뜀) | `getDb()` |
| `view.ts` | 기억 보기 화면 타입·라벨 | 없음 |

**짧은 참조.** 모델에게 uuid를 보여 주지 않는다. `selectPromptContext`가 노드에 `N1…`, 관계에 `E1…`, 기억에 `M1…`을 붙이고 `refs` 맵(`{N1: uuid}`)을 함께 돌려준다. 모델이 `N99`처럼 없는 참조를 내면 `plan.ts`가 버린다(명세의 "없는 id는 버림"). 같은 트랜잭션에서 만든 관계는 `created_at`이 같아 순서가 흔들릴 수 있어, 관계는 `created_at, 출발 이름, 도착 이름, id` 순으로 고정했다(테스트가 `E1`을 가리켜야 해서 찾은 문제).

**계획(`planExtraction`)이 하는 일**

```ts
// 관계: 같은 방향의 옛 관계가 있으면 새 행 + 옛 행 대체. 호감도는 ±20까지
const relationChanged = !!replaced && nameKey(replaced.relation) !== nameKey(relation);
if (old && affinity !== null && old.affinity !== null && !relationChanged) {
  affinity = clamp(affinity, old.affinity - AFFINITY_STEP_LIMIT, old.affinity + AFFINITY_STEP_LIMIT);
}
// "나 → 캐릭터"는 숫자 없이
let affinity = kindOf(src) === "user" || raw.affinity == null ? null : clamp(...);
```

- 근거 seq는 이번 대상 메시지에 있는 것만 남기고, 비면 대상의 마지막 seq를 쓴다(되감기 무효화가 보수적으로 걸리게).
- 잠긴 항목을 고치거나(`update_node`·관계 갱신) 대체·무효화하려 하면 `propose` 액션 → `memory_ops.status='proposed'`만 남긴다(묶음 C에서 "AI 제안" 배지).
- 같은 내용(공백·대소문자 무시, 또는 trigram 0.9 이상)의 기억은 만들지 않는다.
- 아는 사람이 인물이 아니면(장소 등) 뺀다. 비우면 장면의 캐릭터 + 사용자.
- 25개 상한. 상한으로 잘린 새 노드를 가리키는 관계·기억도 함께 뺀다.

**적용(`applyPlan`)** 은 액션마다 SQL 한두 개 + `memory_ops` 한 행(`before`/`after` JSON). 새 노드의 `tempId`는 그때 받은 id로 바꿔 뒤 액션이 쓴다.

**두 번 읽기.** LLM 호출(수 초)은 트랜잭션 밖에서 하고, 적용할 때 방 행을 `for update`로 잠근 뒤 **방 상태를 다시 읽어** 계획을 세운다. 그 사이 되감기가 들어왔으면 작업이 `canceled`라 버리고, 잠금 여부·활성 여부도 최신으로 판단한다. 참조 맵은 프롬프트 때 것 그대로라, 그사이 사라진 id는 자연히 "없는 참조"가 된다.

### 생성 API

```ts
let replySaved = false;
// onSettled: saveReply(...) 뒤 replySaved = true
after(async () => {
  await s.logged;
  if (replySaved) await extractMemoriesAfterTurn(room.id);
});
```

답을 저장하지 못했으면(오류·빈 답) 추출을 건너뛴다. `after()` 안이라 사용자는 기다리지 않는다.

### 기억 보기(간단)

채팅 화면 ⋮ 메뉴(`RoomMenu`, `chatModel`을 넘기는 채팅 화면만)에 "기억 보기". 대화 상자에 탭 3개: **기억**(종류·중요도·출처·잠금·근거 seq, 주제·아는 사람·시점, 대체·무효 기억은 접어서), **인물·대상**(종류·별칭·요약·속성), **관계**(호감도 색 배지). 머리에 "1~12번 메시지까지 정리함 · 메시지 N개 더 쌓이면 다음 정리". 서버 액션 `getRoomMemory`가 `room_memory_view`를 부른다.

## 설계 결정

| 결정 | 선택 | 대안 | 이유 |
|---|---|---|---|
| 출력 모양 | 종류별 배열 5개 | 명세의 `ops` discriminated union | 구조화 출력에서 anyOf 지원이 공급사마다 다르고, 평평하면 모델이 칸을 덜 헷갈린다 |
| 길이·범위 검증 | 코드에서 자르기·맞추기 | 스키마 `.max()` | 한 항목이 조금 길다고 결과 전체를 버리고 다시 부르지 않게 |
| id 표기 | 짧은 참조 N1/E1/M1 | uuid 그대로 | 짧아 토큰이 적고, 모델이 36자 uuid를 틀리게 옮기는 일이 없다 |
| 관계 갱신 | 새 행 + 옛 행 대체 | 그 행을 고침 | 되감기로 옛 값을 정확히 되살릴 수 있다(§6.5 6단계 그대로) |
| 호감도 한도 | 이름이 같으면 대체라도 ±20 | `replacesEdgeId`면 무조건 예외 | 모델이 갱신마다 대체를 달아 한도를 피하는 걸 막는다 |
| 적용 위치 | 서버 Drizzle 트랜잭션 + 순수 계획 함수 | DB 함수 하나(plpgsql)로 | 계획 로직을 DB 없이 단위 테스트, 트랜잭션은 DB가 보장 |
| 비슷한 이름 | JS trigram(pg_trgm과 같은 계산) | DB `similarity()` | 계획을 순수 함수로 두기 위해. 테스트로 pg_trgm 값과 맞춤 |
| 중복 실행 방지 | 방·종류당 진행 중 작업 하나(부분 유니크) + skip locked | `(room, kind, to_seq)` 유니크만 | to가 다른 겹치는 구간 두 개가 동시에 돌 수 있었다 |
| 무효화 함수 | private security definer | 각 함수에 복사 | `memory_ops`·`memory_jobs`는 사용자 읽기 전용이라 invoker 함수에서 쓸 수 없다 |
| 추출 추론 | `low` | 끔 / medium | 규칙 따르기 작업. 채팅처럼 끄면 관계 방향·아는 사람 판단이 흔들릴 수 있어 낮게. 묶음 E 튜닝에서 비교 |

## 문제와 해결

1. **로컬 `auth.uid()`가 빈 설정에서 깨짐.** 테스트가 트랜잭션 안에서 `set_config('request.jwt.claims', …, true)`를 쓰면, 그 연결은 트랜잭션이 끝난 뒤 설정이 `''`(null이 아님)로 남는다. 로컬 흉내 `auth.uid()`가 `''::jsonb`로 실패 → 서버 연결에서 `ensure_room_nodes`가 오류. 실제 Supabase의 `auth.uid()`는 `nullif(…, '')`로 감싸므로 로컬 스텁(`supabase/tests/local_supabase_stub.sql`)을 같게 고쳤다. 앱 코드 문제는 아니었다.
2. **pg_trgm 값을 잘못 기억함.** 테스트에 `similarity('word','two words') = 0.571`로 적었다가 실패. 로컬 DB로 확인하니 pg_trgm도 0.3636 — JS 구현이 맞았다. 한글은 `리아`/`리아쨩`이 0.4라 trigram 0.8로는 거의 잇지 못한다 → 실제로는 이름·별칭 정확 일치가 주로 일한다(별칭이 중요).
3. **관계 순서가 실행마다 달라짐.** 같은 트랜잭션에서 넣은 관계는 `created_at`이 같다 → 이름으로 2차 정렬.

4. **(검수) 다시 생성할 때마다 기억이 무효화됨.** 검수 방에서 기억 6개 중 2개가 `invalidated`. 원인은 추출 범위가 **막 저장된 마지막 캐릭터 답까지**였던 것. 이 사용자는 거의 매 턴 다시 생성(턴마다 후보 4~10개)을 하는데, 답 7이 저장되자마자 1~7을 뽑았고(작업 1), 몇 초 뒤 7을 다시 생성하자 `begin_regenerate`가 "7은 이미 추출됨" → `invalidate_memory_after(6)` → 답 7 근거의 기억("새벽의 행운" 칵테일)이 무효화됐다. 13번도 똑같이. 무효화 자체는 설계대로(그 답이 사라졌으니)지만, 결국 **고른 답의 내용은 다시 뽑히지 않아** 기억이 빠졌다.
   - 해결: 추출은 **확정된 메시지까지만** — 마지막 사용자 메시지 seq 이하(`pendingSeqs`). 사용자가 다음 말을 보내면 그 앞의 답은 고른 것으로 확정된다. 그래서 마지막 답은 다시 생성해도 무효화할 것이 없고, 다음 턴에 고른 답이 뽑힌다. 기억 보기의 "다음 정리까지 남은 메시지"도 같은 기준(`room_memory_view.confirmedSeq`, 마이그레이션 `20261203000001_memory_confirmed_seq.sql`).
   - 대가: 기억이 한 턴(답 1개) 늦게 쌓인다. 묶음 B에서 기억을 프롬프트에 넣을 때는 최근 대화가 어차피 대화 기록으로 들어가므로 손해가 없다.

## 테스트

- **DB(SQL)** `supabase/tests/memory_pipeline.test.sql` — 원작 복사(나 → 캐릭터 호감도 null, 장소 노드는 아는 사람에서 빠짐), 13번 근거 기억이 12로 되감기 후 invalidated·잠긴 항목 유지·대체됐던 기억/관계 되살림·작업 취소·`memory_ops` 4+2건, 다시 생성 시 그 답 근거만 무효화, 기억 보기, 진행 중 작업 하나, 남의 방 거부. 로컬·CI·실제 Supabase(롤백) 모두 통과.
- **DB(통합)** `tests/db/memory-pipeline.test.ts` — 실제 Postgres + 가짜 모델로 서버 코드 그대로: 5개면 안 돎, 6개면 추출(노드 이름 겹침 → 기존 노드, 없는 참조 버림, 근거 seq 거름, 기본 아는 사람), 호감도 ±20과 관계 변화 예외, 잠금 → 제안, 스키마 2회 실패 → failed·네트워크 오류 → 2번째 시도에 done, 동시에 두 번 불러도 LLM 1회, 되감기 → 관계 되살림.
- **단위** `tests/unit/memory-plan.test.ts` — 계획 규칙, trigram, 스키마, 프롬프트·참조 선택.
- **E2E** `tests/e2e/memory.spec.ts` — ⋮ → 기억 보기, 기본 인물 2명·빈 안내(E2E에는 DB가 없어 추출은 돌지 않음, 가짜 Supabase에 `room_memory_view` 흉내 추가).

## 명세와 달라진 점

- 출력 스키마 모양(위 설계 결정), 짧은 참조.
- `memory_jobs.status`에 `canceled`, `memory_jobs_one_active` 인덱스.
- §6.5 4단계 "근거가 사라졌다는 알림"은 아직(잠긴·사용자 항목은 그대로 둔다). `update_node`(요약·속성 갱신)는 되감아도 되돌리지 않는다 — 다음 추출이 다시 고친다.
- 메시지 수정·삭제 뒤 재추출(§5.1 "중간 메시지 수정")은 아직. 지금은 고친 메시지가 다음 추출 범위에 있으면 고친 글로 뽑히고, 이미 뽑힌 구간이면 그대로다.

## 개념 정리

- **대체(supersede)**: 옛 행을 지우지 않고 `status='superseded'`, `superseded_by=새 id`로 남긴다. 되감기로 새 행이 무효화되면 옛 행이 다시 `active`.
- **무효화(invalidate)**: 삭제 대신 `status='invalidated'`. 기억 보기의 "대체·무효 기억"에서 줄 그어 보인다.
- **잠금(lock)**: 사용자가 고친 항목. 자동 추출은 바꾸지 못하고 `memory_ops`에 제안(`proposed`)만 남긴다. 편집 화면은 묶음 C.
- **`for update skip locked`**: 큐에서 "다른 트랜잭션이 잡고 있는 행은 건너뛰고 다음 것"을 고른다. 두 실행기가 같은 작업을 동시에 잡지 않는다.
- **security definer vs invoker**: definer는 함수 주인 권한(RLS 우회)으로, invoker는 부른 사람 권한(RLS 적용)으로 돈다. definer 함수는 안에서 직접 소유권을 확인해야 한다.

## 검수 중 질문과 답

**Q. 대체·무효 기억이 되는 기준은? 대화만 했는데 무효가 돼 있었다.**
A. 두 가지가 다르다.
- **대체(superseded)**: 추출이 "같은 대상의 정보가 바뀌었다"고 판단할 때. 관계는 같은 방향(A → B)의 관계가 새로 뽑히면 항상 새 행을 만들고 옛 행을 대체로 보관한다(검수 방: "바텐더와 손님" +20 → "술집의 주도권을 쥔 손님과 바텐더" +35). 기억은 모델이 "이 기억을 고친다"(`supersedes`)고 표시했을 때만. 옛 내용은 지우지 않으므로 되감으면 되살아난다.
- **무효(invalidated)**: 그 기억의 **근거 메시지가 사라졌을 때**. 되감기로 지운 메시지, 또는 이미 추출된 답을 다시 생성해 그 답이 바뀐 경우. 근거 seq가 모두 사라진 자동·안 잠긴 항목만. 모델이 "이제 사실이 아니다"(`invalidations`)라고 한 경우도 무효.
- 검수 방의 무효 2개는 **다시 생성**이 원인이었다: 답이 저장되자마자 그 답까지 추출 → 몇 초 뒤 그 답을 다시 생성 → 근거가 사라져 무효. "문제와 해결" 4번처럼 추출을 확정된 메시지까지로 바꿔, 이제 다시 생성만으로는 무효가 생기지 않는다(되감기는 여전히 무효화 — 그건 의도).

**Q. 추출 모델은?**
A. 시작 전엔 Gemini 3.5 Flash로 정했지만, 검수에서 **비용 때문에 Flash-Lite 유지**(Vercel 값 그대로). 품질이 부족하면 묶음 E 튜닝에서 다시 비교한다.
