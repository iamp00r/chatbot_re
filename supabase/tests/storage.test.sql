-- 아바타 저장소 정책 테스트 (M1-1)
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.
-- (실제 Supabase는 storage.objects 직접 삭제를 트리거로 막으므로 삭제는 여기서 검사하지 않는다.)

begin;

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'avatars' and public) then
    raise exception 'avatars 버킷이 공개로 있어야 함';
  end if;
  raise notice 'ok  avatars 버킷이 있다(공개 읽기)';
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', true);

do $$
begin
  insert into storage.objects (bucket_id, name)
    values ('avatars', '00000000-0000-0000-0000-00000000000a/test.webp');
  raise notice 'ok  A는 자기 폴더에 올릴 수 있다';

  begin
    insert into storage.objects (bucket_id, name)
      values ('avatars', '00000000-0000-0000-0000-00000000000b/test.webp');
    raise exception 'A: 남의 폴더에 올리기가 막혀야 함';
  exception when insufficient_privilege then
    raise notice 'ok  A는 남의 폴더에 올릴 수 없다';
  end;

  begin
    insert into storage.objects (bucket_id, name) values ('avatars', 'test.webp');
    raise exception 'A: 폴더 없는 경로에 올리기가 막혀야 함';
  exception when insufficient_privilege then
    raise notice 'ok  폴더 없는 경로(버킷 맨 위)에는 올릴 수 없다';
  end;
end $$;

-- B로 바꾸면 A의 객체가 API로는 보이지 않는다(공개 주소 읽기와 별개)
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000b","role":"authenticated"}', true);
do $$
begin
  if (select count(*) from storage.objects where bucket_id = 'avatars') <> 0 then
    raise exception 'B: A의 객체가 보이면 안 됨';
  end if;
  update storage.objects set name = '00000000-0000-0000-0000-00000000000b/stolen.webp'
    where bucket_id = 'avatars';
  if found then raise exception 'B: A의 객체를 고칠 수 없어야 함'; end if;
  raise notice 'ok  B는 A의 객체를 보거나 고칠 수 없다';
end $$;

rollback;
