-- M2 묶음 C1 보고 고친다 (#76) — docs/02_기술명세서.md §6.5·§6.7, 개발 일지 docs/작업기록/M2-C1_보고_고친다.md
--  1) private.room_owner_check: 내 방인지(사용자 JWT 필수)
--  2) save_memory_item: 기억 표에서 인물·관계·기억 추가·고치기 → 자동 잠금, memory_ops(actor='user') (M2-6)
--  3) set_memory_item_state: 지우기(무효)·되살리기·잠그기·잠금 풀기 (M2-6, M2-7)
--  4) resolve_memory_proposal: AI 제안 수락(적용)·거절 (M2-7)
--  5) private.invalidate_memory_after: 20261202000004와 같고 — 이번 호출에서 무효화된 것이 대체했던 항목만 되살림
--     (사용자가 지운 항목 때문에 옛 항목이 되살아나지 않게), 사라진 메시지에서 나온 제안은 'reverted'
--  6) fork_room: "여기서 갈라 시작" — 그 지점까지의 대화(고른 답만)·기억·요약을 새 방으로 복사 (M2-15)
--  7) room_memory_view(방, since): 표 화면 데이터 — 지운·대체된 항목, 아는 사람·주제 id, 제안 목록,
--     근거가 사라진 잠긴·직접 항목(§6.5 4단계), 새 항목 강조(M2-10)
-- memory_ops는 사용자에게 읽기 전용(RLS)이라 이 함수들은 security definer로 쓰고 안에서 방 주인을 확인한다.

