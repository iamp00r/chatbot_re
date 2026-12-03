-- M2 묶음 B 기억을 쓴다 (#74): 줄거리 요약(M2-4) · 검색·주입(M2-5) · 이번 답에 쓰인 기억(M2-11)
--  1) rooms.summary_proposal — 요약이 잠겼을 때 AI 요약은 여기에만(제안). 요약·제안 800자 제한
--  2) private.restore_summary_upto — 되감기 때 요약을 S 이하 스냅샷으로 되돌림(명세 §6.5 5단계)
--  3) rewind_room — 20261202000004와 같고 요약 되돌리기를 더함
--  4) set_room_summary / unlock_room_summary — 사용자가 줄거리를 고치면 잠금, 잠금을 풀면 제안을 적용
--  5) room_memory_for_prompt — 채팅 한 턴의 검색 재료(화자가 아는 기억만, 관계, 인물, 줄거리) 한 번에
--  6) room_memory_view — 20261203000001과 같고 줄거리·요약 작업 상태를 더함
-- 요약 작업(memory_jobs kind='summarize')·스냅샷(room_summaries) 쓰기는 서버(Drizzle)가 한다.

-- ───────────── 1) 요약 제안 칸, 길이 ─────────────
alter table public.rooms add column if not exists summary_proposal text;

alter table public.rooms drop constraint if exists rooms_summary_len;
alter table public.rooms add constraint rooms_summary_len
  check (char_length(coalesce(summary, '')) <= 800 and char_length(coalesce(summary_proposal, '')) <= 800);

-- ───────────── 2) 요약 되돌리기 ─────────────
-- 요약이 S 뒤의 메시지까지 반영했다면: S 이하의 가장 최근 스냅샷으로(없으면 빈 요약) 되돌리고,
-- S 뒤 스냅샷은 지우고, 진행 중인 요약 작업은 취소한다. 잠긴 요약은 그대로 두고 제안만 되돌린다.
create or replace function private.restore_summary_upto(p_room_id uuid, p_seq bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_owner uuid;
  v_locked boolean;
  v_snap record;
begin
  select owner_id, coalesce(summary_locked, false) into v_owner, v_locked
    from public.rooms where id = p_room_id for update;
  if not found or (v_uid is not null and v_owner <> v_uid) then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  update public.memory_jobs
     set status = 'canceled', error = 'canceled: rewind', locked_until = null
   where room_id = p_room_id and kind = 'summarize' and status in ('queued','running');

  if not exists (select 1 from public.room_summaries s where s.room_id = p_room_id and s.upto_seq > p_seq) then
    update public.rooms set summary_upto_seq = least(coalesce(summary_upto_seq, 0), p_seq)
     where id = p_room_id;
    return;
  end if;

  delete from public.room_summaries where room_id = p_room_id and upto_seq > p_seq;
  select s.upto_seq, s.text into v_snap
    from public.room_summaries s
   where s.room_id = p_room_id
   order by s.upto_seq desc, s.id desc
   limit 1;

  if v_locked then
    update public.rooms
       set summary_proposal = case when v_snap.upto_seq is null then null else v_snap.text end,
           summary_upto_seq = coalesce(v_snap.upto_seq, 0)
     where id = p_room_id;
  else
    update public.rooms
       set summary = coalesce(v_snap.text, ''),
           summary_proposal = null,
           summary_upto_seq = coalesce(v_snap.upto_seq, 0)
     where id = p_room_id;
  end if;
end;
$$;

revoke all on function private.restore_summary_upto(uuid, bigint) from public, anon;
grant execute on function private.restore_summary_upto(uuid, bigint) to authenticated;

-- ───────────── 3) rewind_room: 요약 되돌리기를 더한다 ─────────────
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
     set extracted_upto_seq = least(coalesce(extracted_upto_seq, 0), p_seq)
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

  -- 지운 메시지에서 생긴 자동 기억 무효화(M2-8), 그 메시지를 반영한 요약 되돌리기(M2-4)
  perform private.invalidate_memory_after(p_room_id, p_seq, 'rewind');
  perform private.restore_summary_upto(p_room_id, p_seq);

  if v_count > 0 then
    insert into public.feedback_events (owner_id, room_id, seq, kind, detail)
    values (v_uid, p_room_id, p_seq, 'rewind', jsonb_build_object('removed', v_count));
  end if;
  return v_count;
