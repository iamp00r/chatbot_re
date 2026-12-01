-- 페르소나 테스트 (M1-3): 글자 수, 사용자당 기본 1개, 기본 승계, 채팅방의 기본 페르소나
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'persona-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'persona-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000d1', 'A'),
  ('00000000-0000-0000-0000-0000000000d2', 'B');
insert into public.stories (id, owner_id, title, intro) values
  ('70000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '시험 작품', '{{narrator}}: 시작');
-- B의 페르소나(A가 쓰면 안 됨)
insert into public.personas (id, owner_id, name) values
  ('80000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', 'B의 나');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);

-- ── 첫 페르소나는 자동으로 기본 ──
insert into public.personas (id, owner_id, name, description) values
  ('80000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', '하나', '대학생');
do $$
begin
  if not (select is_default from public.personas where id = '80000000-0000-0000-0000-0000000000a1') then
    raise exception '첫 페르소나는 기본이어야 함';
  end if;
  raise notice 'ok  첫 페르소나는 자동으로 기본';
end $$;

-- ── 둘째는 기본이 아니고, 기본으로 바꾸면 옛 기본이 내려간다 ──
insert into public.personas (id, owner_id, name) values
  ('80000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000d1', '둘');
do $$
begin
  if (select is_default from public.personas where id = '80000000-0000-0000-0000-0000000000a2') then
    raise exception '둘째 페르소나가 기본이면 안 됨';
  end if;
  update public.personas set is_default = true where id = '80000000-0000-0000-0000-0000000000a2';
  if (select count(*) from public.personas where is_default) <> 1
     or not (select is_default from public.personas where id = '80000000-0000-0000-0000-0000000000a2') then
    raise exception '기본은 하나여야 하고, 새로 고른 것이 기본이어야 함';
  end if;
  raise notice 'ok  기본은 사용자당 하나, 새 기본을 고르면 옛 기본이 내려간다';
end $$;

-- 기본으로 만들면서 넣어도 하나만 남는다
insert into public.personas (id, owner_id, name, is_default) values
  ('80000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000d1', '셋', true);
do $$
begin
  if (select count(*) from public.personas where is_default) <> 1
     or not (select is_default from public.personas where id = '80000000-0000-0000-0000-0000000000a3') then
    raise exception '기본으로 넣은 새 페르소나만 기본이어야 함';
  end if;
  raise notice 'ok  기본으로 만들며 넣어도 기본은 하나';
end $$;

-- ── 글자 수 ──
do $$
begin
  begin
    insert into public.personas (owner_id, name) values ('00000000-0000-0000-0000-0000000000d1', repeat('가', 31));
    raise exception '이름 31자가 들어가면 안 됨';
  exception when check_violation then null;
  end;
  begin
    insert into public.personas (owner_id, name) values ('00000000-0000-0000-0000-0000000000d1', '');
    raise exception '빈 이름이 들어가면 안 됨';
  exception when check_violation then null;
  end;
  begin
    update public.personas set description = repeat('가', 1001) where id = '80000000-0000-0000-0000-0000000000a1';
    raise exception '설명 1,001자가 들어가면 안 됨';
  exception when check_violation then null;
  end;
  raise notice 'ok  이름 1~30자, 설명 1,000자 이하';
end $$;

-- ── 남의 페르소나는 보이지도, 고쳐지지도 않는다 ──
do $$
begin
  if (select count(*) from public.personas where owner_id <> '00000000-0000-0000-0000-0000000000d1') <> 0 then
    raise exception 'A에게 B의 페르소나가 보이면 안 됨';
  end if;
  update public.personas set name = '탈취' where id = '80000000-0000-0000-0000-0000000000b1';
  raise notice 'ok  남의 페르소나는 보이지 않는다';
end $$;

