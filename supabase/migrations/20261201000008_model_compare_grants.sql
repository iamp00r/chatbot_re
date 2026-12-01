-- M1-13 (#55) 모델 비교 테이블 권한 바로잡기
--
-- 20261201000007은 "고칠 수 있는 칸만" 열려고 grant update (칸…)만 줬지만, Supabase는 public 스키마의 새 테이블에
-- 기본 권한(default privileges)으로 anon·authenticated에게 테이블 전체 권한(UPDATE 포함)을 이미 준다.
-- 테이블 단위 UPDATE가 있으면 칸 단위 grant는 아무것도 막지 못한다(답 내용·후보 모델을 고칠 수 있었다).
-- → 먼저 모두 거두고 필요한 것만 다시 준다. anon(로그인 안 함)에게는 아무 권한도 주지 않는다.

revoke all on public.model_comparisons, public.comparison_turns, public.comparison_replies
  from anon, authenticated;

grant select, insert, delete on public.model_comparisons to authenticated;
grant update (revealed_at) on public.model_comparisons to authenticated;
grant select, insert, delete on public.comparison_turns to authenticated;
grant select, insert on public.comparison_replies to authenticated;
grant update (score_character, score_length, score_immersion, score_speed, note)
  on public.comparison_replies to authenticated;
