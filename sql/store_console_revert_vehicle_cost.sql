-- 進行管理ページ（store-spk/nha.html）から車両4列を変えた分を戻すための SQL（2026-12-04・omni-review 条件11）
-- ① まず一覧を見る（各車・各列の「ページが最初に変える前の値」）。人が後から APP で変えた列は戻さない（②の条件）。
with ch as (
  select a.id, a.tbl, a.row_id, a.changed_at, a.actor, k.key col, (k.value->>'old') old_v, (k.value->>'new') new_v
  from audit_log a cross join jsonb_each(a.diff) k
  where a.tbl in ('vehicles','nha_vehicles') and a.op='UPDATE'
    and k.key in ('lease_monthly','insurance_annual','shaken_cost','tenken_cost')
)
select tbl, row_id, col,
       (array_agg(old_v order by id) filter (where actor like 'store_console:%'))[1] as before_page,   -- ページが最初に変える前
       (array_agg(new_v order by id desc))[1] as now_v,
       (array_agg(actor order by id desc))[1] as last_actor
from ch group by 1,2,3
having bool_or(actor like 'store_console:%')
order by 1,2,3;
-- ② 戻すのは last_actor が store_console:% の行だけ（人が後で直した列は残す）。1件ずつ手で：
-- update vehicles     set <col> = <before_page> where code = '<row_id>';
-- update nha_vehicles set <col> = <before_page> where code = '<row_id>';
-- （audit_revert は主キー id 決め打ちなので nha_vehicles には使えない）
