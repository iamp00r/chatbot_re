-- M2 묶음 A (#72) 기억이 쌓인다 — docs/02_기술명세서.md §6.2·§6.5, 개발 일지 docs/작업기록/M2-A_기억이_쌓인다.md
--  1) private.ensure_room_nodes: 방의 기본 노드(등장 캐릭터·나) + 원작 기억(canon_*) 복사 (M2-1)
--  2) start_room: 방을 만들 때 1)을 부른다
--  3) memory_jobs: 'canceled' 상태, 방마다 같은 종류의 진행 중 작업은 하나 (M2-2)
--  4) private.invalidate_memory_after: 되감기·다시 생성 시 그 뒤 자동 기억 무효화·대체됐던 것 되살리기 (M2-8)
--  5) rewind_room · begin_regenerate: 4)를 부른다
--  6) public.room_memory_view: "기억 보기(간단)" 읽기 전용 목록

-- ───────────── 1) 기본 노드 + 원작 기억 복사 ─────────────
-- 방에 노드가 하나도 없을 때만 만든다(다시 불러도 안전). 이 PR 전에 만든 방은 첫 추출 때 서버가 부른다.
-- security definer: 사용자 JWT로 부르면(start_room) 내 방인지 확인하고, 서버(auth.uid() 없음)는 그대로 통과.
create or replace function private.ensure_room_nodes(p_room_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_room public.rooms%rowtype;
  v_user_name text;
  v_user_node uuid;
  v_map jsonb := '{}';          -- canon_nodes.id → mem_nodes.id
  v_node uuid;
  v_name text;
  v_count int := 0;
  r record;
  v_mem uuid;
  v_src uuid;
  v_dst uuid;
  v_aff int;
begin
  select * into v_room from public.rooms where id = p_room_id for update;
  if not found or (v_uid is not null and v_room.owner_id <> v_uid) then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.mem_nodes n where n.room_id = p_room_id) then
    return 0;
  end if;

  -- 등장 캐릭터: 원작 노드가 그 캐릭터를 가리키면 별칭·요약을 함께 가져온다(이름은 캐릭터 이름)
  for r in
    select rp.character_id, c.name,
           cn.id as canon_id, coalesce(cn.aliases, '{}') as aliases, coalesce(cn.summary, '') as summary
      from public.room_participants rp
      join public.characters c on c.id = rp.character_id
      left join lateral (
        select x.* from public.canon_nodes x
         where x.story_id = v_room.story_id and x.character_id = rp.character_id
         order by x.id limit 1
      ) cn on true
     where rp.room_id = p_room_id
     order by c.name
  loop
    v_name := r.name;
    if exists (
      select 1 from public.mem_nodes n
       where n.room_id = p_room_id and n.status = 'active'
         and lower(regexp_replace(n.name, '\s+', '', 'g')) = lower(regexp_replace(v_name, '\s+', '', 'g'))
    ) then
      v_name := v_name || ' (' || left(r.character_id::text, 4) || ')';
    end if;
    insert into public.mem_nodes (room_id, kind, name, aliases, summary, character_id, origin)
      values (p_room_id, 'character', v_name, r.aliases, r.summary, r.character_id, 'canon')
      returning id into v_node;
    update public.room_participants set node_id = v_node
     where room_id = p_room_id and character_id = r.character_id;
    if r.canon_id is not null then
      v_map := v_map || jsonb_build_object(r.canon_id::text, v_node);
    end if;
    v_count := v_count + 1;
  end loop;

  -- 나(사용자): 방의 페르소나 이름, 없으면 닉네임
  select coalesce(p.name, pr.nickname) into v_user_name
    from public.profiles pr
    left join public.personas p on p.id = v_room.persona_id
   where pr.id = v_room.owner_id;
  v_user_name := coalesce(nullif(btrim(v_user_name), ''), '나');
  if exists (
    select 1 from public.mem_nodes n
     where n.room_id = p_room_id and n.status = 'active'
       and lower(regexp_replace(n.name, '\s+', '', 'g')) = lower(regexp_replace(v_user_name, '\s+', '', 'g'))
  ) then
    v_user_name := v_user_name || ' (나)';
  end if;
  insert into public.mem_nodes (room_id, kind, name, aliases, summary, origin)
    select p_room_id, 'user', v_user_name, coalesce(cn.aliases, '{}'), coalesce(cn.summary, ''), 'canon'
      from (select 1) one
      left join lateral (
        select x.* from public.canon_nodes x
         where x.story_id = v_room.story_id and x.is_user order by x.id limit 1
      ) cn on true
    returning id into v_user_node;
  v_count := v_count + 1;
  for r in select x.id from public.canon_nodes x where x.story_id = v_room.story_id and x.is_user loop
    v_map := v_map || jsonb_build_object(r.id::text, v_user_node);
  end loop;

  -- 그 밖의 원작 노드(장소·물건·NPC …). 같은 이름이 이미 있으면 그 노드로 잇는다
  for r in
    select x.* from public.canon_nodes x
     where x.story_id = v_room.story_id and not x.is_user
       and not (v_map ? x.id::text)
     order by x.name, x.id
  loop
    select n.id into v_node from public.mem_nodes n
     where n.room_id = p_room_id and n.status = 'active'
       and lower(regexp_replace(n.name, '\s+', '', 'g')) = lower(regexp_replace(r.name, '\s+', '', 'g'));
    if not found then
      insert into public.mem_nodes (room_id, kind, name, aliases, summary, origin)
        values (p_room_id,
                case when r.kind in ('character','user','npc','place','item','event','group','concept')
                          and r.kind not in ('character','user') then r.kind else 'npc' end,
                r.name, coalesce(r.aliases, '{}'), coalesce(r.summary, ''), 'canon')
        returning id into v_node;
      v_count := v_count + 1;
    end if;
    v_map := v_map || jsonb_build_object(r.id::text, v_node);
  end loop;

  -- 원작 관계. "나 → 캐릭터"는 호감도 숫자를 두지 않는다(묶음 A 결정)
  for r in select e.* from public.canon_edges e where e.story_id = v_room.story_id order by e.id loop
    v_src := (v_map ->> r.src::text)::uuid;
    v_dst := (v_map ->> r.dst::text)::uuid;
    continue when v_src is null or v_dst is null or v_src = v_dst;
    v_aff := case when v_src = v_user_node then null
                  else greatest(-100, least(100, r.affinity)) end;
    insert into public.mem_edges (room_id, src, dst, relation, description, affinity, directed,
                                  origin, valid_from_seq)
      values (p_room_id, v_src, v_dst, r.relation, coalesce(r.description, ''), v_aff,
              coalesce(r.directed, true), 'canon', 0);
  end loop;

  -- 원작 기억. 아는 사람이 null이면 모두 앎(everyone). 아는 사람은 인물 노드만
  for r in select m.* from public.canon_memories m where m.story_id = v_room.story_id order by m.id loop
    insert into public.memories (room_id, content, kind, importance, knowledge, origin)
      values (p_room_id, r.content,
              case when r.kind in ('fact','event','promise','secret','preference','status') then r.kind else 'fact' end,
              greatest(1, least(5, coalesce(r.importance, 3))),
              case when r.knower_node_ids is null then 'everyone' else 'scoped' end,
              'canon')
      returning id into v_mem;
    insert into public.memory_subjects (memory_id, node_id)
      select distinct v_mem, (v_map ->> s::text)::uuid
        from unnest(coalesce(r.subject_node_ids, '{}')) s
       where v_map ? s::text;
    if r.knower_node_ids is not null then
      insert into public.memory_knowers (memory_id, node_id)
        select distinct v_mem, n.id
          from unnest(r.knower_node_ids) k
          join public.mem_nodes n on n.id = (v_map ->> k::text)::uuid
         where v_map ? k::text and n.kind in ('character','user','npc');
    end if;
  end loop;

  return v_count;
