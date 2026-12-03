-- 로컬·CI 검증 전용: Supabase가 미리 만들어 두는 것(역할, auth 스키마, auth.uid())을 최소한으로 흉내 낸다.
-- 실제 Supabase 프로젝트에는 절대 실행하지 않는다 (scripts/db-test-local.sh에서만 쓴다).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end;
$$;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id uuid primary key,
  email text
);

-- Supabase와 같은 방식: 요청의 JWT claims에서 sub를 읽는다(빈 값이면 null — 트랜잭션에서 설정했다가 끝난 연결)
create or replace function auth.uid()
returns uuid
language sql stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    ),
    ''
  )::uuid;
$$;
grant execute on function auth.uid() to anon, authenticated, service_role;

grant usage on schema public to anon, authenticated, service_role;

-- Supabase Storage 흉내: 버킷·객체 테이블과 storage.foldername()만 (정책 검사용)
create schema if not exists storage;
grant usage on schema storage to anon, authenticated, service_role;

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner_id text,
  created_at timestamptz default now()
);
alter table storage.objects enable row level security;

-- Supabase와 같은 정의: 'a/b/c.png' → {a,b}
create or replace function storage.foldername(name text)
returns text[]
language plpgsql immutable
as $$
declare
  _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1:array_length(_parts, 1) - 1];
end
$$;
grant execute on function storage.foldername(text) to anon, authenticated, service_role;

-- Supabase처럼 public의 새 테이블에 anon·authenticated 전체 권한을 기본으로 준다(default privileges).
-- 이게 없으면 "칸 단위 grant만 줬다"는 마이그레이션이 로컬에서는 통과하고 실제 Supabase에서는 뚫린다(M1-13).
alter default privileges in schema public grant all on tables to anon, authenticated;

