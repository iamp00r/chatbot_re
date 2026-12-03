-- M2 묶음 A 검수(#72): 추출은 "확정된" 메시지까지만.
-- 마지막 캐릭터 답은 다시 생성·후보 넘기기로 바뀌기 쉬워, 그 답까지 뽑으면 다시 생성할 때마다
-- 기억이 무효화됐다(검수 방에서 기억 6개 중 2개). 이제 추출 범위는 마지막 사용자 메시지까지이고,
-- 그 뒤의 답은 사용자가 다음 말을 보내 확정한 뒤에 뽑는다.
-- 기억 보기가 "다음 정리까지 남은 메시지"를 같은 기준으로 세도록 confirmedSeq를 더한다(나머지는 그대로).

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
    'confirmedSeq', (select max(m.seq) from public.messages m
                      where m.room_id = r.id and m.is_selected and m.deleted_at is null
                        and m.role = 'user'),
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
