-- 札幌の口コミのお願い（review_req）2026-12-06
-- 設計: docs/設計_口コミ依頼ボタン_2026-12-06.md ／ 台帳 ORG-20261206-205603-994 ／ omni-review 12/6 条件付き
-- 実行は Management API で1回。①〜④は1トランザクション。⑤ cron は EF デプロイ後。ON（review_enabled）はオーナー指示まで入れない。

begin;

-- ① ON/OFF と「この時刻より後の完了だけ」（既定 OFF）
alter table public.spk_line_config add column if not exists review_enabled boolean not null default false;
alter table public.spk_line_config add column if not exists review_since timestamptz;

-- ② 送った印（主キー＝予約番号＝1予約1回。service_role だけ）
create table if not exists public.spk_review_sends (
  resv_no text primary key,
  claimed_at timestamptz not null default now(),
  done_at timestamptz,
  result text
);
alter table public.spk_review_sends enable row level security;
revoke all on public.spk_review_sends from public, anon, authenticated;
grant select, insert, update on public.spk_review_sends to service_role;

-- ③ 送る相手の候補（DB 側で絞る＝1000行上限に当たらない。service_role だけ）
create or replace function public.spk_review_candidates(p_limit int default 20)
returns table(resv_no text, cust_name text, done_at timestamptz)
language sql stable security definer set search_path to 'public' as $$
  with cfg as (select review_enabled, review_since from spk_line_config where id = 1),
  ev as (
    select a.row_id, a.changed_at, (a.diff->'done'->>'new') as new_done, a.actor
    from audit_log a, cfg
    where cfg.review_enabled is true and cfg.review_since is not null
      and a.tbl = 'tasks' and a.op = 'UPDATE' and a.row_id like 'c-%'
      and a.diff ? 'done'
      and a.changed_at >= greatest(cfg.review_since, now() - interval '3 hours')
  ),
  last_ev as (
    select distinct on (row_id) row_id, changed_at, new_done, actor from ev order by row_id, changed_at desc
  )
  select r.id, trim(r.name), l.changed_at
  from last_ev l
  join tasks t on t._id = l.row_id
  join reservations r on r.id = t.reservation_id
  where l.new_done = 'true' and l.actor in ('staff', 'system')
    and l.changed_at <= now() - interval '30 minutes'
    and t.type = 'COL' and coalesce(t.deleted, false) = false and t.done is true
    and coalesce(r.ota, '') not in ('KEYDROP', 'direct')
    and lower(coalesce(r.status, '')) not like '%cancel%' and coalesce(r.status, '') not like '%キャンセル%'
    and r.return_date in (to_char((now() at time zone 'Asia/Tokyo')::date, 'YYYY-MM-DD'), to_char((now() at time zone 'Asia/Tokyo')::date - 1, 'YYYY-MM-DD'))
    and coalesce(trim(r.name), '') <> ''
    and not exists (select 1 from spk_review_sends s where s.resv_no = r.id)
    and not exists (select 1 from spk_line_sends x where x.resv_no = r.id and x.action = 'review_req')
  order by l.changed_at
  limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;
revoke all on function public.spk_review_candidates(int) from public, anon, authenticated;
grant execute on function public.spk_review_candidates(int) to service_role;