end;
$$;

revoke all on function private.ensure_room_nodes(uuid) from public, anon;
grant execute on function private.ensure_room_nodes(uuid) to authenticated;

-- ───────────── 2) start_room: 기본 노드를 함께 만든다 ─────────────
-- 20261201000001_regenerate.sql과 같고, 끝에 ensure_room_nodes를 부른다
create or replace function public.start_room(p_story_id uuid, p_persona_id uuid default null)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_title text;
  v_intro text;
  v_room uuid;
  v_chars uuid[];
  v_roles text[] := '{}';
  v_texts text[] := '{}';
  v_row text;
  v_m text[];
  v_n int;
  v_text text;
  v_seq bigint := 0;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  select s.title, s.intro into v_title, v_intro
    from public.stories s where s.id = p_story_id;
  if not found then
    raise exception '작품을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(sc.character_id order by sc.position, sc.character_id), '{}')
    into v_chars
    from public.story_characters sc where sc.story_id = p_story_id;

  insert into public.rooms (owner_id, story_id, persona_id, title)
    values (v_uid, p_story_id, p_persona_id, v_title)
    returning id into v_room;

  insert into public.room_participants (room_id, character_id, talkativeness)
    select v_room, sc.character_id, sc.talkativeness
    from public.story_characters sc where sc.story_id = p_story_id;

  -- 인트로 파싱
  foreach v_row in array string_to_array(replace(replace(coalesce(v_intro, ''), E'\r\n', E'\n'), E'\r', E'\n'), E'\n') loop
    v_m := regexp_match(v_row, '^\{\{(user|char|narrator)\}\}:[ \t]?(.*)$');
    v_n := cardinality(v_texts);
    if v_m is not null then
      v_roles := v_roles || v_m[1];
      v_texts := v_texts || v_m[2];
    elsif v_n > 0 then
      v_texts[v_n] := v_texts[v_n] || E'\n' || v_row;
    elsif btrim(v_row) <> '' then
      v_roles := v_roles || 'char'::text;
      v_texts := v_texts || v_row;
    end if;
  end loop;

  for i in 1 .. cardinality(v_texts) loop
    v_text := btrim(v_texts[i], E' \t\n');
    continue when v_text = '';
    v_seq := v_seq + 1;
    insert into public.messages (room_id, seq, role, character_id, content, present_character_ids)
      values (
        v_room,
        v_seq,
        case v_roles[i] when 'char' then 'character' else v_roles[i] end,
        case when v_roles[i] = 'char' then v_chars[1] end,
        v_text,
        v_chars
      );
  end loop;

  update public.rooms set next_seq = v_seq + 1, intro_last_seq = v_seq where id = v_room;

  -- 기억 그래프의 기본 노드(등장 캐릭터·나) + 원작 기억 복사 (M2-1)
  perform private.ensure_room_nodes(v_room);
  return v_room;
