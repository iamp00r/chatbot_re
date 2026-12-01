-- M1-13 (#55) 모델 블라인드 비교 — 같은 시나리오를 후보 모델 여럿에 보내고, 이름을 가린 채(A/B/C…) 점수를 매긴다.
--
-- model_comparisons   비교 한 판. models[1]이 A, models[2]가 B …(만들 때 섞는다). revealed_at이 차면 결과 공개
-- comparison_turns    턴마다 보낸 사용자 대사(모든 후보에 같은 대사)
-- comparison_replies  턴 × 후보 하나의 답, 측정값(첫 토큰·전체 시간·토큰), 사용자 점수(1~5)
--
-- 권한: 모두 본인 것만(RLS). 답은 서버 액션이 사용자 JWT로 넣는다(호출 기록은 generation_logs에 따로 남는다).
-- 사용자가 고칠 수 있는 칸은 점수·메모와 공개 시각뿐이고, 공개한 뒤에는 점수를 고칠 수 없다(블라인드가 깨진 뒤의 점수 방지).

-- ───────────── 테이블 ─────────────
create table if not exists public.model_comparisons (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles on delete cascade,
  scenario_id text not null,
  models text[] not null,
  revealed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint model_comparisons_scenario_len check (char_length(scenario_id) between 1 and 50),
  constraint model_comparisons_models_len check (cardinality(models) between 2 and 6)
);

create index if not exists model_comparisons_owner on public.model_comparisons(owner_id, created_at desc);

create table if not exists public.comparison_turns (
  comparison_id uuid not null references public.model_comparisons on delete cascade,
  turn integer not null,
  user_content text not null,
  created_at timestamptz not null default now(),
  primary key (comparison_id, turn),
  constraint comparison_turns_turn check (turn between 1 and 50),
  constraint comparison_turns_content_len check (char_length(user_content) between 1 and 2000)
);

create table if not exists public.comparison_replies (
  comparison_id uuid not null,
  turn integer not null,
  label text not null,
  model text not null,
  content text not null default '',
  error text,
  generation_log_id uuid references public.generation_logs on delete set null,
  ttft_ms integer,
  total_ms integer,
  input_tokens integer,
  output_tokens integer,
  cached_tokens integer,
  score_character smallint,
  score_length smallint,
  score_immersion smallint,
  score_speed smallint,
  note text,
  created_at timestamptz not null default now(),
  primary key (comparison_id, turn, label),
  foreign key (comparison_id, turn) references public.comparison_turns on delete cascade,
  constraint comparison_replies_label check (label ~ '^[A-F]$'),
  constraint comparison_replies_content_len check (char_length(content) <= 10000),
  constraint comparison_replies_note_len check (char_length(note) <= 500),
  constraint comparison_replies_scores check (
    coalesce(score_character, 1) between 1 and 5
    and coalesce(score_length, 1) between 1 and 5
    and coalesce(score_immersion, 1) between 1 and 5
    and coalesce(score_speed, 1) between 1 and 5
  )
);

-- ───────────── 소유권 헬퍼 ─────────────
create or replace function private.owns_comparison(p_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.model_comparisons c
    where c.id = p_id and c.owner_id = (select auth.uid())
  );
$$;

-- 아직 공개하지 않은 내 비교인가(점수를 고칠 수 있는가)
create or replace function private.comparison_open(p_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.model_comparisons c
    where c.id = p_id and c.owner_id = (select auth.uid()) and c.revealed_at is null
  );
$$;

revoke all on function private.owns_comparison(uuid), private.comparison_open(uuid) from public;
grant execute on function private.owns_comparison(uuid), private.comparison_open(uuid) to authenticated;

-- ───────────── 권한 ─────────────
-- 고칠 수 있는 칸만 열어 둔다(후보 모델·답 내용은 만든 뒤 바꿀 수 없다).
grant select, insert, delete on public.model_comparisons to authenticated;
grant update (revealed_at) on public.model_comparisons to authenticated;
grant select, insert, delete on public.comparison_turns to authenticated;
grant select, insert on public.comparison_replies to authenticated;
grant update (score_character, score_length, score_immersion, score_speed, note)
  on public.comparison_replies to authenticated;
grant all on public.model_comparisons, public.comparison_turns, public.comparison_replies to service_role;

alter table public.model_comparisons enable row level security;
alter table public.comparison_turns enable row level security;
alter table public.comparison_replies enable row level security;

drop policy if exists model_comparisons_own on public.model_comparisons;
create policy model_comparisons_own on public.model_comparisons
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

drop policy if exists comparison_turns_own on public.comparison_turns;
create policy comparison_turns_own on public.comparison_turns
  for all to authenticated
  using (private.owns_comparison(comparison_id))
  with check (private.comparison_open(comparison_id));

drop policy if exists comparison_replies_read on public.comparison_replies;
create policy comparison_replies_read on public.comparison_replies
  for select to authenticated
  using (private.owns_comparison(comparison_id));

drop policy if exists comparison_replies_insert on public.comparison_replies;
create policy comparison_replies_insert on public.comparison_replies
  for insert to authenticated
  with check (private.comparison_open(comparison_id));

drop policy if exists comparison_replies_score on public.comparison_replies;
create policy comparison_replies_score on public.comparison_replies
  for update to authenticated
  using (private.comparison_open(comparison_id))
  with check (private.comparison_open(comparison_id));
