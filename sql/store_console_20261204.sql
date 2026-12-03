-- 札幌・那覇「進行管理」ページ（store-spk.html／store-nha.html）用（2026-12-04・設計 docs/設計_店舗進行管理_札幌那覇_2026-12-04.md・omni-review 条件付き→条件反映済み）
-- main ckrxttbnawkclshczsia。追加だけ（既存の表・関数は変えない）。1トランザクションで流す。
-- 公開キーの行（store_view_keys）はこのファイルに書かない（別に insert）。
begin;

-- ===== 表（RLS 有効・anon/authenticated の既定権限を外す） =====
create table if not exists public.store_view_keys(name text primary key, key text not null, active boolean not null default true);
alter table public.store_view_keys enable row level security;
revoke all on public.store_view_keys from anon, authenticated;

create table if not exists public.store_pl_manual(
  id text primary key,                       -- 'spk:YYYY-MM:科目'
  store text not null check (store in ('spk','nha')),
  ym text not null, account text not null, amount bigint,
  updated_by text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(store, ym, account));
alter table public.store_pl_manual enable row level security;
revoke all on public.store_pl_manual from anon, authenticated;
create trigger trg_audit_all after insert or update or delete on public.store_pl_manual for each row execute function public._audit_row();

create table if not exists public.store_pl_settings(
  id text primary key check (id in ('spk','nha')),   -- 店舗（_audit_row の row_id が読めるよう id）
  cost_groups jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now());
alter table public.store_pl_settings enable row level security;
revoke all on public.store_pl_settings from anon, authenticated;
create trigger trg_audit_all after insert or update or delete on public.store_pl_settings for each row execute function public._audit_row();