end;
$$;

revoke all on function public.start_room(uuid, uuid) from public, anon;
grant execute on function public.start_room(uuid, uuid) to authenticated;

-- ───────────── 3) 작업 큐 ─────────────
-- 취소(되감기·다시 생성으로 대상 메시지가 사라짐)를 실패와 구분한다
alter table public.memory_jobs drop constraint if exists memory_jobs_status_check;
alter table public.memory_jobs add constraint memory_jobs_status_check
  check (status in ('queued','running','done','failed','canceled'));
-- 방마다 같은 종류의 작업은 하나만 진행한다(겹치는 구간을 두 번 추출하지 않게)
create unique index if not exists memory_jobs_one_active
  on public.memory_jobs(room_id, kind) where status in ('queued','running');
create index if not exists memory_jobs_room_recent on public.memory_jobs(room_id, created_at desc);

-- ───────────── 4) 기억 무효화 (명세 §6.5 2~7단계) ─────────────
-- seq S 이후 근거로만 생긴 자동 기억(잠기지 않은 것)을 무효화하고, 그것들이 대체했던 옛 항목을 되살린다.
-- 잠긴 항목·사용자가 만든 항목·원작 항목은 건드리지 않는다.
create or replace function private.invalidate_memory_after(p_room_id uuid, p_seq bigint, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_owner uuid;
  v_mem int := 0;
  v_edge int := 0;
  v_node int := 0;
  v_restored int := 0;
  v_n int;
begin
  select owner_id into v_owner from public.rooms where id = p_room_id for update;
  if not found or (v_uid is not null and v_owner <> v_uid) then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  -- 2. 근거가 모두 S 뒤인 자동 항목 → invalidated
  with t as (
    update public.memories set status = 'invalidated'
     where room_id = p_room_id and origin = 'auto' and not locked and status <> 'invalidated'
       and cardinality(source_seqs) > 0
       and (select min(s) from unnest(source_seqs) s) > p_seq
    returning id, status
  ), o as (
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      select p_room_id, 'system', 'invalidate', 'memories', t.id, null,
             jsonb_build_object('status', 'invalidated', 'reason', p_reason, 'after_seq', p_seq)
        from t
    returning 1
  ) select count(*) into v_mem from o;

  with t as (
    update public.mem_edges set status = 'invalidated'
     where room_id = p_room_id and origin = 'auto' and not locked and status <> 'invalidated'
       and cardinality(source_seqs) > 0
       and (select min(s) from unnest(source_seqs) s) > p_seq
    returning id
  ), o as (
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      select p_room_id, 'system', 'invalidate', 'mem_edges', t.id, null,
             jsonb_build_object('status', 'invalidated', 'reason', p_reason, 'after_seq', p_seq)
        from t
    returning 1
  ) select count(*) into v_edge from o;

  with t as (
    update public.mem_nodes set status = 'invalidated'
     where room_id = p_room_id and origin = 'auto' and not locked and status = 'active'
       and cardinality(source_seqs) > 0
       and (select min(s) from unnest(source_seqs) s) > p_seq
    returning id
  ), o as (
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      select p_room_id, 'system', 'invalidate', 'mem_nodes', t.id, null,
             jsonb_build_object('status', 'invalidated', 'reason', p_reason, 'after_seq', p_seq)
        from t
    returning 1
  ) select count(*) into v_node from o;

  -- 3. 근거 일부만 S 뒤인 자동 항목 → S 뒤 근거만 뺀다
  update public.memories
     set source_seqs = array(select s from unnest(source_seqs) s where s <= p_seq order by s)
   where room_id = p_room_id and origin = 'auto' and not locked and status <> 'invalidated'
     and exists (select 1 from unnest(source_seqs) s where s > p_seq);
  update public.mem_edges
     set source_seqs = array(select s from unnest(source_seqs) s where s <= p_seq order by s)
   where room_id = p_room_id and origin = 'auto' and not locked and status <> 'invalidated'
     and exists (select 1 from unnest(source_seqs) s where s > p_seq);
  update public.mem_nodes
     set source_seqs = array(select s from unnest(source_seqs) s where s <= p_seq order by s)
   where room_id = p_room_id and origin = 'auto' and not locked and status = 'active'
     and exists (select 1 from unnest(source_seqs) s where s > p_seq);

  -- 6. 대체했던 항목이 무효화됐으면 옛 항목을 되살린다
  with t as (
    update public.memories m set status = 'active', superseded_by = null
     where m.room_id = p_room_id and m.status = 'superseded'
       and exists (select 1 from public.memories x
                    where x.id = m.superseded_by and x.status = 'invalidated')
    returning m.id
  ), o as (
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      select p_room_id, 'system', 'restore', 'memories', t.id,
             jsonb_build_object('status', 'superseded'),
             jsonb_build_object('status', 'active', 'reason', p_reason, 'after_seq', p_seq)
        from t
    returning 1
  ) select count(*) into v_n from o;
  v_restored := v_restored + v_n;

  with t as (
    update public.mem_edges e set status = 'active', superseded_by = null, valid_to_seq = null
     where e.room_id = p_room_id and e.status = 'superseded'
       and exists (select 1 from public.mem_edges x
                    where x.id = e.superseded_by and x.status = 'invalidated')
    returning e.id
  ), o as (
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      select p_room_id, 'system', 'restore', 'mem_edges', t.id,
             jsonb_build_object('status', 'superseded'),
             jsonb_build_object('status', 'active', 'reason', p_reason, 'after_seq', p_seq)
        from t
    returning 1
  ) select count(*) into v_n from o;
  v_restored := v_restored + v_n;

  -- 5. 추출 위치를 S 이하로, 7. 진행 중인 추출은 취소(끝나도 적용 단계에서 버려진다)
  update public.rooms
     set extracted_upto_seq = least(coalesce(extracted_upto_seq, 0), p_seq)
   where id = p_room_id;
  update public.memory_jobs
     set status = 'canceled', error = 'canceled: ' || p_reason, locked_until = null
   where room_id = p_room_id and kind = 'extract' and status in ('queued','running');

  return jsonb_build_object('memories', v_mem, 'edges', v_edge, 'nodes', v_node, 'restored', v_restored);
end;
$$;

revoke all on function private.invalidate_memory_after(uuid, bigint, text) from public, anon;
grant execute on function private.invalidate_memory_after(uuid, bigint, text) to authenticated;

-- ───────────── 5) 되감기·다시 생성이 기억 무효화를 부른다 ─────────────
-- rewind_room: 20261202000001_feedback_events.sql과 같고, 기억 무효화를 더한다
create or replace function public.rewind_room(p_room_id uuid, p_seq bigint)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_count integer;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  update public.rooms
     set extracted_upto_seq = least(coalesce(extracted_upto_seq, 0), p_seq),
         summary_upto_seq = least(coalesce(summary_upto_seq, 0), p_seq)
   where id = p_room_id and owner_id = v_uid;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.messages m
     where m.room_id = p_room_id and m.seq = p_seq and m.is_selected and m.deleted_at is null
  ) then
    raise exception '메시지를 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  update public.messages set deleted_at = now()
   where room_id = p_room_id and seq > p_seq and deleted_at is null;
  get diagnostics v_count = row_count;

  -- 지운 메시지에서 생긴 자동 기억 무효화(M2-8)
  perform private.invalidate_memory_after(p_room_id, p_seq, 'rewind');

  if v_count > 0 then
    insert into public.feedback_events (owner_id, room_id, seq, kind, detail)
    values (v_uid, p_room_id, p_seq, 'rewind', jsonb_build_object('removed', v_count));
  end if;
  return v_count;
