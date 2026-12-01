-- 모델 블라인드 비교 테스트 (M1-13): 본인 것만 보이고 쓰기, 점수 범위, 고칠 수 있는 칸, 공개 뒤 점수 잠금
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'compare-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'compare-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000d1', 'A'),
  ('00000000-0000-0000-0000-0000000000d2', 'B');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);

insert into public.model_comparisons (id, scenario_id, models) values
  ('c0000000-0000-0000-0000-0000000000d1', 'demo', array['google:a', 'deepseek:b']);
insert into public.comparison_turns (comparison_id, turn, user_content) values
  ('c0000000-0000-0000-0000-0000000000d1', 1, '안녕');
insert into public.comparison_replies (comparison_id, turn, label, model, content, ttft_ms) values
  ('c0000000-0000-0000-0000-0000000000d1', 1, 'A', 'google:a', '안녕하세요', 500),
  ('c0000000-0000-0000-0000-0000000000d1', 1, 'B', 'deepseek:b', '반가워요', 700);

-- ── 주인: owner_id 기본값, 점수 쓰기 ──
do $$
begin
  if (select owner_id from public.model_comparisons where id = 'c0000000-0000-0000-0000-0000000000d1')
     <> '00000000-0000-0000-0000-0000000000d1' then
    raise exception 'owner_id 기본값은 auth.uid()여야 함';
  end if;
  update public.comparison_replies set score_character = 5, score_speed = 3, note = '좋음'
    where comparison_id = 'c0000000-0000-0000-0000-0000000000d1' and label = 'A';
  if (select score_character from public.comparison_replies where label = 'A') <> 5 then
    raise exception '점수가 저장되어야 함';
  end if;
  raise notice 'ok  주인은 비교·턴·답을 만들고 점수를 매긴다';
end $$;

-- ── 점수는 1~5 ──
do $$
begin
  begin
    update public.comparison_replies set score_length = 6 where label = 'A';
    raise exception '6점이 들어가면 안 됨';
  exception when check_violation then null;
  end;
  raise notice 'ok  점수 범위 1~5';
end $$;

-- ── 답 내용·모델은 고칠 수 없다(칸 권한) ──
do $$
begin
  begin
    update public.comparison_replies set content = '조작' where label = 'A';
    raise exception '답 내용을 고칠 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.model_comparisons set models = array['x:y', 'x:z']
      where id = 'c0000000-0000-0000-0000-0000000000d1';
    raise exception '후보 모델을 고칠 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  답 내용·후보 모델은 고칠 수 없다';
end $$;

-- ── 다른 사용자: 보이지 않고 쓸 수 없다 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
do $$
declare n int;
begin
  select count(*) into n from public.model_comparisons;
  if n <> 0 then raise exception '남의 비교가 보이면 안 됨'; end if;
  select count(*) into n from public.comparison_replies;
  if n <> 0 then raise exception '남의 답이 보이면 안 됨'; end if;
  update public.comparison_replies set score_character = 1;
  get diagnostics n = row_count;
  if n <> 0 then raise exception '남의 답에 점수를 매기면 안 됨'; end if;
  begin
    insert into public.comparison_turns (comparison_id, turn, user_content)
      values ('c0000000-0000-0000-0000-0000000000d1', 2, '끼어들기');
    raise exception '남의 비교에 턴을 넣으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.model_comparisons (scenario_id, models, owner_id)
      values ('demo', array['a:b', 'c:d'], '00000000-0000-0000-0000-0000000000d1');
    raise exception '남의 이름으로 비교를 만들면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  남의 비교는 보이지 않고 쓸 수 없다';
end $$;

-- ── 공개하면 점수·새 턴이 잠긴다 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
do $$
declare n int;
begin
  update public.model_comparisons set revealed_at = now()
    where id = 'c0000000-0000-0000-0000-0000000000d1';
  update public.comparison_replies set score_character = 1 where label = 'A';
  get diagnostics n = row_count;
  if n <> 0 then raise exception '공개 뒤에는 점수를 고칠 수 없어야 함'; end if;
  begin
    insert into public.comparison_turns (comparison_id, turn, user_content)
      values ('c0000000-0000-0000-0000-0000000000d1', 2, '더');
    raise exception '공개 뒤에는 턴을 넣을 수 없어야 함';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.comparison_replies) <> 2 then
    raise exception '공개 뒤에도 답은 보여야 함';
  end if;
  raise notice 'ok  공개하면 점수·턴이 잠기고 읽기는 된다';
end $$;

-- ── 지우면 턴·답도 지워진다 ──
do $$
begin
  delete from public.model_comparisons where id = 'c0000000-0000-0000-0000-0000000000d1';
  if exists (select 1 from public.comparison_replies) or exists (select 1 from public.comparison_turns) then
    raise exception '비교를 지우면 턴·답도 지워져야 함';
  end if;
  raise notice 'ok  비교를 지우면 턴·답도 지워진다';
end $$;

rollback;
