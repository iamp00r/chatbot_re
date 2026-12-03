-- M2 묶음 C2 기억을 넓힌다 — 상태창·미해결 일·검색 단서 (M2-16·17·19, #78)
--
-- 1) 기억 종류에 'thread'(미해결 일) — 방 기억과 원작 기억. 풀리면 추출이 사건 기억으로 대체한다(대체는 묶음 A 그대로)
-- 2) memories.cues / canon_memories.cues: 검색 단서(M2-17). 추출이 기억마다 "다시 쓰일 상황" 낱말 2~4개를 단다.
--    사용자가 고치는 칸이 아니다(save_memory_item은 건드리지 않는다)
-- 3) messages.reply_state: 상태창(M2-19). 캐릭터 답마다 시각·장소·기분·속마음 {time, place, mood, thought}.
--    답(variant)마다 저장되므로 다시 생성한 후보마다 자기 상태가 있고, 되감으면 그 시점 상태가 된다
-- 4) generation_logs.injected_memory_cues: 이번 답에서 단서가 맞아 점수가 오른 기억 {기억 id: [단서…]}
--    ("이번 답에 쓰인 기억"에 "단서 'OO'로 뽑힘" 표시)
-- 5) 함수 다시 정의: save_memory_item(종류에 thread), room_memory_for_prompt(cues),
--    ensure_room_nodes(원작 thread·cues 복사), fork_room(cues·reply_state 복사)
-- 관계의 "지금 감정"은 C2 시작 때 사용자와 정해 뺐다(상태창이 맡는다).

-- ───────────── 1) 미해결 일 ─────────────
alter table public.memories drop constraint if exists memories_kind_check;
alter table public.memories add constraint memories_kind_check
  check (kind in ('fact','event','promise','secret','preference','status','thread'));
alter table public.canon_memories drop constraint if exists canon_memories_kind_check;
alter table public.canon_memories add constraint canon_memories_kind_check
  check (kind in ('fact','event','promise','secret','preference','status','thread'));

-- ───────────── 2) 검색 단서 ─────────────
alter table public.memories add column if not exists cues text[] not null default '{}';
alter table public.memories drop constraint if exists memories_cues_check;
alter table public.memories add constraint memories_cues_check check (cardinality(cues) <= 6);
alter table public.canon_memories add column if not exists cues text[] not null default '{}';
alter table public.canon_memories drop constraint if exists canon_memories_cues_check;
alter table public.canon_memories add constraint canon_memories_cues_check check (cardinality(cues) <= 6);

-- ───────────── 3) 상태창 ─────────────
alter table public.messages add column if not exists reply_state jsonb;
alter table public.messages drop constraint if exists messages_reply_state_check;
alter table public.messages add constraint messages_reply_state_check
  check (reply_state is null or (jsonb_typeof(reply_state) = 'object' and octet_length(reply_state::text) <= 2000));

-- ───────────── 4) 단서로 뽑힌 기억 기록 ─────────────
alter table public.generation_logs add column if not exists injected_memory_cues jsonb;