end;
$$;

revoke all on function public.rewind_room(uuid, bigint) from public, anon;
grant execute on function public.rewind_room(uuid, bigint) to authenticated;

-- begin_regenerate: 20261201000004_delete_one_variant.sql과 같고, 다시 만들 답이 이미 추출에 반영됐으면
-- 그 답(seq) 이후 근거의 자동 기억을 무효화한다(명세 §5.1). 다음 추출이 새 답으로 다시 뽑는다
create or replace function public.begin_regenerate(p_room_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_intro bigint;
  v_extracted bigint;
  v_last public.messages%rowtype;
  v_count int;
  v_max int;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  update public.rooms set next_seq = next_seq
   where id = p_room_id and owner_id = v_uid
  returning intro_last_seq, coalesce(extracted_upto_seq, 0) into v_intro, v_extracted;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select * into v_last from public.messages m
   where m.room_id = p_room_id and m.is_selected and m.deleted_at is null
   order by m.seq desc limit 1;
  if not found or v_last.role <> 'character' or v_last.seq <= v_intro then
    raise exception '마지막 캐릭터 답만 다시 만들 수 있습니다' using errcode = '22023';
  end if;

  select count(*) filter (where m.deleted_at is null), max(m.variant) into v_count, v_max
    from public.messages m
   where m.room_id = p_room_id and m.seq = v_last.seq;
  if v_count >= 10 then
    raise exception '답은 10개까지 만들 수 있습니다' using errcode = '54000';
  end if;

  if v_last.seq <= v_extracted then
    perform private.invalidate_memory_after(p_room_id, v_last.seq - 1, 'regenerate');
  end if;

  return jsonb_build_object(
    'seq', v_last.seq,
    'variant', v_max + 1,
    'characterId', v_last.character_id
  );
end;
$$;

revoke all on function public.begin_regenerate(uuid) from public, anon;
grant execute on function public.begin_regenerate(uuid) to authenticated;

-- ───────────── 6) 기억 보기(간단) ─────────────
-- 읽기 전용 목록 한 번에: 활성 인물·관계(호감도), 기억(상태 포함, 최근 것부터 200개), 추출 위치, 최근 작업.
-- security invoker라 RLS(내 방만)가 그대로 걸린다. 남의 방이면 null
create or replace function public.room_memory_view(p_room_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'extractedUptoSeq', r.extracted_upto_seq,
    'lastSeq', (select max(m.seq) from public.messages m
                 where m.room_id = r.id and m.is_selected and m.deleted_at is null),
    'nodes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', n.id, 'kind', n.kind, 'name', n.name, 'aliases', n.aliases,
               'summary', n.summary, 'attributes', n.attributes, 'origin', n.origin,
               'locked', n.locked, 'sourceSeqs', n.source_seqs)
             order by case n.kind when 'character' then 0 when 'user' then 1 else 2 end, n.created_at, n.name)
        from public.mem_nodes n where n.room_id = r.id and n.status = 'active'), '[]'),
    'edges', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'src', e.src, 'dst', e.dst, 'srcName', s.name, 'dstName', d.name,
               'relation', e.relation, 'description', e.description, 'affinity', e.affinity,
               'origin', e.origin, 'locked', e.locked, 'status', e.status, 'sourceSeqs', e.source_seqs)
             order by s.name, d.name, e.created_at)
        from public.mem_edges e
        join public.mem_nodes s on s.id = e.src
        join public.mem_nodes d on d.id = e.dst
       where e.room_id = r.id and e.status = 'active'), '[]'),
    'memories', coalesce((
      select jsonb_agg(x.j order by x.ord, x.created_at desc)
        from (
          select jsonb_build_object(
                   'id', m.id, 'content', m.content, 'kind', m.kind, 'importance', m.importance,
                   'knowledge', m.knowledge, 'storyTime', m.story_time, 'origin', m.origin,
                   'locked', m.locked, 'status', m.status, 'sourceSeqs', m.source_seqs,
                   'subjects', coalesce((select jsonb_agg(n.name order by n.name)
                                           from public.memory_subjects ms
                                           join public.mem_nodes n on n.id = ms.node_id
                                          where ms.memory_id = m.id), '[]'),
                   'knowers', coalesce((select jsonb_agg(n.name order by n.name)
                                          from public.memory_knowers mk
                                          join public.mem_nodes n on n.id = mk.node_id
                                         where mk.memory_id = m.id), '[]')) as j,
                 case m.status when 'active' then 0 else 1 end as ord,
                 m.created_at
            from public.memories m
           where m.room_id = r.id
           order by case m.status when 'active' then 0 else 1 end, m.created_at desc
           limit 200
        ) x), '[]'),
    'proposals', (select count(*) from public.memory_ops o
                   where o.room_id = r.id and o.status = 'proposed'),
    'lastJob', (
      select jsonb_build_object('status', j.status, 'fromSeq', j.from_seq, 'toSeq', j.to_seq,
                                'attempts', j.attempts, 'error', j.error, 'createdAt', j.created_at)
        from public.memory_jobs j where j.room_id = r.id and j.kind = 'extract'
       order by j.created_at desc limit 1)
  )
  from public.rooms r
  where r.id = p_room_id;
$$;

revoke all on function public.room_memory_view(uuid) from public, anon;
grant execute on function public.room_memory_view(uuid) to authenticated;
