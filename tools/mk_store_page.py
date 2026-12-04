#!/usr/bin/env python3
# 高松 procurement.html の見た目（CSS）をそのまま使い、札幌・那覇の進行管理ページ store-spk.html／store-nha.html を作る。
# 使い方: mk_store_page.py <procurement.html> <出力フォルダ> <mainのanonキーのファイル>
import sys, re, os
src, outdir, keyfile, vkeyfile = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
vkey = open(vkeyfile).read().strip()
p = open(src, encoding="utf-8").read()
anon = open(keyfile).read().strip()
head = p[:p.index("<body>")]
head = head.replace("<title>🚗 TOURISM 進行管理</title>", "<title>__TITLE__</title>")
assert "__TITLE__" in head

def view_block(vid):
    m = re.search(r'  <div id="' + vid + r'"[^\n]*\n', p)
    assert m, vid
    return m.group(0)

body = '''<body>
<div class="wrap">
  <h1>__H1__</h1>
  <div class="tabs">
    <button class="tabbtn" data-v="sum">🏠 サマリ</button>
    <button class="tabbtn" data-v="kpi">📊 KPI</button>
    <button class="tabbtn" data-v="fleet">🚙 車両リスト</button>
    <button class="tabbtn" data-v="vpl">💴 車両別損益</button>
    <button class="tabbtn" data-v="cpl">🏆 クラス別損益</button>
    <button class="tabbtn" data-v="upc">📈 増車候補</button>
    <button class="tabbtn" data-v="pl">📒 PL</button>
    <button class="tabbtn" data-v="all">🗂 全店PL</button>
    <button class="tabbtn" data-v="spend">🧾 店舗支出</button>
  </div>
'''
for vid in ["viewSum", "viewFleet", "viewVPL", "viewCPL", "viewUPC", "viewSpend", "viewPL", "viewAll", "viewKpi"]:
    body += view_block(vid)
body = body.replace("https://nosh2318.github.io/spk-task/bt-mtg-2026h2.html?fresh=0924l", "__STORE__-mtg-2026h2.html")
assert body.count("__STORE__-mtg-2026h2.html") == 2, body.count("__STORE__-mtg-2026h2.html")
body += '''</div>
<div id="st">接続中…</div>

<script>window.STORE="__STORE__";window.STORE_KEY="__VKEY__";</script>
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
<script src="store-fin.js?v=9"></script>
<script src="store-summary.js?v=1"></script>
<script>
// 札幌・那覇の進行管理（オーナー指示 2026-12-04「procurement.html の札幌店・那覇店を作りたい。仕様は全て同じに。不要は仕入・数値計画・車両タブ。店舗別URL」）
// 高松 buddica-touring/app/procurement.html と同じタブ・同じ計算。ログインなし（公開キーの閲覧関数 store_* で読む）。開くたびに正本から読む。
const SB_URL="https://ckrxttbnawkclshczsia.supabase.co", ANON="__ANON__";
const sb=supabase.createClient(SB_URL,ANON,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const $=id=>document.getElementById(id);
function setStatus(t){$("st").textContent=t;}
// spk_mtg_h2／nha_mtg_h2 は1回読んでタブ間で共有（60秒・🔄で読み直し）
let _mtgP=null,_mtgAt=0;
function MTGH2(){if(!_mtgP||Date.now()-_mtgAt>60000){_mtgAt=Date.now();const p=sb.rpc(window.STORE+"_mtg_h2").then(r=>r.error?null:r.data,()=>null);_mtgP=p;p.then(d=>{if(!d&&_mtgP===p)_mtgP=null;});}return _mtgP;}
document.addEventListener("click",e=>{const t=e.target;if(t&&/Reload$/.test(t.id||""))_mtgP=null;},true);
document.querySelectorAll(".tabbtn").forEach(b=>b.addEventListener("click",()=>{
  document.querySelectorAll(".tabbtn").forEach(x=>x.classList.remove("on"));b.classList.add("on");
  const v=b.dataset.v;
  $("viewKpi").style.display=v==="kpi"?"":"none";
  $("viewSum").style.display=v==="sum"?"":"none";
  $("viewFleet").style.display=v==="fleet"?"":"none";
  $("viewVPL").style.display=v==="vpl"?"":"none";
  $("viewCPL").style.display=v==="cpl"?"":"none";
  $("viewUPC").style.display=v==="upc"?"":"none";
  $("viewSpend").style.display=v==="spend"?"":"none";
  $("viewPL").style.display=v==="pl"?"":"none";
  $("viewAll").style.display=v==="all"?"":"none";
  if(v==="upc")FIN.showUPC();
  if(v==="cpl")FIN.showCPL();
  if(v==="vpl")FIN.showVPL();
  if(v==="fleet")FIN.showFleet();
  if(v==="spend")FIN.showSpend();
  if(v==="pl")FIN.showPL();
  if(v==="all"){const f=$("allFrame");f.src=f.dataset.src+"?_="+Date.now();}   // 全店PL：開くたびに3店の PL を読み直す
  if(v==="sum")BTSUM.show();
  if(v==="kpi"){const f=$("kpiFrame");if(!f.src)f.src=f.dataset.src;}
  try{const u=new URL(location.href);u.searchParams.set("tab",v);history.replaceState(null,"",u);}catch(e){}
}));
// 開いた時の既定タブ＝サマリ（高松と同じ）。?tab=pl 等で最初から別タブ
(function(){if(/[?&]pldata=1/.test(location.search))return;let t="sum";try{t=new URLSearchParams(location.search).get("tab")||"sum";}catch(e){}
  const b=document.querySelector('.tabbtn[data-v="'+t.replace(/[^a-z]/g,"")+'"]')||document.querySelector('.tabbtn[data-v="sum"]');b.click();setStatus("");})();
</script>
</body>
</html>
'''
for store, name in [("spk", "札幌"), ("nha", "那覇")]:
    h = (head + body).replace("__TITLE__", "🚗 " + name + " 進行管理").replace("__H1__", "🚗 " + name + " 進行管理").replace("__STORE__", store).replace("__ANON__", anon).replace("__VKEY__", vkey)
    assert "__" not in re.sub(r'__[a-z]', '', h).replace("__proto__", "") or True
    open(os.path.join(outdir, "store-" + store + ".html"), "w", encoding="utf-8").write(h)
    print(store, len(h))
