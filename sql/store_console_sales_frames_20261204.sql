-- PL の売上高に追加枠（オーナー 12/04「OTA手数料などに関連しない 他の数字とも関連しない 売上高の追加」）：手入力の枠科目に「売上高/<枠名>」を足す（同じ文字制限・1店30枠まで別勘定）
-- 親の「売上高」は手入力不可のまま（自動）。権限・引数・戻り値は変えない。戻し方：sql/store_console_lease_frames_20261204.sql を流す（リース料枠までの定義）＋画面を同時に戻す
begin;
CREATE OR REPLACE FUNCTION public._store_pl_account_ok(p_account text, p_with_auto boolean)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select p_account is not null and (
    p_account ~ '^(給与手当|地代家賃|リース料|売上高)/[0-9A-Za-zぁ-んァ-ヶー一-鿿々〆・（）()＿_０-９Ａ-Ｚａ-ｚ-]{1,20}$'
    or p_account = any (array['売上原価','賞与','賞与引当金繰入額','業務委託費（内部）','業務委託費（外部）','法定福利費','福利厚生費',
      '外注費','旅費交通費','調査費','通信費','交際費','会議費','減価償却費','水道光熱費','広告宣伝費','消耗品費','燃料費','租税公課',
      '諸会費','新聞図書費','教育研修費','整備費用','雑費','駐車場代','車検','点検','リース料'])
    or (p_with_auto and p_account = any (array['給与手当','地代家賃','支払手数料','リース料','保険料','車検','点検'])))
$function$;;
revoke all on function public._store_pl_account_ok(text,boolean) from public, anon, authenticated;
CREATE OR REPLACE FUNCTION public.store_fin_set_manual(p_key text, p_store text, p_ym text, p_account text, p_amount bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r store_pl_manual;
begin
  perform _store_console_ok(p_key, p_store);
  if p_ym is null or p_ym !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' or p_ym < '2026-04'
     or p_ym > to_char((now() at time zone 'Asia/Tokyo') + interval '2 years','YYYY-MM') then raise exception 'invalid ym'; end if;
  if not _store_pl_account_ok(p_account, false) then raise exception 'invalid account'; end if;
  if (p_account like '給与手当/%' or p_account like '地代家賃/%' or p_account like 'リース料/%' or p_account like '売上高/%') and not exists (select 1 from store_pl_manual where store=p_store and account=p_account)
     and (select count(distinct account) from store_pl_manual where store=p_store and account like split_part(p_account,'/',1)||'/%') >= 30 then raise exception 'too many frame rows'; end if;
  if p_amount is not null and (p_amount > 1000000000 or p_amount < -1000000000) then raise exception 'invalid amount'; end if;
  perform set_config('request.headers', jsonb_build_object('x-hdm-actor','store_console:'||p_store)::text, true);
  insert into store_pl_manual(id, store, ym, account, amount, updated_by, updated_at)
    values (p_store||':'||p_ym||':'||p_account, p_store, p_ym, p_account, p_amount, '進行管理ページ', now())
  on conflict (id) do update set amount = excluded.amount, updated_by = excluded.updated_by, updated_at = now()
  returning * into r;
  return jsonb_build_object('id', r.ym||':'||r.account, 'amount', r.amount);
end $function$;;
commit;