-- ───────────── 1) 방 주인 확인 ─────────────
create or replace function private.room_owner_check(p_room_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;
  perform 1 from public.rooms r where r.id = p_room_id and r.owner_id = v_uid for update;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;
  return v_uid;
end;
$$;

revoke all on function private.room_owner_check(uuid) from public, anon;
grant execute on function private.room_owner_check(uuid) to authenticated;

-- 입력 오류는 22023 + 화면에 그대로 보여 줄 한국어 문구
create or replace function private.memory_input_error(p_message text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception '%', p_message using errcode = '22023';
end;
$$;

revoke all on function private.memory_input_error(text) from public, anon;
grant execute on function private.memory_input_error(text) to authenticated;

-- ───────────── 2) 추가·고치기 ─────────────
-- p_id가 null이면 추가(origin='user'), 아니면 고치기(주어진 키만). 둘 다 잠긴다(locked) — 이후 자동 추출은 제안만.
-- p_table: 'memories' | 'mem_nodes' | 'mem_edges'
-- memories  : content, kind, importance, knowledge('everyone'|'scoped'), subjects(uuid[]), knowers(uuid[]), pinned, storyTime
-- mem_nodes : name, kind(인물·장소 등 — 캐릭터·나는 못 바꿈), aliases(text[]), summary, attributes({키: 값})
-- mem_edges : src, dst(추가할 때만), relation, description, affinity(-100~100|null, "나 → 누구"는 늘 null)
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
      if v_kind is null or v_kind not in ('fact','event','promise','secret','preference','status') then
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

-- ───────────── 3) 지우기·되살리기·잠그기·잠금 풀기 ─────────────
-- delete : active → invalidated("휴지통", 실제 삭제 없음). 인물을 지우면 그 인물의 유효한 관계도 함께 지운다.
--          캐릭터·나는 지울 수 없다.
-- restore: invalidated → active(같은 이름·같은 방향 관계가 이미 있으면 안 됨)
-- lock / unlock: 잠그면 자동 추출은 제안만, 풀면 다시 AI가 고칠 수 있다
create or replace function public.set_memory_item_state(p_room_id uuid, p_table text, p_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_locked boolean;
  v_kind text;
  v_src uuid;
  v_dst uuid;
begin
  perform private.room_owner_check(p_room_id);
  if p_table not in ('memories','mem_nodes','mem_edges')
     or p_action not in ('delete','restore','lock','unlock') then
    perform private.memory_input_error('잘못된 요청이에요');
  end if;

  if p_table = 'memories' then
    select status, locked into v_status, v_locked from public.memories
     where id = p_id and room_id = p_room_id for update;
  elsif p_table = 'mem_nodes' then
    select status, locked, kind into v_status, v_locked, v_kind from public.mem_nodes
     where id = p_id and room_id = p_room_id for update;
  else
    select status, locked, src, dst into v_status, v_locked, v_src, v_dst from public.mem_edges
     where id = p_id and room_id = p_room_id for update;
  end if;
  if v_status is null then
    perform private.memory_input_error('항목을 찾을 수 없어요');
  end if;

  if p_action = 'delete' then
    if v_status <> 'active' then perform private.memory_input_error('이미 지운 항목이에요'); end if;
    if v_kind in ('character','user') then
      perform private.memory_input_error('캐릭터와 나는 지울 수 없어요');
    end if;
    execute format('update public.%I set status = ''invalidated'' where id = $1', p_table) using p_id;
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      values (p_room_id, 'user', 'user_delete', p_table, p_id,
              jsonb_build_object('status', v_status), jsonb_build_object('status', 'invalidated'));
    if p_table = 'mem_nodes' then
      with t as (
        update public.mem_edges set status = 'invalidated'
         where room_id = p_room_id and status = 'active' and (src = p_id or dst = p_id)
        returning id
      )
      insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
        select p_room_id, 'user', 'user_delete', 'mem_edges', t.id,
               jsonb_build_object('status', 'active'),
               jsonb_build_object('status', 'invalidated', 'reason', 'node_deleted')
          from t;
    end if;

  elsif p_action = 'restore' then
    if v_status <> 'invalidated' then perform private.memory_input_error('지운 항목만 되살릴 수 있어요'); end if;
    if p_table = 'mem_edges' then
      if exists (select 1 from public.mem_nodes n
                  where n.id in (v_src, v_dst) and n.status <> 'active') then
        perform private.memory_input_error('관계의 인물이 지워져 있어요. 인물을 먼저 되살리세요');
      end if;
      if exists (select 1 from public.mem_edges e
                  where e.room_id = p_room_id and e.src = v_src and e.dst = v_dst and e.status = 'active') then
        perform private.memory_input_error('같은 방향의 관계가 이미 있어요');
      end if;
    end if;
    begin
      execute format('update public.%I set status = ''active'' where id = $1', p_table) using p_id;
    exception when unique_violation then
      perform private.memory_input_error('같은 이름이 이미 있어요');
    end;
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      values (p_room_id, 'user', 'user_restore', p_table, p_id,
              jsonb_build_object('status', 'invalidated'), jsonb_build_object('status', 'active'));

  else
    execute format('update public.%I set locked = $2 where id = $1', p_table) using p_id, p_action = 'lock';
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      values (p_room_id, 'user', 'user_' || p_action, p_table, p_id,
              jsonb_build_object('locked', v_locked), jsonb_build_object('locked', p_action = 'lock'));
  end if;
end;
$$;

revoke all on function public.set_memory_item_state(uuid, text, uuid, text) from public, anon;
grant execute on function public.set_memory_item_state(uuid, text, uuid, text) to authenticated;

-- ───────────── 4) AI 제안 수락·거절 ─────────────
-- 제안(memory_ops.status='proposed')은 잠긴 항목을 AI가 바꾸려 할 때 생긴다(plan.ts). 제안의 after 모양:
--   update_node   : {summary?, attributes, addAliases}
--   update_edge   : {relation, description, affinity, sourceSeqs}
--   replace_memory: {content, kind, importance, sourceSeqs}
--   invalidate    : {reason}
-- 수락하면 그 자리에서 고친다(잠금은 유지 — 사용자가 고른 값이므로). 제안 행은 'applied'/'rejected'로 바뀌고,
-- 수락은 actor='user' op='accept_proposal' 행을 따로 남긴다. 대상이 이미 지워졌으면 수락할 수 없다.
create or replace function public.resolve_memory_proposal(p_room_id uuid, p_op_id bigint, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op public.memory_ops%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_a jsonb;
  v_seqs bigint[];
begin
  perform private.room_owner_check(p_room_id);
  select * into v_op from public.memory_ops o
   where o.id = p_op_id and o.room_id = p_room_id and o.status = 'proposed' for update;
  if not found then
    perform private.memory_input_error('이미 처리했거나 없는 제안이에요');
  end if;

  if not p_accept then
    update public.memory_ops set status = 'rejected' where id = p_op_id;
    return;
  end if;

  v_a := coalesce(v_op.after, '{}');
  v_seqs := array(select x::bigint from jsonb_array_elements_text(coalesce(v_a -> 'sourceSeqs', '[]')) x);

  if v_op.target_table = 'mem_nodes' and v_op.op = 'update_node' then
    select to_jsonb(n) into v_before from public.mem_nodes n
     where n.id = v_op.target_id and n.room_id = p_room_id and n.status = 'active' for update;
    if v_before is null then perform private.memory_input_error('대상이 지워져 있어 적용할 수 없어요'); end if;
    update public.mem_nodes n
       set summary = coalesce(nullif(v_a ->> 'summary', ''), n.summary),
           attributes = n.attributes || coalesce(v_a -> 'attributes', '{}'),
           aliases = array(select distinct x from unnest(
                       n.aliases || array(select jsonb_array_elements_text(coalesce(v_a -> 'addAliases', '[]')))) x
                     limit 10)
     where n.id = v_op.target_id
    returning to_jsonb(n) into v_after;

  elsif v_op.target_table = 'mem_edges' and v_op.op = 'update_edge' then
    select to_jsonb(e) into v_before from public.mem_edges e
     where e.id = v_op.target_id and e.room_id = p_room_id and e.status = 'active' for update;
    if v_before is null then perform private.memory_input_error('대상이 지워져 있어 적용할 수 없어요'); end if;
    update public.mem_edges e
       set relation = coalesce(nullif(left(v_a ->> 'relation', 30), ''), e.relation),
           description = coalesce(left(v_a ->> 'description', 150), e.description),
           affinity = case when (select s.kind from public.mem_nodes s where s.id = e.src) = 'user' then null
                           when v_a ? 'affinity' then greatest(-100, least(100, (v_a ->> 'affinity')::int))
                           else e.affinity end,
           source_seqs = array(select distinct s from unnest(e.source_seqs || v_seqs) s order by s)
     where e.id = v_op.target_id
    returning to_jsonb(e) into v_after;

  elsif v_op.target_table = 'memories' and v_op.op = 'replace_memory' then
    select to_jsonb(m) into v_before from public.memories m
     where m.id = v_op.target_id and m.room_id = p_room_id and m.status = 'active' for update;
    if v_before is null then perform private.memory_input_error('대상이 지워져 있어 적용할 수 없어요'); end if;
    update public.memories m
       set content = coalesce(nullif(left(v_a ->> 'content', 300), ''), m.content),
           kind = case when v_a ->> 'kind' in ('fact','event','promise','secret','preference','status')
                       then v_a ->> 'kind' else m.kind end,
           importance = greatest(1, least(5, coalesce((v_a ->> 'importance')::int, m.importance))),
           source_seqs = array(select distinct s from unnest(m.source_seqs || v_seqs) s order by s)
     where m.id = v_op.target_id
    returning to_jsonb(m) into v_after;

  elsif v_op.op = 'invalidate' and v_op.target_table in ('memories','mem_edges') then
    perform public.set_memory_item_state(p_room_id, v_op.target_table, v_op.target_id, 'delete');
    v_before := jsonb_build_object('status', 'active');
    v_after := jsonb_build_object('status', 'invalidated', 'reason', v_a ->> 'reason');

  else
    perform private.memory_input_error('알 수 없는 제안이에요');
  end if;

  update public.memory_ops set status = 'applied' where id = p_op_id;
  insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
    values (p_room_id, 'user', 'accept_proposal', v_op.target_table, v_op.target_id, v_before,
            coalesce(v_after, '{}') || jsonb_build_object('proposalId', p_op_id));
end;
$$;

revoke all on function public.resolve_memory_proposal(uuid, bigint, boolean) from public, anon;
grant execute on function public.resolve_memory_proposal(uuid, bigint, boolean) to authenticated;

-- ───────────── 5) 기억 무효화 (20261202000004와 같고 두 가지를 고침) ─────────────
--  · 6단계 되살리기: "이번 호출에서 무효화된 항목"이 대체했던 것만 되살린다.
--    전에는 무효인 항목이 대체했던 것을 모두 되살려, 사용자가 지운(무효) 기억 때문에 옛 기억이 되감기마다 살아났다.
--  · 사라진 메시지에서 나온 AI 제안(작업 구간이 S 뒤)은 'reverted'
create or replace function private.invalidate_memory_after(p_room_id uuid, p_seq bigint, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_owner uuid;
  v_mem_ids uuid[];
  v_edge_ids uuid[];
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
    returning id
  ), o as (
    insert into public.memory_ops (room_id, actor, op, target_table, target_id, before, after)
      select p_room_id, 'system', 'invalidate', 'memories', t.id, null,
             jsonb_build_object('status', 'invalidated', 'reason', p_reason, 'after_seq', p_seq)
        from t
    returning target_id
  ) select coalesce(array_agg(target_id), '{}') into v_mem_ids from o;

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
    returning target_id
  ) select coalesce(array_agg(target_id), '{}') into v_edge_ids from o;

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

  -- 6. 이번에 무효화된 항목이 대체했던 옛 항목을 되살린다
  with t as (
    update public.memories m set status = 'active', superseded_by = null
     where m.room_id = p_room_id and m.status = 'superseded' and m.superseded_by = any(v_mem_ids)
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
     where e.room_id = p_room_id and e.status = 'superseded' and e.superseded_by = any(v_edge_ids)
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

  -- 사라진 메시지에서 나온 AI 제안은 거둔다
  update public.memory_ops o set status = 'reverted'
   where o.room_id = p_room_id and o.status = 'proposed'
     and exists (select 1 from public.memory_jobs j where j.id = o.job_id and j.from_seq > p_seq);

  -- 5. 추출 위치를 S 이하로, 7. 진행 중인 추출은 취소(끝나도 적용 단계에서 버려진다)
  update public.rooms
     set extracted_upto_seq = least(coalesce(extracted_upto_seq, 0), p_seq)
   where id = p_room_id;
  update public.memory_jobs
     set status = 'canceled', error = 'canceled: ' || p_reason, locked_until = null
   where room_id = p_room_id and kind = 'extract' and status in ('queued','running');

  return jsonb_build_object('memories', cardinality(v_mem_ids), 'edges', cardinality(v_edge_ids),
                            'nodes', v_node, 'restored', v_restored);
end;
$$;

revoke all on function private.invalidate_memory_after(uuid, bigint, text) from public, anon;
grant execute on function private.invalidate_memory_after(uuid, bigint, text) to authenticated;

-- ───────────── 6) 여기서 갈라 시작 (M2-15) ─────────────
-- 원래 방은 그대로 두고, seq S까지의 대화(고른 답만, seq 그대로)와 기억 전부(상태·잠금 그대로)·요약 스냅샷을
-- 새 방으로 복사한 뒤, 새 방에서 "S로 되감기"와 같은 정리를 한다(invalidate_memory_after + restore_summary_upto).
-- → 근거가 S 이하인 기억, 고친·잠긴·직접 만든 항목이 남고, S 뒤에 대체된 옛 기억은 되살아난다.
-- seq를 그대로 두므로 기억의 근거(source_seqs)가 새 방에서도 같은 메시지를 가리킨다.
-- 복사하지 않는 것: 다시 생성 후보, memory_ops(기록), 작업 큐, 생성 로그(프롬프트 보기), 반응 기록.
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
                               present_character_ids, edited_at, flagged, target_chars, style, created_at)
    select v_new, m.seq, 0, true, m.role, m.character_id, m.content, m.whisper_to, m.is_ooc,
           m.present_character_ids, m.edited_at, m.flagged, m.target_chars, m.style, m.created_at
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
                                 status, source_seqs, last_used_at, use_count, created_at)
      values (v_new, r.content, r.kind, r.importance, r.knowledge, r.story_time, r.origin, r.locked, r.pinned,
              r.status, r.source_seqs, r.last_used_at, r.use_count, r.created_at)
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