end;
$$;

revoke all on function public.rewind_room(uuid, bigint) from public, anon;
grant execute on function public.rewind_room(uuid, bigint) to authenticated;

-- ───────────── 4) 사용자가 줄거리를 고친다 ─────────────
-- 고치면 잠긴다(명세 §6.6·6.7). 잠긴 동안 AI 요약은 summary_proposal에만 쌓인다.
create or replace function public.set_room_summary(p_room_id uuid, p_text text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_text text := btrim(replace(coalesce(p_text, ''), E'\r', ''));
begin
  if (select auth.uid()) is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;
  if char_length(v_text) > 800 then
    raise exception '줄거리는 800자까지입니다' using errcode = '22001';
  end if;
  update public.rooms
     set summary = v_text, summary_locked = true, summary_proposal = null
   where id = p_room_id and owner_id = (select auth.uid());
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.set_room_summary(uuid, text) from public, anon;
grant execute on function public.set_room_summary(uuid, text) to authenticated;

-- 잠금 풀기: 쌓인 AI 제안이 있으면 그것으로 바꾸고, 다음 요약부터 AI가 다시 고친다
create or replace function public.unlock_room_summary(p_room_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;
  update public.rooms
     set summary = coalesce(summary_proposal, summary), summary_proposal = null, summary_locked = false
   where id = p_room_id and owner_id = (select auth.uid());
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.unlock_room_summary(uuid) from public, anon;
grant execute on function public.unlock_room_summary(uuid) to authenticated;

-- ───────────── 5) 검색 재료 (명세 §6.3) ─────────────
-- 채팅 한 턴에 한 번. 화자 캐릭터의 노드, 사용자 노드, 활성 인물·관계 전부, "화자가 아는" 활성 기억 전부,
-- 줄거리. 점수 계산·예산은 서버 코드(src/lib/memory/retrieve.ts)가 한다. security invoker → 내 방만(RLS).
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
               'pinned', m.pinned, 'storyTime', m.story_time, 'sourceSeqs', m.source_seqs,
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

-- ───────────── 6) 기억 보기: 줄거리를 더한다 ─────────────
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
    'summary', coalesce(r.summary, ''),
    'summaryLocked', coalesce(r.summary_locked, false),
    'summaryProposal', r.summary_proposal,
    'summaryUptoSeq', coalesce(r.summary_upto_seq, 0),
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

revoke all on function public.room_memory_view(uuid) from public, anon;
grant execute on function public.room_memory_view(uuid) to authenticated;

-- ───────────── 7) 이번 답에 쓰인 기억 (M2-11) ─────────────
-- 프롬프트 대화 상자가 generation_logs의 injected_memory_ids·injected_edge_ids로 부른다. 지금 상태(무효화됐는지)도 함께.
-- 넣은 순서(점수순) 그대로. security invoker → 내 방 것만(RLS)
create or replace function public.memory_items(p_room_id uuid, p_memory_ids uuid[], p_edge_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'memories', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id, 'content', m.content, 'kind', m.kind, 'importance', m.importance,
               'storyTime', m.story_time, 'status', m.status, 'locked', m.locked) order by x.ord)
        from unnest(coalesce(p_memory_ids, '{}')) with ordinality as x(id, ord)
        join public.memories m on m.id = x.id and m.room_id = p_room_id), '[]'),
    'edges', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'srcName', s.name, 'dstName', d.name, 'relation', e.relation,
               'description', e.description, 'affinity', e.affinity, 'status', e.status,
               'locked', e.locked) order by x.ord)
        from unnest(coalesce(p_edge_ids, '{}')) with ordinality as x(id, ord)
        join public.mem_edges e on e.id = x.id and e.room_id = p_room_id
        join public.mem_nodes s on s.id = e.src
        join public.mem_nodes d on d.id = e.dst), '[]')
  );
$$;

revoke all on function public.memory_items(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.memory_items(uuid, uuid[], uuid[]) to authenticated;
