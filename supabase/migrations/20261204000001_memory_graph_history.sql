-- M2 묶음 D 그래프 보강 (M2-9, #80, 2026-12-04 검수 중 결정)
--
-- room_memory_view의 관계(edges)에 변화 이력용 칸을 더한다: supersededBy·validFromSeq·validToSeq.
-- 그래프 패널이 "경계 −10 (1~3번 메시지) → 단골 손님 +30 (3번 메시지부터)"처럼 대체 사슬을 보여 준다.
-- 나머지는 20261203000006과 같다(테이블·데이터는 바꾸지 않는다).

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
                   'supersededBy', e.superseded_by, 'validFromSeq', e.valid_from_seq,
                   'validToSeq', e.valid_to_seq,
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
