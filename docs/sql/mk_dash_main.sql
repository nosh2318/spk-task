-- 集客ダッシュボード（hq 集客タブ）の読み口。claude.ai アーティファクト KCFbYpuCbjDRvBLQqYVtXK の datasets と同じクエリをそのまま持つ（2026-12-04）
-- 読むだけ。呼べるのは service_role だけ（EF mk-dash がログイン済みスタッフを確認してから呼ぶ）
begin;
create or replace function public.mk_dash_main() returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, public, pg_temp
as $fn$
declare r jsonb := '{}'::jsonb;
begin
  r := r || jsonb_build_object('ad_hdm', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select 'spk' store, e.key ym, e.value::numeric cost from app_settings a, jsonb_each_text(a.value::jsonb) e where a.key='hp_adspend_spk'
union all
select 'nha', e.key, e.value::numeric from nha_app_settings a, jsonb_each_text(a.value::jsonb) e where a.key='hp_adspend_nha'
order by 1,2
) q));
  r := r || jsonb_build_object('ad_live', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select store, ym, cost, conv, asof::text asof from mk.ads_m order by 1,2
) q));
  r := r || jsonb_build_object('ad_meta', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select store, ym, cost, meta_purchases, actual_n, actual_sales, actual_cpa, asof::text asof, old_site_n from mk.meta_cpa_m order by 1,2
) q));
  r := r || jsonb_build_object('ad_now', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select store, media, ym, month_cost, today_cost, asof, upd_jst from mk.ads_now order by 3,1,2
) q));
  r := r || jsonb_build_object('ad_now_c', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select store, media, ym, campaign, month_cost, today_cost, asof, upd_jst from mk.ads_now_c order by 3,1,2,5 desc
) q));
  r := r || jsonb_build_object('main_hdm', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
with s as (select x.*, coalesce(z.src,'公式（入口未取得）') src from mk.sheet x left join mk.src z using(store,res_id) where not x.cancelled and x.res_id !~* 'demo|selftest|^qa')
select 'b' g, store, booked_ym ym, own_or_ota o, channel c, customer_type t, coalesce(country,'') k, src e,
  (coalesce(visit_no,1)>1) r, count(*) n, sum(sales) s, coalesce(sum(nights),0) ns, count(nights) nn,
  coalesce(sum(lead_days),0) ls, count(lead_days) ln
from s where booked_ym >= '2026-03' and not bulk_import group by 1,2,3,4,5,6,7,8,9
union all
select 'u' g, store, to_char(return_date,'YYYY-MM') ym, own_or_ota o, channel c, customer_type t, coalesce(country,'') k, src e,
  (coalesce(visit_no,1)>1) r, count(*) n, sum(sales) s, coalesce(sum(nights),0) ns, count(nights) nn,
  coalesce(sum(lead_days),0) ls, count(lead_days) ln
from s where return_date >= '2026-03-01' group by 1,2,3,4,5,6,7,8,9
order by 1,2,3
) q));
  r := r || jsonb_build_object('sales_hdm', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select 'nha' store, k ym, (v->>'tot_r')::numeric cost, (v->>'tot_c')::numeric n from jsonb_each((nha_mtg_h2())::jsonb->'data') as t(k,v)
union all
select 'spk', k, (v->>'tot_r')::numeric, (v->>'tot_c')::numeric from jsonb_each((spk_mtg_h2())::jsonb->'data') as t(k,v)
order by 1,2
) q));
  r := r || jsonb_build_object('sess_tkm', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
select (extract(epoch from done_ts)*1000)::bigint ts, src from mk.sess where store='tkm' and done_ts >= '2026-06-01'
) q));
  return r || jsonb_build_object('_at', now());
end
$fn$;
revoke all on function public.mk_dash_main() from public;
revoke all on function public.mk_dash_main() from anon, authenticated;
grant execute on function public.mk_dash_main() to service_role;
commit;