-- ===== 内部部品（anon から呼べない） =====
create or replace function public._store_console_ok(p_key text, p_store text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_key is null or not exists (select 1 from store_view_keys where name='store_console' and key=p_key and active) then raise exception 'invalid view key'; end if;
  if p_store is null or p_store not in ('spk','nha') then raise exception 'invalid store'; end if;
end $$;

-- 予約1件＝1行（spk_mtg_h2／nha_mtg_h2 の r と同じ条件・同じ売上式。0での切り上げなし）。配車なしは code=null
create or replace function public._store_resv(p_store text)
returns table(id text, sd text, ed text, sales numeric, code text)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.id, x.lend_date, x.return_date,
         (case when coalesce(x.base_price,0)>0 or coalesce(x.option_price,0)>0
               then coalesce(x.base_price,0)+coalesce(x.option_price,0)-coalesce(x.discount,0) else coalesce(x.price,0) end)::numeric,
         f.vehicle_code
  from reservations x left join fleet f on f.reservation_id = x.id
  where p_store='spk'
    and coalesce(x.status,'') not in ('キャンセル','cancelled','canceled')
    and x.id !~ '^(ZZ|DEMO|KD-DEMO|TEST|DEMOMYPAGE)'
    and coalesce(x.name,'') !~ '(テスト|デモ|test|ZZPTEST|大下|おおした|オオシタ)' and coalesce(x.name,'') <> ''
  union all
  select x.id, x.start_date, x.end_date,
         (case when coalesce(x.base_price,0)>0 or coalesce(x.option_price,0)>0
               then coalesce(x.base_price,0)+coalesce(x.option_price,0)-coalesce(x.discount,0) else coalesce(x.price,0) end)::numeric,
         f.vehicle_code
  from nha_reservations x left join nha_fleet f on f.reservation_id = x.id
  where p_store='nha'
    and coalesce(x.status,'') not in ('キャンセル','cancelled','canceled')
    and x.id !~ '^(ZZ|DEMO|KD-DEMO|TEST|DEMOMYPAGE)'
    and coalesce(x.name,'') !~ '(テスト|デモ|test|ZZPTEST|大下|おおした|オオシタ)' and coalesce(x.name,'') <> ''
$$;

-- PL の科目（高松 bt_fin_set_manual と同じ一覧）
create or replace function public._store_pl_account_ok(p_account text, p_with_auto boolean) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_account is not null and (
    p_account ~ '^給与手当/[0-9A-Za-zぁ-んァ-ヶー一-鿿々〆・（）()＿_０-９Ａ-Ｚａ-ｚ-]{1,20}$'
    or p_account = any (array['売上原価','賞与','賞与引当金繰入額','業務委託費（内部）','業務委託費（外部）','法定福利費','福利厚生費',
      '外注費','旅費交通費','調査費','通信費','交際費','会議費','減価償却費','地代家賃','水道光熱費','広告宣伝費','消耗品費','燃料費','租税公課',
      '諸会費','新聞図書費','教育研修費','整備費用','雑費'])
    or (p_with_auto and p_account = any (array['給与手当','支払手数料','リース料','保険料','車検','点検'])))
$$;

-- ===== 読む：車両・クラス・稼働フラグ・会計（月×種類×科目の合計だけ）・PL 手入力・費用区分 =====
create or replace function public.store_fin_view(p_key text, p_store text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare vs jsonb; ks jsonb; ac jsonb;
begin
  perform _store_console_ok(p_key, p_store);
  if p_store='spk' then
    select coalesce(jsonb_agg(jsonb_build_object('code',v.code,'name',v.name,'plate_no',v.plate_no,'type',v.type,'brand','HANDYMAN','active',v.active,'owner_company',v.owner_company,
             'lease_monthly',v.lease_monthly,'insurance_annual',v.insurance_annual,'shaken_cost',v.shaken_cost,'tenken_cost',v.tenken_cost) order by v.code),'[]') into vs from vehicles v;
    select coalesce(jsonb_agg(jsonb_build_object('vehicle_code',k.vehicle_code,'year_month',k.year_month,'active',k.active) order by k.year_month),'[]') into ks from vehicle_monthly_kpi k;
    select coalesce(jsonb_agg(jsonb_build_object('ym',z.ym,'type',z.type,'category',z.category,'amount',z.amount,'n',z.n) order by z.ym,z.type,z.category),'[]') into ac
      from (select left(a.date,7) ym, a.type, a.category, sum(a.amount)::bigint amount, count(*) n from spk_accounting a
            where a.type in ('cash_out','card_pay') and a.date ~ '^\d{4}-\d{2}' group by 1,2,3) z;
  else
    select coalesce(jsonb_agg(jsonb_build_object('code',v.code,'name',v.name,'plate_no',v.plate_no,'type',v.type,'brand','HANDYMAN','active',v.active,'owner_company',null,
             'lease_monthly',v.lease_monthly,'insurance_annual',v.insurance_annual,'shaken_cost',v.shaken_cost,'tenken_cost',v.tenken_cost) order by v.code),'[]') into vs from nha_vehicles v;
    select coalesce(jsonb_agg(jsonb_build_object('vehicle_code',k.vehicle_code,'year_month',k.year_month,'active',k.active) order by k.year_month),'[]') into ks from nha_vehicle_monthly_kpi k;
    select coalesce(jsonb_agg(jsonb_build_object('ym',z.ym,'type',z.type,'category',z.category,'amount',z.amount,'n',z.n) order by z.ym,z.type,z.category),'[]') into ac
      from (select left(a.date,7) ym, a.type, a.category, sum(a.amount)::bigint amount, count(*) n from nha_accounting a
            where a.type in ('cash_out','card_pay') and a.date ~ '^\d{4}-\d{2}' group by 1,2,3) z;
  end if;
  return jsonb_build_object(
    'vehicles', vs,
    -- クラス表（classes／nha_classes）は0行＝配車表のクラスは車両マスタの type（送迎・空は除く）。名前は mtg_h2 の clsnames と同じ作り方
    'classes', (select coalesce(jsonb_agg(jsonb_build_object('id',t,'name',nm,'sort_order',rn) order by rn),'[]')
                from (select t, nm, row_number() over (order by t) rn
                      from (select e->>'type' t, string_agg(distinct nullif(e->>'name',''),'/') nm from jsonb_array_elements(vs) e group by 1) q
                      where coalesce(t,'') not in ('','送迎')) c),
    'kpi', ks, 'acct', ac,
    'manual', (select coalesce(jsonb_agg(jsonb_build_object('id',m.ym||':'||m.account,'ym',m.ym,'account',m.account,'amount',m.amount) order by m.id),'[]')
               from store_pl_manual m where m.store=p_store),
    'cost_groups', coalesce((select s.cost_groups from store_pl_settings s where s.id=p_store),'{}'::jsonb));
end $$;

-- ===== 読む：車両別の月売上（返却月）・件数・貸出日数（高松 bt_vehicle_pl_view と同じ形。条件は mtg_h2 と同じ） =====
create or replace function public.store_vehicle_pl_view(p_key text, p_store text, p_from text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_from date;
begin
  perform _store_console_ok(p_key, p_store);
  v_from := date_trunc('month', p_from::date)::date;
  return (
    with r0 as (select * from _store_resv(p_store) where substr(coalesce(ed,''),1,7) >= to_char(v_from,'YYYY-MM')),
    s as (select code, substr(ed,1,7) ym, sum(sales) sales, count(*) n from r0 group by 1,2),
    r as (select code, sd::date sd, ed::date ed from r0
          where code is not null and sd ~ '^\d{4}-\d{2}-\d{2}$' and ed ~ '^\d{4}-\d{2}-\d{2}$'),
    d as (select code, to_char(dd,'YYYY-MM') ym, count(distinct dd) days
          from r, generate_series(greatest(sd, v_from), ed, interval '1 day') g(dd) where ed >= sd group by 1,2)
    select coalesce(jsonb_agg(jsonb_build_object('code',coalesce(s.code,d.code),'ym',coalesce(s.ym,d.ym),
             'sales',coalesce(s.sales,0),'n',coalesce(s.n,0),'days',coalesce(d.days,0))), '[]'::jsonb)
    from s full join d on d.code is not distinct from s.code and d.ym=s.ym);
end $$;

-- ===== 読む：クラス×日の 出せる台数・貸出台数（高松 bt_class_day_view と同じ。運用開始/終了日の列は main に無い） =====
create or replace function public.store_class_day_view(p_key text, p_store text, p_from text, p_to text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_from date; v_to date;
begin
  perform _store_console_ok(p_key, p_store);
  v_from := p_from::date; v_to := p_to::date;
  if v_to < v_from or v_to - v_from > 400 then raise exception 'bad range'; end if;
  return (
    with d as (select g::date dd from generate_series(v_from, v_to, interval '1 day') g),
    veh as (select v.code, v.type cls, v.active from vehicles v where p_store='spk' and coalesce(v.type,'') not in ('','送迎')
            union all select v.code, v.type, v.active from nha_vehicles v where p_store='nha' and coalesce(v.type,'') not in ('','送迎')),
    kpi as (select vehicle_code, year_month, active from vehicle_monthly_kpi where p_store='spk'
            union all select vehicle_code, year_month, active from nha_vehicle_monthly_kpi where p_store='nha'),
    mnt as (select vehicle_code, start_date, end_date from maintenance where p_store='spk'
            union all select vehicle_code, start_date, end_date from nha_maintenance where p_store='nha'),
    avail as (
      select d.dd, veh.cls, veh.code from d cross join veh
      where coalesce((select k.active from kpi k where k.vehicle_code=veh.code and k.year_month=to_char(d.dd,'YYYY-MM')), veh.active, true)
        and not exists (select 1 from mnt m where m.vehicle_code=veh.code and m.start_date ~ '^\d{4}-\d{2}-\d{2}$'
                          and d.dd between m.start_date::date and coalesce(nullif(m.end_date,'')::date, m.start_date::date))),
    rs as (select code, sd::date sd, ed::date ed from _store_resv(p_store)
           where code is not null and sd ~ '^\d{4}-\d{2}-\d{2}$' and ed ~ '^\d{4}-\d{2}-\d{2}$' and ed >= v_from::text and sd <= v_to::text),
    rent as (select distinct d.dd, rs.code from d join rs on d.dd between rs.sd and rs.ed),
    per as (select a.dd, a.cls, count(*) av, count(r.code) rt from avail a left join rent r on r.dd=a.dd and r.code=a.code group by 1,2)
    select coalesce(jsonb_agg(jsonb_build_object('cls',cls,'ym',ym,'days',days,'full',full_days,'av',av,'rt',rt,'peak',peak)), '[]'::jsonb)
    from (select cls, to_char(dd,'YYYY-MM') ym, count(*) days, count(*) filter (where av>0 and rt>=av) full_days, sum(av) av, sum(rt) rt, max(av) peak
          from per group by 1,2) z);
end $$;

-- ===== 書く：車両の4項目のうち1セル（APP の車両マスタと同じ列。actor='store_console:<店>' で audit_log に残る） =====
create or replace function public.store_fin_set_vehicle_cost(p_key text, p_store text, p_code text, p_col text, p_amount integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v integer;
begin
  perform _store_console_ok(p_key, p_store);
  if p_amount is null or p_amount < 0 or p_amount > 100000000 then raise exception 'invalid amount'; end if;
  if p_col is null or p_col not in ('lease_monthly','insurance_annual','shaken_cost','tenken_cost') then raise exception 'invalid column'; end if;
  perform set_config('request.headers', jsonb_build_object('x-hdm-actor','store_console:'||p_store)::text, true);
  if p_store='spk' then
    if p_col='lease_monthly' then update vehicles set lease_monthly=p_amount where code=p_code returning lease_monthly into v;
    elsif p_col='insurance_annual' then update vehicles set insurance_annual=p_amount where code=p_code returning insurance_annual into v;
    elsif p_col='shaken_cost' then update vehicles set shaken_cost=p_amount where code=p_code returning shaken_cost into v;
    else update vehicles set tenken_cost=p_amount where code=p_code returning tenken_cost into v; end if;
  else
    if p_col='lease_monthly' then update nha_vehicles set lease_monthly=p_amount where code=p_code returning lease_monthly into v;
    elsif p_col='insurance_annual' then update nha_vehicles set insurance_annual=p_amount where code=p_code returning insurance_annual into v;
    elsif p_col='shaken_cost' then update nha_vehicles set shaken_cost=p_amount where code=p_code returning shaken_cost into v;
    else update nha_vehicles set tenken_cost=p_amount where code=p_code returning tenken_cost into v; end if;
  end if;
  if v is null then raise exception 'vehicle not found'; end if;
  return jsonb_build_object('code', p_code, 'col', p_col, 'amount', v);
end $$;

-- ===== 書く：PL 手入力1セル（科目・給与枠の形・店ごと30枠・年月範囲・金額±10億＝高松と同じ） =====
create or replace function public.store_fin_set_manual(p_key text, p_store text, p_ym text, p_account text, p_amount bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r store_pl_manual;
begin
  perform _store_console_ok(p_key, p_store);
  if p_ym is null or p_ym !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' or p_ym < '2026-04'
     or p_ym > to_char((now() at time zone 'Asia/Tokyo') + interval '2 years','YYYY-MM') then raise exception 'invalid ym'; end if;
  if not _store_pl_account_ok(p_account, false) then raise exception 'invalid account'; end if;
  if p_account like '給与手当/%' and not exists (select 1 from store_pl_manual where store=p_store and account=p_account)
     and (select count(distinct account) from store_pl_manual where store=p_store and account like '給与手当/%') >= 30 then raise exception 'too many salary rows'; end if;
  if p_amount is not null and (p_amount > 1000000000 or p_amount < -1000000000) then raise exception 'invalid amount'; end if;
  perform set_config('request.headers', jsonb_build_object('x-hdm-actor','store_console:'||p_store)::text, true);
  insert into store_pl_manual(id, store, ym, account, amount, updated_by, updated_at)
    values (p_store||':'||p_ym||':'||p_account, p_store, p_ym, p_account, p_amount, '進行管理ページ', now())
  on conflict (id) do update set amount = excluded.amount, updated_by = excluded.updated_by, updated_at = now()
  returning * into r;
  return jsonb_build_object('id', r.ym||':'||r.account, 'amount', r.amount);
end $$;

-- ===== 書く：費用区分の切替1科目（既定と違う科目だけ持つ。null＝既定に戻す）。1文の upsert で1キーだけ =====
create or replace function public.store_fin_set_cost_group(p_key text, p_store text, p_account text, p_group text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare g jsonb;
begin
  perform _store_console_ok(p_key, p_store);
  if not _store_pl_account_ok(p_account, true) then raise exception 'invalid account'; end if;
  if p_group is not null and p_group not in ('fixed','variable') then raise exception 'invalid group'; end if;
  perform set_config('request.headers', jsonb_build_object('x-hdm-actor','store_console:'||p_store)::text, true);
  insert into store_pl_settings as s (id, cost_groups, updated_at)
    values (p_store, case when p_group is null then '{}'::jsonb else jsonb_build_object(p_account, p_group) end, now())
  on conflict (id) do update set
    cost_groups = case when p_group is null then s.cost_groups - p_account else s.cost_groups || jsonb_build_object(p_account, p_group) end,
    updated_at = now()
  returning s.cost_groups into g;
  return jsonb_build_object('cost_groups', g);
end $$;

-- ===== 権限（main は既定で anon に実行権が付く＝全部外してから必要な分だけ付ける） =====
revoke all on function public._store_console_ok(text,text) from public, anon, authenticated;
revoke all on function public._store_resv(text) from public, anon, authenticated;
revoke all on function public._store_pl_account_ok(text,boolean) from public, anon, authenticated;
revoke all on function public.store_fin_view(text,text) from public, anon, authenticated;
revoke all on function public.store_vehicle_pl_view(text,text,text) from public, anon, authenticated;
revoke all on function public.store_class_day_view(text,text,text,text) from public, anon, authenticated;
revoke all on function public.store_fin_set_vehicle_cost(text,text,text,text,integer) from public, anon, authenticated;
revoke all on function public.store_fin_set_manual(text,text,text,text,bigint) from public, anon, authenticated;
revoke all on function public.store_fin_set_cost_group(text,text,text,text) from public, anon, authenticated;
grant execute on function public.store_fin_view(text,text) to anon, authenticated;
grant execute on function public.store_vehicle_pl_view(text,text,text) to anon, authenticated;
grant execute on function public.store_class_day_view(text,text,text,text) to anon, authenticated;
grant execute on function public.store_fin_set_vehicle_cost(text,text,text,text,integer) to anon, authenticated;
grant execute on function public.store_fin_set_manual(text,text,text,text,bigint) to anon, authenticated;
grant execute on function public.store_fin_set_cost_group(text,text,text,text) to anon, authenticated;

commit;

-- ===== 止める・戻す =====
-- 止める（すぐ・無害）：update public.store_view_keys set active=false where name='store_console';  → 全関数が拒否
-- 関数を消す：drop function public.store_fin_view(text,text), public.store_vehicle_pl_view(text,text,text), public.store_class_day_view(text,text,text,text),
--   public.store_fin_set_vehicle_cost(text,text,text,text,integer), public.store_fin_set_manual(text,text,text,text,bigint), public.store_fin_set_cost_group(text,text,text,text),
--   public._store_resv(text), public._store_console_ok(text,text), public._store_pl_account_ok(text,boolean);
-- store_pl_manual／store_pl_settings は人の入力が入るので drop しない（権限なしで残す）。
-- 車両4列をページから変えた分を戻す：sql/store_console_revert_vehicle_cost.sql（audit_log の actor='store_console:%' から旧値を出して1件ずつ update）
