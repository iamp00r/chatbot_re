# M2-D 그래프 — 인물·관계를 한눈에, 눌러서 자세히, 끌어서 배치

| PR | 이슈 | 완료일 | 주요 파일 |
|---|---|---|---|
| (PR 연 뒤) | #80 | (검수 후) | `src/components/memory/memory-graph.tsx`, `src/lib/memory/graph-layout.ts`, `supabase/migrations/20261203000006_memory_graph_layout.sql` |

백로그 M2-9(F-ME-4). 명세 `docs/02` §6.7 "M2 묶음 D 구현".

![그래프 탭(모카를 눌러 패널을 연 상태)](images/M2-D_그래프.png)

## 개요

기억 표(C1)는 정확하지만 "누가 누구와 어떤 사이인지"를 한눈에 보기 어렵다. 기억 보기 페이지에 **그래프 탭**을 더했다.
- 점 = 인물·장소·물건(종류별 색), 선 = 관계(화살표 방향, "관계 이름 ±호감도").
- 점을 누르면 옆 패널: 설명·속성·별칭, 그 점의 관계, 그 점이 주제인 기억. 연필로 고치면 표와 똑같이 잠긴다.
- 처음 배치는 옵시디언처럼 힘으로 퍼뜨리고(d3-force), 끌어 옮긴 자리는 저장되어 다음에도 그대로. "자동 배치로 되돌리기"로 지운다.

시작 때 사용자와 정한 것: 그래프는 기억 보기의 탭(따로 페이지 아님), 기억은 점으로 그리지 않고 패널에, 배치는 퍼지는 모양, 원작 기억 화면에는 이번엔 넣지 않음.

## 구현 내용

### DB (`20261203000006_memory_graph_layout.sql`)
- `mem_nodes.layout` 제약: null 또는 `{x, y}`(숫자, ±100000, 다른 키 없음).
- `set_node_layout(방, {노드 id: {x, y} | null})`:
  - **security invoker** — `mem_nodes`는 처음부터 방 주인이 RLS로 쓸 수 있다(`mem_nodes_own_room`). 그래서 기록을 남겨야 하는 편집 함수들(security definer)과 달리 권한을 높일 필요가 없다.
  - **잠그지 않고 `memory_ops`에 남기지 않는다** — 위치는 기억의 내용이 아니다. 잠그면 그래프를 정리하는 것만으로 AI가 그 인물을 갱신하지 못하게 된다.
  - 한 번에 300개, 소수 한 자리로 반올림, null이면 지운다(자동 배치로).
- `room_memory_view`: 노드에 `layout`을 더했다(나머지는 C1과 같음).

### 자동 배치 (`graph-layout.ts`, 순수 함수)

```ts
const simulation = forceSimulation(sim)
  .randomSource(seeded())                       // 같은 입력 → 같은 그림
  .force("link", forceLink(links).id((d) => d.id).distance(170))
  .force("charge", forceManyBody().strength(-600).distanceMax(500))
  .force("collide", forceCollide(62))           // 이름표까지 겹치지 않게
  .force("x", forceX(cx).strength(0.08))        // 이어지지 않은 점이 멀리 가지 않게
  .force("y", forceY(cy).strength(0.08))
  .stop();
simulation.tick(300);
```

- 끌어 옮긴 점은 `fx/fy`로 고정하고 나머지만 그 둘레에 놓인다.
- 시작 위치: 나는 가운데, 나머지는 해바라기씨 모양(황금각) — 겹친 점이 있으면 d3가 난수로 떼어 놓아 그림이 매번 달라진다.
- 화면 밖에서(서버·테스트) 돌릴 수 있게 `stop()` 후 `tick(n)`으로 한 번에 계산한다(애니메이션 없음).

### 화면 (`memory-graph.tsx`)
- React Flow v13(`@xyflow/react`). 노드 타입 `person`(동그라미 + 이름표), 엣지 타입 `rel`.
- **선은 점 가운데끼리**: 기본 엣지는 노드의 손잡이(handle)에서 나가 힘 배치와 어울리지 않는다. 손잡이는 보이지 않게 가운데 두고(`.graph-handle`), `useInternalNode`로 두 점의 가운데를 구해 직선을 그린 뒤 원 테두리에서 멈추게 줄인다. 반대 방향 관계가 있으면 방향마다 자기 오른쪽으로 10px 벌린다.
- 데이터가 바뀌면(표에서 고침·자동 배치로 되돌림) 캔버스를 `key`로 새로 만든다 — 끌어 옮기는 중의 위치는 캔버스(`useNodesState`)가 들고, 놓으면(`onNodeDragStop`) 저장만 한다.
- 패널 자리는 늘 둔다(아무것도 안 눌렀을 땐 안내) — 처음엔 누를 때 패널이 생겨 그래프 폭이 줄고 화면 밖으로 밀렸다.

## 설계 결정

