-- PL の車検・点検を実費の手入力にする（オーナー 12/04「PL の車検 点検は実費を入れるので自動入力不要」）：手入力の許可科目に '車検','点検' を足すだけ
-- 戻し方：sql/store_console_parking_20261204.sql を流す（'車検','点検' が手入力の許可から外れる。入力済みの行は store_pl_manual に残る）
begin;
create or replace function public._store_pl_account_ok(p_account text, p_with_auto boolean) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_account is not null and (
    p_account ~ '^給与手当/[0-9A-Za-zぁ-んァ-ヶー一-鿿々〆・（）()＿_０-９Ａ-Ｚａ-ｚ-]{1,20}$'
    or p_account = any (array['売上原価','賞与','賞与引当金繰入額','業務委託費（内部）','業務委託費（外部）','法定福利費','福利厚生費',
      '外注費','旅費交通費','調査費','通信費','交際費','会議費','減価償却費','地代家賃','水道光熱費','広告宣伝費','消耗品費','燃料費','租税公課',
      '諸会費','新聞図書費','教育研修費','整備費用','雑費','駐車場代','車検','点検'])
    or (p_with_auto and p_account = any (array['給与手当','支払手数料','リース料','保険料','車検','点検'])))
$$;
revoke all on function public._store_pl_account_ok(text,boolean) from public, anon, authenticated;
commit;