-- ───────────── 5) 함수 ─────────────
create or replace function public.save_memory_item(p_room_id uuid, p_table text, p_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_id uuid := p_id;
  v_kind text;
  v_text text;
  v_int int;
  v_ids uuid[];
  v_src uuid;
  v_dst uuid;
  v_src_kind text;
  v_aliases text[];
  v_attrs jsonb;
  v_mem public.memories%rowtype;
  v_node public.mem_nodes%rowtype;
  v_edge public.mem_edges%rowtype;
begin
  perform private.room_owner_check(p_room_id);
  p_data := coalesce(p_data, '{}');

  if p_table = 'memories' then
    if v_id is not null then
      select * into v_mem from public.memories m
       where m.id = v_id and m.room_id = p_room_id and m.status = 'active' for update;
      if not found then perform private.memory_input_error('기억을 찾을 수 없어요'); end if;
      v_before := to_jsonb(v_mem)
        || jsonb_build_object(
             'subjects', (select coalesce(jsonb_agg(node_id), '[]') from public.memory_subjects where memory_id = v_id),
             'knowers', (select coalesce(jsonb_agg(node_id), '[]') from public.memory_knowers where memory_id = v_id));
    elsif not (p_data ? 'content') or not (p_data ? 'subjects') then
      perform private.memory_input_error('기억 내용과 누구에 대한 것인지가 필요해요');
    end if;

    if p_data ? 'content' then
      v_text := btrim(coalesce(p_data ->> 'content', ''));
      if char_length(v_text) not between 1 and 300 then
        perform private.memory_input_error('기억은 1~300자로 써 주세요');
      end if;
      v_mem.content := v_text;
    end if;
    if p_data ? 'kind' then
      v_kind := p_data ->> 'kind';
      if v_kind is null or v_kind not in ('fact','event','promise','secret','preference','status','thread') then
        perform private.memory_input_error('기억 종류가 올바르지 않아요');
      end if;
      v_mem.kind := v_kind;
    end if;
    if p_data ? 'importance' then
      v_int := (p_data ->> 'importance')::int;
      if v_int is null or v_int not between 1 and 5 then
        perform private.memory_input_error('중요도는 1~5예요');
      end if;
      v_mem.importance := v_int;
    end if;
    if p_data ? 'knowledge' then
      if p_data ->> 'knowledge' not in ('everyone','scoped') then
        perform private.memory_input_error('아는 사람 설정이 올바르지 않아요');
      end if;
      v_mem.knowledge := p_data ->> 'knowledge';
    end if;
    if p_data ? 'pinned' then
      v_mem.pinned := coalesce((p_data ->> 'pinned')::boolean, false);
    end if;
    if p_data ? 'storyTime' then
      v_text := nullif(btrim(coalesce(p_data ->> 'storyTime', '')), '');
      if char_length(coalesce(v_text, '')) > 40 then
        perform private.memory_input_error('이야기 속 시점은 40자까지예요');
      end if;
      v_mem.story_time := v_text;
    end if;

    if v_id is null then
      insert into public.memories (room_id, content, kind, importance, knowledge, story_time, origin, locked, pinned)
        values (p_room_id, v_mem.content, coalesce(v_mem.kind, 'fact'), coalesce(v_mem.importance, 3),
                coalesce(v_mem.knowledge, 'everyone'), v_mem.story_time, 'user', true, coalesce(v_mem.pinned, false))
        returning id into v_id;
    else
      update public.memories
         set content = v_mem.content, kind = v_mem.kind, importance = v_mem.importance,
             knowledge = v_mem.knowledge, story_time = v_mem.story_time, pinned = v_mem.pinned, locked = true
       where id = v_id;
    end if;

    if p_data ? 'subjects' then
      v_ids := array(select distinct x::uuid from jsonb_array_elements_text(coalesce(p_data -> 'subjects', '[]')) x);
      if cardinality(v_ids) = 0 or cardinality(v_ids) > 10 or exists (
        select 1 from unnest(v_ids) s
         where not exists (select 1 from public.mem_nodes n
                            where n.id = s and n.room_id = p_room_id and n.status = 'active')
      ) then
        perform private.memory_input_error('누구·무엇에 대한 기억인지 1~10개 골라 주세요');
      end if;
      delete from public.memory_subjects where memory_id = v_id;
      insert into public.memory_subjects (memory_id, node_id) select v_id, s from unnest(v_ids) s;
    end if;
    if p_data ? 'knowers' then
      v_ids := array(select distinct x::uuid from jsonb_array_elements_text(coalesce(p_data -> 'knowers', '[]')) x);
      if exists (
        select 1 from unnest(v_ids) s
         where not exists (select 1 from public.mem_nodes n
                            where n.id = s and n.room_id = p_room_id and n.status = 'active'
                              and n.kind in ('character','user','npc'))
      ) then
        perform private.memory_input_error('아는 사람은 인물만 고를 수 있어요');
      end if;
      delete from public.memory_knowers where memory_id = v_id;
      insert into public.memory_knowers (memory_id, node_id) select v_id, s from unnest(v_ids) s;
    end if;
    if (select m.knowledge from public.memories m where m.id = v_id) = 'scoped'
       and not exists (select 1 from public.memory_knowers k where k.memory_id = v_id) then
      perform private.memory_input_error('아는 사람을 한 명 이상 고르거나 "모두 앎"으로 두세요');
    end if;

    select to_jsonb(m) || jsonb_build_object(
             'subjects', (select coalesce(jsonb_agg(node_id), '[]') from public.memory_subjects where memory_id = v_id),
             'knowers', (select coalesce(jsonb_agg(node_id), '[]') from public.memory_knowers where memory_id = v_id))
      into v_after from public.memories m where m.id = v_id;

  elsif p_table = 'mem_nodes' then
    if v_id is not null then
      select * into v_node from public.mem_nodes n
       where n.id = v_id and n.room_id = p_room_id and n.status = 'active' for update;
      if not found then perform private.memory_input_error('인물·장소를 찾을 수 없어요'); end if;
      v_before := to_jsonb(v_node);
    elsif not (p_data ? 'name') then
      perform private.memory_input_error('이름이 필요해요');
    end if;

    if p_data ? 'name' then
      v_text := btrim(coalesce(p_data ->> 'name', ''));
      if char_length(v_text) not between 1 and 40 then
        perform private.memory_input_error('이름은 1~40자예요');
      end if;
      v_node.name := v_text;
    end if;
    if p_data ? 'kind' then
      v_kind := p_data ->> 'kind';
      if v_id is not null and v_node.kind in ('character','user') then
        if v_kind is distinct from v_node.kind then
          perform private.memory_input_error('캐릭터·나의 종류는 바꿀 수 없어요');
        end if;
      elsif v_kind is null or v_kind not in ('npc','place','item','event','group','concept') then
        perform private.memory_input_error('종류가 올바르지 않아요');
      end if;
      v_node.kind := v_kind;
    end if;
    if p_data ? 'aliases' then
      v_aliases := array(
        select distinct btrim(x) from jsonb_array_elements_text(coalesce(p_data -> 'aliases', '[]')) x
         where btrim(x) <> '');
      if cardinality(v_aliases) > 10 or exists (select 1 from unnest(v_aliases) a where char_length(a) > 40) then
        perform private.memory_input_error('별칭은 10개, 각 40자까지예요');
      end if;
      v_node.aliases := v_aliases;
    end if;
    if p_data ? 'summary' then
      v_text := btrim(coalesce(p_data ->> 'summary', ''));
      if char_length(v_text) > 300 then
        perform private.memory_input_error('설명은 300자까지예요');
      end if;
      v_node.summary := v_text;
    end if;
    if p_data ? 'attributes' then
      v_attrs := coalesce(p_data -> 'attributes', '{}');
      if jsonb_typeof(v_attrs) <> 'object'
         or (select count(*) from jsonb_each(v_attrs)) > 20
         or exists (select 1 from jsonb_each(v_attrs) e
                     where jsonb_typeof(e.value) <> 'string' or char_length(e.key) not between 1 and 30
                        or char_length(e.value #>> '{}') > 100) then
        perform private.memory_input_error('속성은 20개, 이름 30자·값 100자까지예요');
      end if;
      v_node.attributes := v_attrs;
    end if;

    begin
      if v_id is null then
        insert into public.mem_nodes (room_id, kind, name, aliases, summary, attributes, origin, locked)
          values (p_room_id, coalesce(v_node.kind, 'npc'), v_node.name, coalesce(v_node.aliases, '{}'),
                  coalesce(v_node.summary, ''), coalesce(v_node.attributes, '{}'), 'user', true)
          returning id into v_id;
      else
        update public.mem_nodes
           set name = v_node.name, kind = v_node.kind, aliases = v_node.aliases, summary = v_node.summary,
               attributes = v_node.attributes, locked = true
         where id = v_id;
      end if;
    exception when unique_violation then
      perform private.memory_input_error('같은 이름이 이미 있어요');
    end;
    select to_jsonb(n) into v_after from public.mem_nodes n where n.id = v_id;

  elsif p_table = 'mem_edges' then
    if v_id is not null then
      select * into v_edge from public.mem_edges e
       where e.id = v_id and e.room_id = p_room_id and e.status = 'active' for update;
      if not found then perform private.memory_input_error('관계를 찾을 수 없어요'); end if;
      v_before := to_jsonb(v_edge);
      v_src := v_edge.src;
      v_dst := v_edge.dst;
    else
      v_src := nullif(p_data ->> 'src', '')::uuid;
      v_dst := nullif(p_data ->> 'dst', '')::uuid;
      if v_src is null or v_dst is null or v_src = v_dst then
        perform private.memory_input_error('누가 누구에게인지 서로 다른 둘을 골라 주세요');
      end if;
      if (select count(*) from public.mem_nodes n
           where n.id in (v_src, v_dst) and n.room_id = p_room_id and n.status = 'active') <> 2 then
        perform private.memory_input_error('인물을 찾을 수 없어요');
      end if;
      if exists (select 1 from public.mem_edges e
                  where e.room_id = p_room_id and e.src = v_src and e.dst = v_dst and e.status = 'active') then
        perform private.memory_input_error('이미 있는 관계예요. 그 관계를 고쳐 주세요');
      end if;
      if not (p_data ? 'relation') then
        perform private.memory_input_error('관계 이름이 필요해요');
      end if;
    end if;
    select n.kind into v_src_kind from public.mem_nodes n where n.id = v_src;

    if p_data ? 'relation' then
      v_text := btrim(coalesce(p_data ->> 'relation', ''));
      if char_length(v_text) not between 1 and 30 then
        perform private.memory_input_error('관계 이름은 1~30자예요');
      end if;
      v_edge.relation := v_text;
    end if;
    if p_data ? 'description' then
      v_text := btrim(coalesce(p_data ->> 'description', ''));
      if char_length(v_text) > 150 then
        perform private.memory_input_error('관계 설명은 150자까지예요');
      end if;
      v_edge.description := v_text;
    end if;
    if p_data ? 'affinity' then
      v_int := (p_data ->> 'affinity')::int;
      if v_int is not null and v_int not between -100 and 100 then
        perform private.memory_input_error('호감도는 -100~100이에요');
      end if;
      v_edge.affinity := v_int;
    end if;
    if v_src_kind = 'user' then
      v_edge.affinity := null; -- "나 → 캐릭터"는 숫자 없음(묶음 A 결정)
    end if;

    if v_id is null then
      insert into public.mem_edges (room_id, src, dst, relation, description, affinity, origin, locked)
        values (p_room_id, v_src, v_dst, v_edge.relation, coalesce(v_edge.description, ''), v_edge.affinity,
                'user', true)
        returning id into v_id;
    else
      update public.mem_edges
         set relation = v_edge.relation, description = v_edge.description, affinity = v_edge.affinity,
             locked = true
       where id = v_id;
    end if;
    select to_jsonb(e) into v_after from public.mem_edges e where e.id = v_id;

  else
    perform private.memory_input_error('잘못된 요청이에요');
  end if;

  insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
    values (p_room_id, 'user', case when v_before is null then 'user_add' else 'user_edit' end,
            p_table, v_id, v_before, v_after);
  return v_id;
end;
$$;
revoke all on function public.save_memory_item(uuid, text, uuid, jsonb) from public, anon;
grant execute on function public.save_memory_item(uuid, text, uuid, jsonb) to authenticated;

create or replace function public.room_memory_for_prompt(p_room_id uuid, p_character_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with sp as (
    select coalesce(
      (select rp.node_id from public.room_participants rp
        where rp.room_id = p_room_id and rp.character_id = p_character_id and rp.node_id is not null),
      (select n.id from public.mem_nodes n
        where n.room_id = p_room_id and n.character_id = p_character_id and n.status = 'active'
        order by n.created_at limit 1)) as id
  )
  select jsonb_build_object(
    'summary', coalesce(r.summary, ''),
    'speakerNodeId', (select id from sp),
    'userNodeId', (select n.id from public.mem_nodes n
                    where n.room_id = r.id and n.kind = 'user' and n.status = 'active'
                    order by n.created_at limit 1),
    'nodes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', n.id, 'kind', n.kind, 'name', n.name, 'aliases', n.aliases,
               'summary', n.summary, 'attributes', n.attributes) order by n.created_at, n.id)
        from public.mem_nodes n where n.room_id = r.id and n.status = 'active'), '[]'),
    'edges', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'src', e.src, 'dst', e.dst, 'relation', e.relation,
               'description', e.description, 'affinity', e.affinity) order by e.created_at, e.id)
        from public.mem_edges e where e.room_id = r.id and e.status = 'active'), '[]'),
    'memories', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id, 'content', m.content, 'kind', m.kind, 'importance', m.importance,
               'pinned', m.pinned, 'storyTime', m.story_time, 'sourceSeqs', m.source_seqs, 'cues', m.cues,
               'subjects', coalesce((select jsonb_agg(ms.node_id) from public.memory_subjects ms
                                      where ms.memory_id = m.id), '[]')) order by m.created_at, m.id)
        from public.memories m
       where m.room_id = r.id and m.status = 'active'
         and (m.knowledge = 'everyone'
              or exists (select 1 from public.memory_knowers k, sp
                          where k.memory_id = m.id and k.node_id = sp.id))), '[]')
  )
  from public.rooms r
  where r.id = p_room_id;