-- ④ メールの件名・本文（同じ引数のまま CREATE OR REPLACE＝権限は変わらない。差替前の定義は rv/fn_def.sql＝戻し用）
CREATE OR REPLACE FUNCTION public.hdm_enqueue_guest_mail(p_store text, p_resv text, p_action text, p_body text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_ota text; v_status text; em text; tok text; enabled boolean; test_to text; subj text; url text; shop text; body text; pb text;
begin
  if p_store = 'spk' then
    select mail, mypage_token::text, ota, status into em, tok, v_ota, v_status from reservations where id = p_resv;
    select mail_fallback_enabled, mail_test_to into enabled, test_to from spk_line_config limit 1;
    url := case when tok is null then '' else 'https://nosh2318.github.io/spk-task/my.html?t=' || tok || '&via=mail' end;
    shop := 'HANDYMAN RENTCAR 札幌';
  elsif p_store = 'nha' then
    select mail, mypage_token::text, ota into em, tok, v_ota from nha_reservations where id = p_resv;
    select mail_fallback_enabled, mail_test_to into enabled, test_to from nha_line_config limit 1;
    url := case when tok is null then '' else 'https://nosh2318.github.io/naha-project/my-nha.html?t=' || tok || '&via=mail' end;
    shop := 'HANDYMAN RENTCAR 那覇空港店';
  else
    return 'bad_store';
  end if;
  if coalesce(trim(p_body), '') = '' then return 'empty'; end if;
  -- 2026-12-06 札幌の口コミのお願い（review_req）：札幌だけ・KEYDROP/直接予約/キャンセルは積まない（設計_口コミ依頼ボタン_2026-12-06）
  if p_action = 'review_req' then
    if p_store <> 'spk' then return 'bad_action'; end if;
    if coalesce(v_ota, '') in ('KEYDROP', 'direct') then return 'excluded'; end if;
    if lower(coalesce(v_status, '')) like '%cancel%' or coalesce(v_status, '') like '%キャンセル%' then return 'cancelled'; end if;
  end if;
  subj := case p_action
    when 'depart_mypage' then 'お届けに出発しました'
    when 'mypage_depart' then 'お届けに出発しました'
    when 'arrival' then 'スタッフが到着しました'
    when 'del_delay' then 'お届けが遅れています'
    when 'advance_park' then 'お車の場所と鍵のご案内'
    when 'advance_park_place' then 'お車の場所と鍵のご案内'
    when 'collect_mypage' then '回収に向かっています'
    when 'mypage_collect' then '回収に向かっています'
    when 'col_delay' then '回収が遅れています'
    when 'col_arrival' then '回収スタッフが到着しました'
    when 'pu_at_stop' then '送迎スタッフが乗り場に到着しました'
    when 'pu_depart' then '送迎車が乗り場へ出発しました'
    when 'pu_jam' then '送迎車が遅れています'
    when 'bd_at_airport' then 'ご利用ありがとうございました'
    -- 2026-11-15 定刻出発（合流できなかった・戻らなかったお客様へ）
    when 'pu_left' then '送迎車は定刻で出発しました'
    when 'bd_left' then '送迎車は定刻で出発しました'
    when 'dropoff' then '乗り捨てのお願い'
    when 'time_adjust' then 'お届け時間のご相談'
    -- 2026-11-08 LINEがない人にも届ける（全店点検⑦）
    when 'license_auto_d1' then '運転免許証のご登録のお願い'
    when 'license_auto_d2' then '運転免許証のご登録のお願い'
    when 'license_auto_d3' then '運転免許証のご登録のお願い'
    when 'mypage_decision' then 'ご依頼の結果のお知らせ'
    when 'mypage_reconcile' then 'ご予約内容を更新しました'
    -- 2026-11-09 「スタッフに聞く」の返信のお知らせ
    when 'mypage_chat_reply' then 'スタッフからお返事が届きました'
    -- 2026-11-12 当日の場所未登録（place_missing_today 9:00）
    when 'mypage_place_urgent' then '本日の場所が未登録です'
    -- 2026-11-14 オムニの「準備が足りない」お願い（社員が承認して送る）
    when 'mypage_prep' then 'ご出発前のご準備のお願い'
    -- 2026-12-06 札幌の口コミのお願い
    when 'review_req' then 'ご利用ありがとうございました'
    else null end;
  if subj is null then return 'bad_action'; end if;
  subj := '【HANDYMAN】' || subj;
  -- 2026-11-09 本文にマイページのURLが入っているとき（返信のお知らせ）は下にもう一度付けない
  pb := replace(p_body, '&via=line', '&via=mail');
  -- 2026-11-08 電話番号は載せない（お客様に電話を求めない方針）
  body := pb || E'\n\n――――――――\n' ||
          case when url <> '' and (p_action not in ('mypage_chat_reply', 'mypage_place_urgent', 'mypage_prep') or position('github.io' in pb) = 0) then E'最新の状況はマイページでご確認いただけます。\n' || url || E'\n\n' else '' end ||
          shop || E'\n※このメールは送信専用です。ご質問はマイページの「聞く」からどうぞ。';
  -- 2026-12-06 口コミのお願いはテンプレートそのまま（下に何も付けない・オーナー「テンプレ正確に送信してね」）
  if p_action = 'review_req' then body := p_body; end if;
  if coalesce(enabled, false) then
    if em is null or em not like '%@%' then
      -- 2026-12-06 口コミのお願いは楽天の画面からは送らない（件名が本文に付き一字一句にならない・omni-review 12/6）
      if p_action = 'review_req' then return 'no_email'; end if;
      -- 2026-11-09 楽天はメールがこちらに来ない → 楽天の画面から送る（Mac mini が rax_outbox を送る）
      if coalesce(v_ota, '') = 'R' then
        insert into rax_outbox(store, resv_no, kind, subject, body) values (p_store, p_resv, p_action, subj, body);
        return 'rakuten';
      end if;
      return 'no_email';
    end if;
    insert into hdm_notifications(store, resv_no, action, to_email, subject, body, is_test)
      values (p_store, p_resv, p_action, em, subj, body, false);
    return 'ok';
  end if;
  if coalesce(test_to, '') like '%@%' then
    insert into hdm_notifications(store, resv_no, action, to_email, subject, body, is_test)
      values (p_store, p_resv, p_action, test_to, '[TEST] ' || subj, body, true);
    return 'test';
  end if;
  return 'off';
end $function$

;

commit;

-- ⑤ cron（EF デプロイ後に実行。既存の型：private.cron_jobs に1行＋cron.schedule。鍵は既存の行から写す＝画面に出さない）
-- insert into private.cron_jobs(job, orig_command, retry_ok, frequent)
--   select 'review-request-spk', replace(replace(orig_command, '/functions/v1/thanks-cron', '/functions/v1/review-request'), '{"store":"spk"}', '{}'), false, true
--   from private.cron_jobs where job = 'line-thanks-spk';
-- select cron.schedule('review-request-spk', '*/5 * * * *', $$select private.cron_call('review-request-spk')$$);

-- ON（オーナー指示の時だけ）: update spk_line_config set review_enabled = true, review_since = now() where id = 1;
-- OFF（止める）           : update spk_line_config set review_enabled = false where id = 1;
