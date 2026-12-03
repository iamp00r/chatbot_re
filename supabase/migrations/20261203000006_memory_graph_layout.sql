-- M2 묶음 D 그래프 (M2-9, #80)
--
-- 1) mem_nodes.layout 모양 제약: null 또는 {x, y}(숫자, ±100000 안)
-- 2) set_node_layout(방, {노드 id: {x, y} | null}): 그래프에서 끌어 옮긴 위치를 한 번에 저장(null = 자동 배치로 되돌림).
--    위치는 내용이 아니라 잠그지 않고(locked 그대로) 기록(memory_ops)도 남기지 않는다.
--    security invoker — mem_nodes는 방 주인이 RLS로 쓸 수 있다(rooms_own_room 정책). 다른 칸은 건드리지 않는다
-- 3) room_memory_view: 노드에 'layout'을 더함(20261203000003과 나머지는 같다)

-- ───────────── 1) 위치 모양 ─────────────
alter table public.mem_nodes drop constraint if exists mem_nodes_layout_check;
alter table public.mem_nodes add constraint mem_nodes_layout_check check (
  layout is null or (
    jsonb_typeof(layout) = 'object'
    and coalesce(jsonb_typeof(layout -> 'x'), '') = 'number'
    and coalesce(jsonb_typeof(layout -> 'y'), '') = 'number'
    and abs((layout ->> 'x')::numeric) <= 100000 and abs((layout ->> 'y')::numeric) <= 100000
    and layout - 'x' - 'y' = '{}'::jsonb
  )
);

-- ───────────── 2) 위치 저장 ─────────────
create or replace function public.set_node_layout(p_room_id uuid, p_layout jsonb)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count int := 0;
  r record;
begin
  if (select auth.uid()) is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;
  if not exists (select 1 from public.rooms where id = p_room_id) then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;
  if p_layout is null or jsonb_typeof(p_layout) <> 'object' then
    raise exception '위치 값이 올바르지 않아요' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_object_keys(p_layout)) > 300 then
    raise exception '한 번에 300개까지 저장할 수 있어요' using errcode = '22023';
  end if;
  for r in select key, value from jsonb_each(p_layout) loop
    if r.value <> 'null'::jsonb and (
         jsonb_typeof(r.value) <> 'object'
         or coalesce(jsonb_typeof(r.value -> 'x'), '') <> 'number'
         or coalesce(jsonb_typeof(r.value -> 'y'), '') <> 'number') then
      raise exception '위치 값이 올바르지 않아요' using errcode = '22023';
    end if;
    update public.mem_nodes
       set layout = case when r.value = 'null'::jsonb then null
                         else jsonb_build_object('x', round((r.value ->> 'x')::numeric, 1),
                                                 'y', round((r.value ->> 'y')::numeric, 1)) end
     where room_id = p_room_id and id = r.key::uuid;
    if found then v_count := v_count + 1; end if;
  end loop;
  return v_count;
exception
  when invalid_text_representation then
    raise exception '위치 값이 올바르지 않아요' using errcode = '22023';
  when check_violation then
    raise exception '위치가 너무 멀어요' using errcode = '22023';
end;
$$;
revoke all on function public.set_node_layout(uuid, jsonb) from public, anon;
grant execute on function public.set_node_layout(uuid, jsonb) to authenticated;

-- ───────────── 3) 기억 표·그래프 데이터 ─────────────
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
               'layout', n.layout, 'updatedAt', n.updated_at)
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
