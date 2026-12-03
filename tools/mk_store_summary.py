#!/usr/bin/env python3
# 高松 bt-summary.js → 札幌・那覇 store-summary.js
import sys, re
src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding="utf-8").read()

def rep(old, new, count=1):
    global s
    n = s.count(old)
    if n != count:
        sys.exit(f"置換の数が違う（{n}≠{count}）: {old[:80]}")
    s = s.replace(old, new)

i = s.index("window.BTSUM=(function(){")
s = ("// サマリ（札幌・那覇版。オーナー指示 2026-12-04「procurement.html の札幌店・那覇店を作りたい。仕様は全て同じに」）：高松 bt-summary.js と同じ表示。\n"
     "// データ＝spk_mtg_h2／nha_mtg_h2（店舗KPIと同じ関数）、目標＝店舗KPI画面（spk-／nha-mtg-2026h2.html）の定数、本日の状況＝本部（hq）と同じ company_* 関数（p_store／店舗キー）。\n"
     "// インバウンド比率の段は札幌・那覇に判定関数が無いので出さない（高松でも読めない時は出さない作り）。\n"
     + s[i:])
rep('const KPI_PAGE="https://nosh2318.github.io/spk-task/bt-mtg-2026h2.html", T_UTIL=0.5;',
    'const STORE=window.STORE, KPI_PAGE="https://nosh2318.github.io/spk-task/"+STORE+"-mtg-2026h2.html", T_UTIL=0.5;')
rep('rpc("bt_company_task_counts"),rpc("bt_company_alerts"),rpc("bt_company_staff_tasks"),rpc("bt_company_new_bookings"),rpc("bt_company_new_bookings_amt"),rpc("bt_company_shift_today")',
    'rpc("company_task_counts",{p_store:STORE}),rpc("company_alerts",{p_store:STORE}),Promise.resolve(null),rpc("company_new_bookings"),rpc("company_new_bookings_amt"),rpc("company_shift_today")')
rep('shl=sh&&Array.isArray(sh.bt)?sh.bt:null, n=nb&&nb.bt!=null?nb.bt:null, m=am&&am.bt&&typeof am.bt.amt==="number"?am.bt:null;',
    'shl=sh&&Array.isArray(sh[STORE])?sh[STORE]:null, n=nb&&nb[STORE]!=null?nb[STORE]:null, m=am&&am[STORE]&&typeof am[STORE].amt==="number"?am[STORE]:null;')
rep("d.store!=='bt'", "d.store!==STORE")
rep('const d=await rpc("bt_inbound_monthly"), D=(d&&d.data)||null;', 'const d=null, D=null;   // 札幌・那覇はインバウンド判定なし')
rep('rpc("bt_inbound_monthly").then(', 'Promise.resolve(null).then(')
rep('rpc("bt_mtg_h2")', 'MTGH2()')
rep("'出所：bt_mtg_h2（'+(gen||'')+'）・目標＝bt-mtg-2026h2.html'", "'出所：'+STORE+'_mtg_h2（'+(gen||'')+'）・目標＝'+STORE+'-mtg-2026h2.html'")
left = sorted(set(m.group(0) for m in re.finditer(r'bt_[a-z_0-9]+|\.bt\b|高松|BUDDICA', s)))
open(dst, "w", encoding="utf-8").write(s)
print("残り:", left)
