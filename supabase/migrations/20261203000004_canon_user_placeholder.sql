-- 원작 기억의 {{user}} (M2 묶음 C1 검수, 2026-12-03)
-- 원작 기억 화면에서 "나"를 {{user}}로 보여 주게 되어, 원작 글(기억·관계·설명)에 {{user}}를 쓸 수 있다.
-- 새 방에 복사할 때 {{user}}를 그 방의 페르소나 이름(없으면 닉네임)으로 바꾼다.
-- private.ensure_room_nodes를 20261202000004_memory_pipeline.sql에서 옮겨 와 replace만 더했다(나머지 동일).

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
  v_fill text;                  -- 원작 글의 {{user}}를 바꿀 이름(페르소나 이름, 없으면 닉네임)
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

  select coalesce(nullif(btrim(coalesce(p.name, pr.nickname)), ''), '나') into v_fill
    from public.profiles pr
    left join public.personas p on p.id = v_room.persona_id
   where pr.id = v_room.owner_id;
  v_fill := coalesce(v_fill, '나');

  -- 등장 캐릭터: 원작 노드가 그 캐릭터를 가리키면 별칭·요약을 함께 가져온다(이름은 캐릭터 이름)
  for r in
    select rp.character_id, c.name,
           cn.id as canon_id, coalesce(cn.aliases, '{}') as aliases, replace(coalesce(cn.summary, ''), '{{user}}', v_fill) as summary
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
    select p_room_id, 'user', v_user_name, coalesce(cn.aliases, '{}'), replace(coalesce(cn.summary, ''), '{{user}}', v_fill), 'canon'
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
                r.name, coalesce(r.aliases, '{}'), replace(coalesce(r.summary, ''), '{{user}}', v_fill), 'canon')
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
      values (p_room_id, v_src, v_dst, replace(r.relation, '{{user}}', v_fill),
              replace(coalesce(r.description, ''), '{{user}}', v_fill), v_aff,
              coalesce(r.directed, true), 'canon', 0);
  end loop;

  -- 원작 기억. 아는 사람이 null이면 모두 앎(everyone). 아는 사람은 인물 노드만
  for r in select m.* from public.canon_memories m where m.story_id = v_room.story_id order by m.id loop
    insert into public.memories (room_id, content, kind, importance, knowledge, origin)
      values (p_room_id, replace(r.content, '{{user}}', v_fill),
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