$$;
revoke all on function public.room_memory_for_prompt(uuid, uuid) from public, anon;
grant execute on function public.room_memory_for_prompt(uuid, uuid) to authenticated;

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
    insert into public.memories (room_id, content, kind, importance, knowledge, origin, cues)
      values (p_room_id, replace(r.content, '{{user}}', v_fill),
              case when r.kind in ('fact','event','promise','secret','preference','status','thread') then r.kind else 'fact' end,
              greatest(1, least(5, coalesce(r.importance, 3))),
              case when r.knower_node_ids is null then 'everyone' else 'scoped' end,
              'canon', coalesce(r.cues, '{}'))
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

create or replace function public.fork_room(p_room_id uuid, p_seq bigint)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_room public.rooms%rowtype;
  v_new uuid;
  v_title text;
  v_map jsonb := '{}';  -- 옛 id → 새 id (노드·관계·기억)
  v_id uuid;
  r record;
begin
  v_uid := private.room_owner_check(p_room_id);
  select * into v_room from public.rooms where id = p_room_id;
  if not exists (
    select 1 from public.messages m
     where m.room_id = p_room_id and m.seq = p_seq and m.is_selected and m.deleted_at is null
  ) then
    raise exception '메시지를 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select coalesce(v_room.title, s.title) into v_title from public.stories s where s.id = v_room.story_id;
  v_title := left(coalesce(v_title, '대화'), 45) || ' (분기)';

  insert into public.rooms (owner_id, story_id, persona_id, title, summary, summary_locked, summary_upto_seq,
                            summary_proposal, extracted_upto_seq, next_seq, intro_last_seq, settings, chat_model)
    values (v_uid, v_room.story_id, v_room.persona_id, v_title, v_room.summary, v_room.summary_locked,
            v_room.summary_upto_seq, v_room.summary_proposal, v_room.extracted_upto_seq, p_seq + 1,
            least(v_room.intro_last_seq, p_seq), v_room.settings, v_room.chat_model)
    returning id into v_new;

  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content, whisper_to, is_ooc,
                               present_character_ids, edited_at, flagged, target_chars, style, reply_state, created_at)
    select v_new, m.seq, 0, true, m.role, m.character_id, m.content, m.whisper_to, m.is_ooc,
           m.present_character_ids, m.edited_at, m.flagged, m.target_chars, m.style, m.reply_state, m.created_at
      from public.messages m
     where m.room_id = p_room_id and m.is_selected and m.deleted_at is null and m.seq <= p_seq
     order by m.seq;

  -- 노드(합쳐진 것 제외). 유효한 노드끼리만 이름이 겹치지 않으면 되므로 그대로 복사된다
  for r in select * from public.mem_nodes n where n.room_id = p_room_id and n.status <> 'merged'
            order by n.created_at, n.id loop
    insert into public.mem_nodes (room_id, kind, name, aliases, summary, attributes, character_id, origin, locked,
                                  status, source_seqs, layout, created_at)
      values (v_new, r.kind, r.name, r.aliases, r.summary, r.attributes, r.character_id, r.origin, r.locked,
              r.status, r.source_seqs, r.layout, r.created_at)
      returning id into v_id;
    v_map := v_map || jsonb_build_object(r.id::text, v_id);
  end loop;

  insert into public.room_participants (room_id, character_id, in_scene, talkativeness, node_id)
    select v_new, rp.character_id, rp.in_scene, rp.talkativeness, (v_map ->> rp.node_id::text)::uuid
      from public.room_participants rp where rp.room_id = p_room_id;

  for r in select * from public.mem_edges e where e.room_id = p_room_id
              and v_map ? e.src::text and v_map ? e.dst::text
            order by e.created_at, e.id loop
    insert into public.mem_edges (room_id, src, dst, relation, description, affinity, directed, origin, locked,
                                  status, valid_from_seq, valid_to_seq, source_seqs, created_at)
      values (v_new, (v_map ->> r.src::text)::uuid, (v_map ->> r.dst::text)::uuid, r.relation, r.description,
              r.affinity, r.directed, r.origin, r.locked, r.status, r.valid_from_seq, r.valid_to_seq,
              r.source_seqs, r.created_at)
      returning id into v_id;
    v_map := v_map || jsonb_build_object(r.id::text, v_id);
  end loop;

  for r in select * from public.memories m where m.room_id = p_room_id order by m.created_at, m.id loop
    insert into public.memories (room_id, content, kind, importance, knowledge, story_time, origin, locked, pinned,
                                 status, source_seqs, last_used_at, use_count, cues, created_at)
      values (v_new, r.content, r.kind, r.importance, r.knowledge, r.story_time, r.origin, r.locked, r.pinned,
              r.status, r.source_seqs, r.last_used_at, r.use_count, r.cues, r.created_at)
      returning id into v_id;
    v_map := v_map || jsonb_build_object(r.id::text, v_id);
    insert into public.memory_subjects (memory_id, node_id)
      select v_id, (v_map ->> s.node_id::text)::uuid from public.memory_subjects s
       where s.memory_id = r.id and v_map ? s.node_id::text;
    insert into public.memory_knowers (memory_id, node_id)
      select v_id, (v_map ->> k.node_id::text)::uuid from public.memory_knowers k
       where k.memory_id = r.id and v_map ? k.node_id::text;
  end loop;

  -- 대체 관계(superseded_by)를 새 id로
  update public.mem_edges e set superseded_by = (v_map ->> o.superseded_by::text)::uuid
    from public.mem_edges o
   where e.room_id = v_new and o.room_id = p_room_id and o.superseded_by is not null
     and (v_map ->> o.id::text)::uuid = e.id;
  update public.memories m set superseded_by = (v_map ->> o.superseded_by::text)::uuid
    from public.memories o
   where m.room_id = v_new and o.room_id = p_room_id and o.superseded_by is not null
     and (v_map ->> o.id::text)::uuid = m.id;

  insert into public.room_summaries (room_id, upto_seq, text, created_at)
    select v_new, s.upto_seq, s.text, s.created_at from public.room_summaries s where s.room_id = p_room_id
     order by s.id;

  -- 새 방에서 "S로 되감기"와 같은 정리
  perform private.invalidate_memory_after(v_new, p_seq, 'fork');
  perform private.restore_summary_upto(v_new, p_seq);
  return v_new;
end;
$$;
revoke all on function public.fork_room(uuid, bigint) from public, anon;
grant execute on function public.fork_room(uuid, bigint) to authenticated;
