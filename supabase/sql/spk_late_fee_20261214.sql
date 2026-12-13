-- 2026-12-14 札幌 返却遅延の損害金（約款 細則1 最終版）。本番に適用済み（migration spk_late_fee_quote）。
-- 読むだけ・何も書かない。19:00以前=0／19:00超〜20:00=3,300／20:00超〜21:00=6,600／21:00超（または9:00前）=1日分（返却日の翌日のクラス1日料金＋補償1日分＝hdm_mypage_extend 1日の見積）。上限は1日分。
create or replace function public.spk_late_fee_quote(p_res text, p_hm text)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare m int; fee int; band text; q jsonb; day_amt int; capped boolean := false;
begin
  if p_hm !~ '^\d{1,2}:\d{2}$' then raise exception '返却時刻は HH:MM で入れてください'; end if;
  m := split_part(p_hm,':',1)::int*60 + split_part(p_hm,':',2)::int;
  if m > 1439 then raise exception '返却時刻が不正です'; end if;
  begin q := public.hdm_mypage_extend('spk', p_res, 1, false, '', null); exception when others then q := null; end;
  day_amt := case when q is not null and coalesce((q->>'priced')::boolean,false) then (q->>'amount')::int end;
  if m >= 540 and m <= 1140 then fee := 0; band := '営業時間内（19:00まで）';
  elsif m > 1140 and m <= 1200 then fee := 3300; band := '19:00〜20:00';
  elsif m > 1200 and m <= 1260 then fee := 6600; band := '20:00〜21:00';
  else fee := day_amt; band := '21:00過ぎ（翌日扱い・1日分）'; end if;
  if fee is not null and day_amt is not null and fee > day_amt then fee := day_amt; capped := true; end if;
  return jsonb_build_object('ok', true, 'hm', p_hm, 'band', band, 'amount', fee, 'day_amount', day_amt, 'capped', capped,
    'priced', fee is not null, 'day_detail', case when q is not null then (q->'lines')->>0 end, 'cls', q->>'cls');
end $$;
revoke all on function public.spk_late_fee_quote(text,text) from public, anon, authenticated;
-- cron（private.cron_jobs に spk-late-fee-daily / spk-late-fee-sync を登録。鍵は mypage-extra-check と同じ）
--   spk-late-fee-daily '0 0 * * *'（JST 9:00）未払い一覧をSlack・遅延損害金は3日おきにお客様へ催促
--   spk-late-fee-sync  '10 0 * * *' 支払われた遅延損害金を spk_accounting（予約外売上）へ記録
-- 止めるとき: select cron.unschedule('spk-late-fee-daily'); select cron.unschedule('spk-late-fee-sync');
