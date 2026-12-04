-- 集客ダッシュボード（hq 集客タブ）の読み口。claude.ai アーティファクト KCFbYpuCbjDRvBLQqYVtXK の datasets と同じクエリをそのまま持つ（2026-12-04）
-- 読むだけ。呼べるのは service_role だけ（EF mk-dash がログイン済みスタッフを確認してから呼ぶ）
begin;
create or replace function public.mk_dash_bt() returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, public, pg_temp
as $fn$
declare r jsonb := '{}'::jsonb;
begin
  r := r || jsonb_build_object('ad_bt', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select 'bt' store, e.key ym, e.value::numeric cost from bt_app_settings a, jsonb_each_text(a.value::jsonb) e where a.key='hp_adspend_bt' order by 2
) q));
  r := r || jsonb_build_object('main_tkm', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
with s as (select x.*, coalesce(z.src,'公式（入口未取得）') src, case when z.src='照合待ち' then x.res_id end xid, case when z.src='照合待ち' then (extract(epoch from z.created_at)*1000)::bigint end ts from mk.sheet x left join mk.src z using(store,res_id) where not x.cancelled and x.res_id !~* 'demo|selftest|^qa')
select 'b' g, store, booked_ym ym, own_or_ota o, channel c, customer_type t, coalesce(country,'') k, src e,
  (coalesce(visit_no,1)>1) r, ts, count(*) n, sum(sales) s, coalesce(sum(nights),0) ns, count(nights) nn,
  coalesce(sum(lead_days),0) ls, count(lead_days) ln
from s where booked_ym >= '2026-03' group by 1,2,3,4,5,6,7,8,9,10,xid
union all
select 'u' g, store, to_char(return_date,'YYYY-MM') ym, own_or_ota o, channel c, customer_type t, coalesce(country,'') k, src e,
  (coalesce(visit_no,1)>1) r, ts, count(*) n, sum(sales) s, coalesce(sum(nights),0) ns, count(nights) nn,
  coalesce(sum(lead_days),0) ls, count(lead_days) ln
from s where return_date >= '2026-03-01' group by 1,2,3,4,5,6,7,8,9,10,xid
order by 1,2,3
) q));
  r := r || jsonb_build_object('sales_tkm', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select case when split_part(c.key,'|',1)='HDM' then 'tkm' else 'bt' end store, t.k ym, sum((c.value->>'r')::numeric) cost, sum((c.value->>'c')::numeric) n
from jsonb_each((bt_mtg_h2())::jsonb->'data') as t(k,v), jsonb_each(t.v->'chan') c group by 1,2
union all
select 'tka', k, (v->>'tot_r')::numeric, (v->>'tot_c')::numeric from jsonb_each((bt_mtg_h2())::jsonb->'data') as t(k,v)
order by 1,2
) q));
  return r || jsonb_build_object('_at', now());
end
$fn$;
revoke all on function public.mk_dash_bt() from public;
revoke all on function public.mk_dash_bt() from anon, authenticated;
grant execute on function public.mk_dash_bt() to service_role;
commit;