| 결정 | 선택 | 대안 | 이유 |
|---|---|---|---|
| 자리 | 기억 보기의 탭 | 전용 페이지 | 사용자 결정. 표에서 고친 것이 바로 그래프에, 같은 데이터·저장 함수 |
| 기억 표시 | 패널 목록 | 기억도 점 | 사용자 결정. 기억이 수십 개면 그래프가 실타래가 된다 |
| 배치 | d3-force(고정 씨앗) | 원형·계층(elkjs) | 사용자 결정(옵시디언처럼). 같은 입력이면 같은 그림이라 새로 고침해도 흔들리지 않는다 |
| 위치 저장 | invoker 함수, 잠금·기록 없음 | `save_memory_item`으로 | 위치는 내용이 아님. 잠그면 AI 갱신이 막힌다 |
| 저장 시점 | 놓을 때(dragStop) 한 번 | 끄는 중 계속 | 요청 수. 여러 점을 같이 끌면 한 번에 |
| 200개 성능 | 기본 렌더(전부 그림) | `onlyRenderVisibleElements` | 측정해 보니 충분(아래). 켜면 오히려 끌 때 계산이 늘 수 있다 |

## 문제와 해결
- **fitView 여백이 없음**: `fitViewOptions={{ padding: 0.2 }}`인데 점이 위아래 끝에 붙어 잘렸다. 뷰포트를 찍어 보니 여백 없이 꽉 맞춘 배율이었다. v13의 `Padding` 타입이 `"48px"`·`"10%"` 같은 단위 문자열을 받는다 — 문자열로 주니 맞았다.
- **패널이 열리면 그래프가 밀림**: 위 "패널 자리는 늘 둔다".
- **이어지지 않은 점이 멀리 날아감**: 관계 없는 "모카"가 구석으로 밀려 전체가 작아졌다. 밀어내는 힘의 거리를 900 → 500으로 줄이고 가운데로 당기는 힘을 0.04 → 0.08로.
- **DB 제약에 서브쿼리 불가**: 처음엔 `(select count(*) from jsonb_object_keys(layout)) = 2`로 키 수를 셌는데 check 제약은 서브쿼리를 못 쓴다 → `layout - 'x' - 'y' = '{}'`.
- **`{"x":1}`이 제약을 통과**: `jsonb_typeof(layout -> 'y')`가 null이라 `null = 'number'` → null → check는 null을 통과로 본다. `coalesce(..., '') = 'number'`로.
- **E2E에서 저장 위치가 소수 넷째 자리까지 달라 보임**: DB가 한 자리로 반올림 → 숫자로 비교(`toBeCloseTo`).

## 테스트·검증
- 단위 `tests/unit/memory-graph.test.ts`: 빈 그래프, 모든 노드 위치, 같은 입력 같은 결과, 고정 점 유지, 겹치지 않음·이어진 점이 더 가까움, 없는 노드·자기 관계 무시, 200개 배치 시간.
- DB `supabase/tests/memory_graph.test.sql`: 저장(반올림·잠그지 않음·기록 없음), `room_memory_view`의 layout, null 되돌리기, 없는 노드 무시, 잘못된 값·id 거절, 남의 방·비로그인 거절, 제약.
- E2E `tests/e2e/memory.spec.ts`: 점 3개·관계 라벨 "단골 손님 +30"·색 범례, 누르면 패널(설명·기억·관계), 끌어 옮기면 새로고침 뒤 같은 자리, 되돌리기 / 노드 200개 모두 그림 + 끌어 저장.
- 성능(노드 200·관계 200, 헤드리스 Chromium, 임시 측정 스크립트): 탭을 누르고 200개가 다 그려질 때까지 **728ms**(배치 계산 포함), 끄는 동안 60번 움직여 프레임 간격 **중앙값 16.7ms · p95 16.7ms · 최대 16.8ms**(60fps, 끊김 없음).

## 명세서와 달라진 점
- 명세 §2는 "d3-force 또는 elkjs" — d3-force로.
- `/api/memory/*` CRUD(명세 §3 그림) 대신 서버 액션 + DB 함수(C1과 같은 방식).
- 관계가 300개를 넘는 방은 일부 선이 빠질 수 있다(`room_memory_view` 한도, 표와 같음).

## 개념 정리
- **힘 기반 배치(force-directed layout)**: 점을 전하처럼 서로 밀어내고(쿨롱), 선을 용수철처럼 당겨(훅) 에너지가 낮은 모양을 찾는다. d3-force는 매 tick마다 속도를 줄여(alpha 감쇠) 멈춘다.
- **고정 씨앗 난수(LCG)**: `s = s * 1664525 + 1013904223 (mod 2^32)`. 같은 씨앗이면 같은 수열 → 같은 그림.
- **React Flow의 손잡이(handle)**: 원래는 노드를 선으로 잇는 편집기용 접점. 보기 전용 그래프는 손잡이를 숨기고 엣지가 노드 위치로 직접 선을 계산하는 "floating edge" 방식이 어울린다.
- **security invoker vs definer**: invoker는 부른 사람 권한(RLS 적용), definer는 함수 주인 권한. 기록 테이블처럼 사용자가 못 쓰는 곳에 써야 할 때만 definer.

## 검수 중 질문과 답

(검수 후 추가)

## 참고
- `docs/02` §6.7 "M2 묶음 D 구현", `docs/03` M2-9, `docs/01` F-ME-4
- `node_modules/@xyflow/react/dist/index.d.ts`(v13 API), `node_modules/d3-force`
