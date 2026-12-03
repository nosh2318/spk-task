-- 戻し：協力会社車の差し替え前の2関数（store_console_20261204.sql 適用時と同じ）
begin;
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
commit;