-- ── 채팅방: persona_id를 비우면 기본 페르소나가 들어간다 ──
insert into public.rooms (id, owner_id, story_id) values
  ('90000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '70000000-0000-0000-0000-000000000001');
do $$
begin
  if (select persona_id from public.rooms where id = '90000000-0000-0000-0000-000000000001')
     is distinct from '80000000-0000-0000-0000-0000000000a3' then
    raise exception '채팅방에 기본 페르소나가 들어가야 함';
  end if;
  raise notice 'ok  채팅방을 만들 때 기본 페르소나가 선택된다';
end $$;

-- 직접 고른 페르소나는 그대로
insert into public.rooms (id, owner_id, story_id, persona_id) values
  ('90000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000d1',
   '70000000-0000-0000-0000-000000000001', '80000000-0000-0000-0000-0000000000a1');
do $$
begin
  if (select persona_id from public.rooms where id = '90000000-0000-0000-0000-000000000002')
     is distinct from '80000000-0000-0000-0000-0000000000a1' then
    raise exception '직접 고른 페르소나가 바뀌면 안 됨';
  end if;
  raise notice 'ok  직접 고른 페르소나는 그대로';
end $$;

-- 남의 페르소나는 채팅방에 넣을 수 없다(만들 때·고칠 때)
do $$
begin
  begin
    insert into public.rooms (owner_id, story_id, persona_id) values
      ('00000000-0000-0000-0000-0000000000d1', '70000000-0000-0000-0000-000000000001',
       '80000000-0000-0000-0000-0000000000b1');
    raise exception '남의 페르소나로 채팅방을 만들 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.rooms set persona_id = '80000000-0000-0000-0000-0000000000b1'
      where id = '90000000-0000-0000-0000-000000000001';
    raise exception '채팅방 페르소나를 남의 것으로 바꿀 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  남의 페르소나는 채팅방에 넣을 수 없다';
end $$;

-- ── 기본을 지우면 남은 것 중 가장 최근에 고친 것이 기본, 채팅방의 persona_id는 비워진다 ──
update public.personas set description = '최근 수정' where id = '80000000-0000-0000-0000-0000000000a1';
delete from public.personas where id = '80000000-0000-0000-0000-0000000000a3';
do $$
begin
  if (select count(*) from public.personas where is_default) <> 1
     or not (select is_default from public.personas where id = '80000000-0000-0000-0000-0000000000a1') then
    raise exception '기본을 지우면 가장 최근에 고친 페르소나가 기본이 되어야 함';
  end if;
  if (select persona_id from public.rooms where id = '90000000-0000-0000-0000-000000000001') is not null then
    raise exception '지운 페르소나를 쓰던 채팅방은 persona_id가 비워져야 함';
  end if;
  raise notice 'ok  기본을 지우면 다른 페르소나가 기본이 된다';
end $$;

-- 기본이 아닌 것을 지우면 기본은 그대로
delete from public.personas where id = '80000000-0000-0000-0000-0000000000a2';
do $$
begin
  if not (select is_default from public.personas where id = '80000000-0000-0000-0000-0000000000a1') then
    raise exception '기본이 아닌 것을 지워도 기본은 그대로여야 함';
  end if;
  raise notice 'ok  기본이 아닌 것을 지워도 기본은 그대로';
end $$;

-- ── 사진 칸(M1-6): 넣을 수 있고, 너무 긴 주소는 막는다 ──
update public.personas set avatar_url = 'https://example.supabase.co/storage/v1/object/public/avatars/x.webp'
  where id = '80000000-0000-0000-0000-0000000000a1';
do $$
begin
  if (select avatar_url from public.personas where id = '80000000-0000-0000-0000-0000000000a1') is null then
    raise exception '페르소나 사진 주소가 저장되어야 함';
  end if;
  begin
    update public.personas set avatar_url = repeat('a', 501)
      where id = '80000000-0000-0000-0000-0000000000a1';
    raise exception '501자 사진 주소가 들어가면 안 됨';
  exception when check_violation then
    raise notice 'ok  페르소나 사진 주소 저장, 500자 넘으면 거부';
  end;
end $$;

-- 페르소나가 하나도 없으면 채팅방 persona_id는 비어 있다
delete from public.personas;
insert into public.rooms (id, owner_id, story_id) values
  ('90000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000d1', '70000000-0000-0000-0000-000000000001');
do $$
begin
  if (select persona_id from public.rooms where id = '90000000-0000-0000-0000-000000000003') is not null then
    raise exception '페르소나가 없으면 persona_id는 null이어야 함';
  end if;
  raise notice 'ok  페르소나가 없으면 채팅방 페르소나는 비어 있다';
end $$;

reset role;
do $$
begin
  if (select count(*) from public.personas where id = '80000000-0000-0000-0000-0000000000b1' and name = 'B의 나') <> 1 then
    raise exception 'B의 페르소나가 A 때문에 바뀌거나 지워지면 안 됨';
  end if;
  raise notice 'ok  A의 수정·삭제는 B의 페르소나에 닿지 않는다';
end $$;

rollback;