-- ───────────── 7) 기억 표 데이터 ─────────────
-- 20261203000002와 같은 바탕에, 표에 필요한 것을 더한다: 지운·대체된 항목(상태), 노드 id(주제·아는 사람),
-- 고정(pinned), 근거가 사라진 잠긴·직접 항목(sourceGone), AI 제안 목록, 마지막 기록 번호(latestOpId),
-- p_since 뒤에 자동 추출이 만든·바꾼 항목(highlightIds, 새 기억 알림을 누르면 강조)
drop function if exists public.room_memory_view(uuid);
create or replace function public.room_memory_view(p_room_id uuid, p_since bigint default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with live as (
    select m.seq from public.messages m
     where m.room_id = p_room_id and m.is_selected and m.deleted_at is null
  )
  select jsonb_build_object(
    'extractedUptoSeq', r.extracted_upto_seq,
    'lastSeq', (select max(seq) from live),
    'confirmedSeq', (select max(m.seq) from public.messages m
                      where m.room_id = r.id and m.is_selected and m.deleted_at is null
                        and m.role = 'user'),
    'summary', coalesce(r.summary, ''),
    'summaryLocked', coalesce(r.summary_locked, false),
    'summaryProposal', r.summary_proposal,
    'summaryUptoSeq', coalesce(r.summary_upto_seq, 0),
    'nodes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', n.id, 'kind', n.kind, 'name', n.name, 'aliases', n.aliases,
               'summary', n.summary, 'attributes', n.attributes, 'origin', n.origin,
               'locked', n.locked, 'status', n.status, 'sourceSeqs', n.source_seqs,
               'sourceGone', (n.locked or n.origin = 'user') and cardinality(n.source_seqs) > 0
                             and not exists (select 1 from live where live.seq = any(n.source_seqs)),
               'updatedAt', n.updated_at)
             order by case n.status when 'active' then 0 else 1 end,
                      case n.kind when 'character' then 0 when 'user' then 1 else 2 end, n.created_at, n.name)
        from public.mem_nodes n where n.room_id = r.id and n.status in ('active','invalidated')), '[]'),
    'edges', coalesce((
      select jsonb_agg(x.j order by x.ord, x.created_at desc)
        from (
          select jsonb_build_object(
                   'id', e.id, 'src', e.src, 'dst', e.dst, 'srcName', s.name, 'dstName', d.name,
                   'srcKind', s.kind,
                   'relation', e.relation, 'description', e.description, 'affinity', e.affinity,
                   'origin', e.origin, 'locked', e.locked, 'status', e.status, 'sourceSeqs', e.source_seqs,
                   'sourceGone', (e.locked or e.origin = 'user') and cardinality(e.source_seqs) > 0
                                 and not exists (select 1 from live where live.seq = any(e.source_seqs)),
                   'updatedAt', e.updated_at) as j,
                 case e.status when 'active' then 0 when 'invalidated' then 1 else 2 end as ord,
                 e.created_at
            from public.mem_edges e
            join public.mem_nodes s on s.id = e.src
            join public.mem_nodes d on d.id = e.dst
           where e.room_id = r.id
           order by case e.status when 'active' then 0 when 'invalidated' then 1 else 2 end, e.created_at desc
           limit 300
        ) x), '[]'),
    'memories', coalesce((
      select jsonb_agg(x.j order by x.ord, x.created_at desc)
        from (
          select jsonb_build_object(
                   'id', m.id, 'content', m.content, 'kind', m.kind, 'importance', m.importance,
                   'knowledge', m.knowledge, 'storyTime', m.story_time, 'origin', m.origin,
                   'locked', m.locked, 'pinned', m.pinned, 'status', m.status, 'sourceSeqs', m.source_seqs,
                   'sourceGone', (m.locked or m.origin = 'user') and cardinality(m.source_seqs) > 0
                                 and not exists (select 1 from live where live.seq = any(m.source_seqs)),
                   'subjects', coalesce((select jsonb_agg(ms.node_id) from public.memory_subjects ms
                                          where ms.memory_id = m.id), '[]'),
                   'knowers', coalesce((select jsonb_agg(mk.node_id) from public.memory_knowers mk
                                         where mk.memory_id = m.id), '[]'),
                   'updatedAt', m.updated_at) as j,
                 case m.status when 'active' then 0 when 'invalidated' then 1 else 2 end as ord,
                 m.created_at
            from public.memories m
           where m.room_id = r.id
           order by case m.status when 'active' then 0 when 'invalidated' then 1 else 2 end, m.created_at desc
           limit 300
        ) x), '[]'),
    'proposals', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', o.id, 'op', o.op, 'table', o.target_table, 'targetId', o.target_id,
               'after', o.after, 'createdAt', o.created_at) order by o.id)
        from public.memory_ops o where o.room_id = r.id and o.status = 'proposed'), '[]'),
    'latestOpId', (select coalesce(max(o.id), 0) from public.memory_ops o where o.room_id = r.id),
    'highlightIds', case when p_since is null then '[]'::jsonb else coalesce((
      select jsonb_agg(distinct o.target_id) from public.memory_ops o
       where o.room_id = r.id and o.id > p_since and o.actor = 'auto'), '[]') end,
    'lastJob', (
      select jsonb_build_object('status', j.status, 'fromSeq', j.from_seq, 'toSeq', j.to_seq,
                                'attempts', j.attempts, 'error', j.error, 'createdAt', j.created_at)
        from public.memory_jobs j where j.room_id = r.id and j.kind = 'extract'
       order by j.created_at desc limit 1),
    'lastSummaryJob', (
      select jsonb_build_object('status', j.status, 'fromSeq', j.from_seq, 'toSeq', j.to_seq,
                                'attempts', j.attempts, 'error', j.error, 'createdAt', j.created_at)
        from public.memory_jobs j where j.room_id = r.id and j.kind = 'summarize'
       order by j.created_at desc limit 1)
  )
  from public.rooms r
  where r.id = p_room_id;
$$;

revoke all on function public.room_memory_view(uuid, bigint) from public, anon;
grant execute on function public.room_memory_view(uuid, bigint) to authenticated;
