#!/usr/bin/env python3
# 高松 bt-fin.js → 札幌・那覇 store-fin.js（置換は1つずつ数を確かめる。合わなければ止める）
import sys, re
src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding="utf-8").read()

def rep(old, new, count=1):
    global s
    n = s.count(old)
    if n != count:
        sys.exit(f"置換の数が違う（{n}≠{count}）: {old[:80]}")
    s = s.replace(old, new)

# 先頭の説明
head_end = s.index("window.FIN=(function(){")
s = ("// 車両リスト・店舗支出・PL・車両別損益・クラス別損益・増車候補（札幌・那覇版。オーナー指示 2026-12-04「procurement.html の札幌店・那覇店を作りたい。仕様は全て同じに」）\n"
     "// 高松 buddica-touring/app の bt-fin.js を元に、読み口だけ main DB の store_* 関数に替えたもの。計算・表示は高松と同じ。\n"
     "// 店舗は window.STORE（'spk'｜'nha'）。読む：store_fin_view／store_vehicle_pl_view／store_class_day_view／spk_mtg_h2・nha_mtg_h2\n"
     "// 書く（人が入力した1セルだけ）：store_fin_set_vehicle_cost（vehicles／nha_vehicles の4列）／store_fin_set_manual（store_pl_manual）／store_fin_set_cost_group（store_pl_settings）\n"
     "// 金額の数字は書き写さない。開くたび・🔄で正本から読み直す。ログインなし（公開キー）。\n"
     + s[head_end:])

# ブランド：札幌・那覇は HANDYMAN だけ
rep('const normBrand=b=>{const s=String(b||"").trim().toUpperCase();return (s==="HDM"||s==="HANDYMAN")?"HDM":"BUDDICA";};   // 未設定は BUDDICA（配車表と同じ）',
    'const normBrand=b=>"HDM";   // 札幌・那覇は HANDYMAN だけ')
rep('["BUDDICA","HDM"].forEach(', '["HDM"].forEach(', 3)
rep('["BUDDICA","HDM"].map(', '["HDM"].map(', 1)
# 車両リストのクラス別表：ブランド列を外す
rep('<th>クラス</th><th>BUDDICA</th><th>HANDYMAN</th><th>計</th>', '<th>クラス</th><th>計</th>')
rep("+'</small></th><td>'+nb+'</td><td>'+(l.length-nb)+'</td><td class=\"b\">'", "+'</small></th><td class=\"b\">'")
rep("'<tr class=\"tot\"><th>計</th><td>'+list.filter(v=>normBrand(v.brand)===\"BUDDICA\").length+'</td><td>'+list.filter(v=>normBrand(v.brand)===\"HDM\").length+'</td><td class=\"b\">'",
    "'<tr class=\"tot\"><th>計</th><td class=\"b\">'")

# 公開キーと店舗
rep('const VIEW_KEY="tourism-public";   // vehicle-life.js の PUBLIC_KEY と同じ（bt_view_keys name=\'vehicle_dashboard\'）',
    'const STORE=window.STORE, VIEW_KEY=window.STORE_KEY;   // store_view_keys name=\'store_console\'（ページに書く公開キー＝高松の tourism-public と同じ扱い）')
rep('sb.rpc("bt_fin_view",{p_key:VIEW_KEY}', 'sb.rpc("store_fin_view",{p_key:VIEW_KEY,p_store:STORE}')
rep('sb.rpc("bt_fin_set_vehicle_cost",{p_key:VIEW_KEY,', 'sb.rpc("store_fin_set_vehicle_cost",{p_key:VIEW_KEY,p_store:STORE,')
rep('sb.rpc("bt_fin_set_manual",{p_key:VIEW_KEY,', 'sb.rpc("store_fin_set_manual",{p_key:VIEW_KEY,p_store:STORE,', 4)
rep('sb.rpc("bt_vehicle_pl_view",{p_key:VIEW_KEY,', 'sb.rpc("store_vehicle_pl_view",{p_key:VIEW_KEY,p_store:STORE,', 3)
rep('sb.rpc("bt_class_day_view",{p_key:VIEW_KEY,', 'sb.rpc("store_class_day_view",{p_key:VIEW_KEY,p_store:STORE,', 2)
rep('rpc("bt_mtg_h2")', 'MTGH2()', 2)

# OTA 手数料：mtg_h2 のチャネル別売上から（直販以外×18%）
rep('const FEE_H=0.18, FEE_B=0.16;   // OTA手数料：HANDYMAN 18%／BUDDICA 16%（cost-cpa.html と同じ・2026-10-26 オーナー指示）',
    'const FEE_H=0.18, OTA_CH=new Set(["じゃらん","楽天","SKYTICKET","レンタカー.COM","RC","J","R","S","O","A","G","TBR","たびらい","エアトリ","GOGOOUT"]), DIRECT_CH=new Set(["自社HP","直予約","SP(スタッフ)","KEYDROP","HANDYMAN","HP","DIRECT","SP",""]), PL_UNK=new Set();   // OTA手数料：OTA 売上×18%（APP の損益と同じ許可リスト J・R・S・O・RC・G＋エアトリ A・たびらい）。mtg_h2 のチャネル名を大文字で照合。どちらにも無いチャネルは手数料に入れず PL に名前を出す')
rep('const [mtg,split,cpa,d]=await Promise.all([MTGH2(),rpc("bt_ota_brand_split"),rpc("bt_cost_cpa"),view(),loadCostGroups()]);',
    'const [mtg,d]=await Promise.all([MTGH2(),view()]); setCostGroups(d);')
i = s.index('    const SP={};(Array.isArray(split)')
j = s.index('\n', s.index("SP[m]=(+r.ota_rev||0)*FEE_H;});", i)) + 1
s = s[:i] + '    const SP={};PL_UNK.clear();Object.entries((mtg&&mtg.data)||{}).forEach(([m,o])=>{if(!/^\\d{4}-\\d{2}$/.test(m))return;let r=0;Object.entries((o&&o.chan)||{}).forEach(([c,x])=>{const k=String(c||"").trim().toUpperCase();if(OTA_CH.has(k))r+=(+(x&&x.r)||0);else if(!DIRECT_CH.has(k))PL_UNK.add(c);});SP[m]=r*FEE_H;});\n' + s[j:]
rep('支払手数料＝OTA手数料（HANDYMAN 18%・BUDDICA 16%）＋会計の支払手数料', '支払手数料＝OTA手数料（OTA 売上×18%）＋会計の支払手数料')
rep("出所：売上＝bt_mtg_h2（'+esc(PLD.gen||'')+'）・OTA手数料＝bt_ota_brand_split・会計＝bt_accounting・車両＝bt_vehicles×bt_vehicle_monthly_kpi・手入力＝bt_pl_manual。",
    "出所：売上・OTA手数料＝'+STORE+'_mtg_h2（'+esc(PLD.gen||'')+'）・会計＝'+STORE+'_accounting・車両＝車両マスタ×稼働フラグ・手入力＝store_pl_manual。'+(PL_UNK.size?'⚠️ OTAか直販か決まっていないチャネル（手数料に入れていません）：'+esc([...PL_UNK].join('・'))+'。':'')+'")
rep("出所：bt_accounting（出納帳の出金・カード）。", "出所：'+STORE+'_accounting（出納帳の出金・カード）。")
rep('クラスは HANDYMAN と BUDDICA の合算。', '')

# 費用区分（全端末共通）：store_fin_view の cost_groups を読み、1科目だけ store_fin_set_cost_group で書く
i = s.index('  const PL_COST_KEY="bt_pl_cost_groups";')
j = s.index('  function plCostGroup(account,kind){')
s = s[:i] + '''  const plCostOverrides=new Map();
  let costGroupsReady=false;
  const plainObject=value=>!!value&&typeof value==="object"&&!Array.isArray(value);
  function setCostGroups(d){
    const groups=d&&plainObject(d.cost_groups)?d.cost_groups:{};
    plCostOverrides.clear();
    for(const [account,group] of Object.entries(groups))if(group==="fixed"||group==="variable")plCostOverrides.set(account,group);
    costGroupsReady=true;
  }
  async function loadCostGroups(){try{setCostGroups(await view());}catch(error){costGroupsReady=false;}}
  // 1科目だけ書く（既定と同じ区分に戻す時は null＝その科目の切替を消す）
  async function saveCostGroup(account,group){
    if(!costGroupsReady)throw Error("not loaded");
    const g=group===(PL_FIXED.has(account)?"fixed":"variable")?null:group;
    const {error}=await sb.rpc("store_fin_set_cost_group",{p_key:VIEW_KEY,p_store:STORE,p_account:account,p_group:g});
    if(error)throw error;
  }
''' + s[j:]

# 端末保存のキーを店舗別に
rep('localStorage.getItem("bt_upc_cfg")', 'localStorage.getItem(STORE+"_upc_cfg")')
rep('localStorage.setItem("bt_upc_cfg",', 'localStorage.setItem(STORE+"_upc_cfg",')
rep('localStorage.removeItem("bt_upc_cfg")', 'localStorage.removeItem(STORE+"_upc_cfg")')

# 数値計画（このページには無い）用の関数は呼ばれないので外す
rep('return {showPLS,showFleet,showSpend,showPL,showVPL,showCPL,showUPC,summary,planFleetCosts,planPLExpenses};',
    'return {showPLS,showFleet,showSpend,showPL,showVPL,showCPL,showUPC,summary};')
i = s.index('  async function planDailyRates(')
j = s.index('  // ===== 車両別損益')
s = s[:i] + s[j:]


# ===== 協力会社車の原価（オーナー 12/04「ok」）：DB が返す pcost（協力費＝1日×返却月の予約日数・APP 配車表と同じ）を原価に足す。札幌だけ値がある =====
rep('(S[x.code]=S[x.code]||{})[x.ym]={sales:+x.sales||0,days:+x.days||0,n:+x.n||0};', '(S[x.code]=S[x.code]||{})[x.ym]={sales:+x.sales||0,days:+x.days||0,n:+x.n||0,pcost:+x.pcost||0};')
rep("const s=(S[v.code]||{})[m]||{sales:0,days:0,n:0},fr=(inFleet[v.code]||{})[m]||0,on=fr>0,cost=on?Math.round(((+v.lease_monthly||0)+(+v.insurance_annual||0))*fr):0;",
    "const s=(S[v.code]||{})[m]||{sales:0,days:0,n:0,pcost:0},fr=(inFleet[v.code]||{})[m]||0,on=fr>0,cost=(on?Math.round(((+v.lease_monthly||0)+(+v.insurance_annual||0))*fr):0)+(s.pcost||0);")
rep("if(mm){mm.n+=+x.n||0;mm.sales+=+x.sales||0;}", "if(mm){mm.n+=+x.n||0;mm.sales+=+x.sales||0;mm.cost+=+x.pcost||0;}")
rep('["売上高","auto"],["売上原価","man"],', '["売上高","auto"],["売上原価","mix",[]],')
rep('const [mtg,d]=await Promise.all([MTGH2(),view()]); setCostGroups(d);',
    'const [mtg,d,vp]=await Promise.all([MTGH2(),view(),sb.rpc("store_vehicle_pl_view",{p_key:VIEW_KEY,p_store:STORE,p_from:"2026-04-01"})]); setCostGroups(d);\n    if(vp.error)throw vp.error;   // 読めない時は協力費0のPLを黙って出さない\n    const PC={};(vp.data||[]).forEach(x=>{if(+x.pcost>0)PC[x.ym]=(PC[x.ym]||0)+(+x.pcost);});')
rep("return {sales:(mtg&&mtg.data)||{},gen:mtg&&mtg.generated,fee:SP,A:acctAgg(acct),V,MAN,manRows:man};",
    "return {sales:(mtg&&mtg.data)||{},gen:mtg&&mtg.generated,fee:SP,A:acctAgg(acct),V,MAN,manRows:man,PC};")
rep('    o["粗利"]=o["売上高"]-o["売上原価"];', '    {const pc=Math.round((D.PC&&D.PC[ym])||0);if(pc){auto["売上原価"]=(auto["売上原価"]||0)+pc;o["売上原価"]+=pc;}}\n    o["粗利"]=o["売上高"]-o["売上原価"];')
rep("・手入力＝store_pl_manual。'+(PL_UNK.size", "・手入力＝store_pl_manual。'+(STORE===\"spk\"?'売上原価の自動分＝協力会社車の協力費（1日の協力費×返却月の予約日数）。協力費の支払いを出納帳・カードにも入れると二重になります（外注費などに入る）。':'')+(PL_UNK.size")
# 増車候補：協力会社車のいるクラスは原価の形が違うので判定しない
rep("const rpd=rdays?sales/rdays:null, cost=cars.length?cars.reduce((s,v)=>s+monthlyOf(v),0)/cars.length:null;",
    "const pcar=cars.some(v=>v.partner), rpd=rdays?sales/rdays:null, cost=(cars.length&&!pcar)?cars.reduce((s,v)=>s+monthlyOf(v),0)/cars.length:null;   ")

rep('why.push(gp==null?"単価かコストが不明":', 'why.push(gp==null?(pcar?"協力会社車がいるクラスは判定しない（原価が1日いくらの協力費のため）":"単価かコストが不明"):')
rep('else if(av<P.minAv){lv="na";', 'else if(pcar){lv="na";why.push("協力会社車がいるクラスは判定しない（原価が1日いくらの協力費のため）");}\n      else if(av<P.minAv){lv="na";')

# 原価の見出し（札幌は協力費も入る）・クラス名を短く（車両名の末尾の番号を外して重ねない）
rep("VIEW_KEY=window.STORE_KEY;", 'VIEW_KEY=window.STORE_KEY, COSTL=STORE==="spk"?"リース＋保険＋協力費":"リース＋保険";')
rep('">リース＋保険</th><th class=', '">\'+COSTL+\'</th><th class=')
rep('<th>リース＋保険<small>（計）</small>', '<th>\'+COSTL+\'<small>（計）</small>')
rep('粗利＝売上−（リース＋保険）。月平均粗利', '粗利＝売上−（リース＋保険）。\'+(STORE==="spk"?\'協力会社車は協力費（1日の協力費×返却月の予約日数）も原価に入れます。\':\'\')+\'月平均粗利')
rep('<b>粗利</b>＝売上−（リース＋保険）。', '<b>粗利</b>＝売上−（リース＋保険）。\'+(STORE==="spk"?\'協力会社車は協力費も原価に入れます。\':\'\')+\'')
rep("    const vs=d.vehicles||[], classes=d.classes||[], K={};", '    const vs=d.vehicles||[], classes=(d.classes||[]).map(c=>Object.assign({},c,{name:[...new Set(String(c.name||"").split("/").map(x=>x.trim().replace(/[0-9０-９①-⑳\\s]+$/,"")).filter(Boolean))].join("/")})), K={};')


# 駐車場代は家賃ではない（オーナー 12/04「駐車場を追加してそこに入れて」「家賃ではない」）：会計の駐車場代は新しい行「駐車場代」へ。地代家賃は手入力だけ
rep('["地代家賃","mix",["駐車場代"]]', '["地代家賃","man"],["駐車場代","mix",["駐車場代"]]')

# 車検・点検は実費（オーナー 12/04「PL の車検 点検は実費を入れるので自動入力不要」）：車両リストの予算÷12／÷6 の自動をやめ、会計の車検費・点検費＋手入力に
rep('["車検","veh","shaken",["車検費"]],["点検","veh","tenken",["点検費"]]', '["車検","mix",["車検費"]],["点検","mix",["点検費"]]')
rep('const OVERLAP={"車検費":"車検","点検費":"点検","保険料":"保険料"};', 'const OVERLAP={"保険料":"保険料"};')
rep('//   車検・点検・保険・リースは②の車両リストの数字（その月の稼働車）。会計の「車検費・点検費・保険料」は②と重なるので足さない（店舗支出タブには出る）',
    '//   保険・リースは②の車両リストの数字（その月の稼働車）。車検・点検は実費（会計の車検費・点検費＋手入力）')
rep('PL のリース料・保険料・車検・点検は、この計算を月ごとの稼働車で出しています。', 'PL のリース料・保険料は、この計算を月ごとの稼働車で出しています（PL の車検・点検は実費）。')
rep('／リース料・保険料・車検・点検＝車両リストの金額×その月の稼働車', '／リース料・保険料＝車両リストの金額×その月の稼働車')

# 那覇 PL（オーナー 12/04「那覇PL 1 法定福利は15％で給与総額から自動計算 2 リースは手動 3 車検 点検は自動計算不要」）：③は全店で済み
rep('    ["販管費合計","calc"],["営業利益","calc"]];',
    '    ["販管費合計","calc"],["営業利益","calc"]];\n'
    '  const WEL_RATE=0.15;   // 那覇：法定福利費＝給与手当（会計＋各枠）×15%。リース料は手入力（オーナー 2026-12-04）\n'
    '  if(STORE==="nha")PL.forEach(r=>{if(r[0]==="法定福利費")r[1]="welf";if(r[0]==="リース料"){r[1]="man";r.length=2;}});')
rep('      else if(k==="man"){o[a]=mn(a)||0;}',
    '      else if(k==="man"){o[a]=mn(a)||0;}\n      else if(k==="welf"){o[a]=Math.round((o[SAL]||0)*WEL_RATE);auto[a]=o[a];}')
rep('(k==="auto"||k==="veh")?"a":k==="mix"?"m":"w";', '(k==="auto"||k==="veh"||k==="welf")?"a":k==="mix"?"m":"w";')
rep('(k==="auto"||k==="veh"?\' <small>自動</small>\':\'\')', '(k==="auto"||k==="veh"||k==="welf"?\' <small>自動</small>\':\'\')')
rep('／リース料・保険料＝車両リストの金額×その月の稼働車　\'',
    '\'+(STORE==="nha"?\'／法定福利費＝給与手当×15%／保険料＝車両リストの金額×その月の稼働車　\':\'／リース料・保険料＝車両リストの金額×その月の稼働車　\')')
rep('PL のリース料・保険料は、この計算を月ごとの稼働車で出しています（PL の車検・点検は実費）。',
    '\'+(STORE==="nha"?\'PL の保険料は、この計算を月ごとの稼働車で出しています（PL のリース料・車検・点検は手入力の実額）。\':\'PL のリース料・保険料は、この計算を月ごとの稼働車で出しています（PL の車検・点検は実費）。\')+\'')

# 地代家賃も枠を複数（オーナー 12/04「地代家賃は複数作れるように」）：給与枠と同じ作りを「枠のある科目」FR に一般化
rep('  const SAL="給与手当", SAL_DEF=["アルバイト","社員","本部"];',
    '  const SAL="給与手当", SAL_DEF=["アルバイト","社員","本部"];\n'
    '  // 枠のある科目（オーナー 2026-12-04「地代家賃は複数作れるように」）：科目の値＝各枠の合計（給与手当は会計分も足す）。枠は account「科目/<枠名>」\n'
    '  const FR={"給与手当":SAL_DEF,"地代家賃":[]};\n'
    '  function frNames(D,a){const n=(FR[a]||[]).slice();(D.manRows||[]).forEach(r=>{const s=String(r.account||"");if(s.indexOf(a+"/")===0){const x=s.slice(a.length+1);if(x&&n.indexOf(x)<0)n.push(x);}});return n;}')
rep('        if(a===SAL)salNames(D).forEach(n=>{const v=mn(SAL+"/"+n)||0;o[SAL+"/"+n]=v;o[a]+=v;});}',
    '        if(FR[a])frNames(D,a).forEach(n=>{const v=mn(a+"/"+n)||0;o[a+"/"+n]=v;o[a]+=v;});}')
rep('      else if(k==="man"){o[a]=mn(a)||0;}',
    '      else if(k==="man"){o[a]=mn(a)||0;if(FR[a])frNames(D,a).forEach(n=>{const v=mn(a+"/"+n)||0;o[a+"/"+n]=v;o[a]+=v;});}')
rep('(k==="man"||k==="mix")&&a!==SAL?', '(k==="man"||k==="mix")&&!FR[a]?')
rep('if((k==="man"||k==="mix")&&a!==SAL){', 'if((k==="man"||k==="mix")&&!FR[a]){')
rep('      if(a===SAL){\n        salNames(PLD).forEach(n=>{const ac=SAL+"/"+n,',
    '      if(FR[a]){\n        frNames(PLD,a).forEach(n=>{const ac=a+"/"+n,')
rep('<input id="salNew" class="fn-sal" maxlength="20" placeholder="枠の名前（例：パート）"> <button class="btn" id="salAdd">＋給与枠</button>',
    '<input class="fn-sal fn-frnew" maxlength="20" placeholder="\'+(a===SAL?\'枠の名前（例：パート）\':\'枠の名前（例：事務所・ヤード）\')+\'"> <button class="btn fn-fradd" data-fr="\'+esc(a)+\'">＋\'+(a===SAL?\'給与枠\':\'家賃枠\')+\'</button>')
rep('    $("salAdd").onclick=addSal;', '    body.querySelectorAll(".fn-fradd").forEach(b=>b.onclick=()=>addFr(b.dataset.fr,b));')
rep('  async function addSal(){\n    const el=$("salNew"), n=(el&&el.value||"").trim();',
    '  async function addFr(a,b){\n    const el=b&&b.parentNode&&b.parentNode.querySelector(".fn-frnew"), n=(el&&el.value||"").trim();')
rep('    if(salNames(PLD).indexOf(n)>=0)', '    if(frNames(PLD,a).indexOf(n)>=0)')
rep('    const b=$("salAdd"); if(b)b.disabled=true;', '    if(b)b.disabled=true;')
rep('p_ym:PL_FY+"-10",p_account:SAL+"/"+n,p_amount:null});', 'p_ym:PL_FY+"-10",p_account:a+"/"+n,p_amount:null});')
rep('PLD.manRows.push({id:data.id,ym:PL_FY+"-10",account:SAL+"/"+n,amount:null});', 'PLD.manRows.push({id:data.id,ym:PL_FY+"-10",account:a+"/"+n,amount:null});')
rep('setStatus("給与枠「"+n+"」を追加しました");', 'setStatus((a===SAL?"給与枠":"家賃枠")+"「"+n+"」を追加しました");')

# 法定福利費は社員・本部だけ×15%（オーナー 12/04「社員と本部に15%に修正 両店」）：札幌も自動に
rep('  const WEL_RATE=0.15;   // 那覇：法定福利費＝給与手当（会計＋各枠）×15%。リース料は手入力（オーナー 2026-12-04）\n'
    '  if(STORE==="nha")PL.forEach(r=>{if(r[0]==="法定福利費")r[1]="welf";if(r[0]==="リース料"){r[1]="man";r.length=2;}});',
    '  const WEL_RATE=0.15, WEL_BASE=["社員","本部"];   // 法定福利費＝給与枠の社員＋本部×15%（両店・オーナー 2026-12-04）。那覇はリース料を手入力\n'
    '  PL.forEach(r=>{if(r[0]==="法定福利費")r[1]="welf";if(STORE==="nha"&&r[0]==="リース料"){r[1]="man";r.length=2;}});')
rep('      else if(k==="welf"){o[a]=Math.round((o[SAL]||0)*WEL_RATE);auto[a]=o[a];}',
    '      else if(k==="welf"){o[a]=Math.round(WEL_BASE.reduce((s,n)=>s+(o[SAL+"/"+n]||0),0)*WEL_RATE);auto[a]=o[a];}')
rep('\'+(STORE==="nha"?\'／法定福利費＝給与手当×15%／保険料＝車両リストの金額×その月の稼働車　\':\'／リース料・保険料＝車両リストの金額×その月の稼働車　\')',
    '／法定福利費＝給与の社員・本部×15%\'+(STORE==="nha"?\'／保険料＝車両リストの金額×その月の稼働車　\':\'／リース料・保険料＝車両リストの金額×その月の稼働車　\')')

# 広告運用＝広告宣伝費×20%（オーナー 12/04「手数料にもう一段追加し 広告運用 として 広告費の20%を計上 各店」）：支払手数料の次の行・自動・変動費固定
rep('["支払手数料","auto",["支払手数料"]],', '["支払手数料","auto",["支払手数料"]],["広告運用","adop"],')
rep('  const WEL_RATE=0.15, WEL_BASE=["社員","本部"];',
    '  const AD_OP=0.2;   // 広告運用＝広告宣伝費×20%（各店・オーナー 2026-12-04「手数料にもう一段追加し 広告運用 として 広告費の20%を計上」）\n  const WEL_RATE=0.15, WEL_BASE=["社員","本部"];')
rep('      else if(k==="welf"){', '      else if(k==="adop"){o[a]=Math.round((o["広告宣伝費"]||0)*AD_OP);auto[a]=o[a];}\n      else if(k==="welf"){')
rep('(k==="auto"||k==="veh"||k==="welf")?"a"', '(k==="auto"||k==="veh"||k==="welf"||k==="adop")?"a"')
rep('(k==="auto"||k==="veh"||k==="welf"?\' <small>自動</small>\'', '(k==="auto"||k==="veh"||k==="welf"||k==="adop"?\' <small>自動</small>\'')
rep("(group?' '+plCostSelect(a,group):'')", "(group?' '+(k===\"adop\"?plCostBadge(group):plCostSelect(a,group)):'')")
rep('＋会計の支払手数料／法定福利費', '＋会計の支払手数料／広告運用＝広告宣伝費×20%／法定福利費')


# リース料の枠（オーナー 12/04「札幌 那覇 リース に追加枠を」）：リース料＝車両リストの自動分（那覇は手入力）＋各枠。親の行はそのまま
rep('  const FR={"給与手当":SAL_DEF,"地代家賃":[]};',
    '  const FR={"給与手当":SAL_DEF,"地代家賃":[],"リース料":[]};   // リース料の枠（オーナー 2026-12-04「札幌 那覇 リース に追加枠を」）：リース料＝車両リストの自動分（那覇は手入力）＋各枠')
rep('      else if(k==="veh"){o[a]=Math.round(vc[x])+ac(y);auto[a]=o[a];}',
    '      else if(k==="veh"){o[a]=Math.round(vc[x])+ac(y);auto[a]=o[a];if(FR[a])frNames(D,a).forEach(n=>{const v=mn(a+"/"+n)||0;o[a+"/"+n]=v;o[a]+=v;});}')
rep('(k==="man"||k==="mix")&&!FR[a]', '(k==="man"||k==="mix")&&(!FR[a]||a==="リース料")', 2)
rep("(a===SAL?'枠の名前（例：パート）':'枠の名前（例：事務所・ヤード）')", "(a===SAL?'枠の名前（例：パート）':a===\"リース料\"?'枠の名前（例：社用車・送迎車）':'枠の名前（例：事務所・ヤード）')")
rep("(a===SAL?'給与枠':'家賃枠')", "(a===SAL?'給与枠':a===\"リース料\"?'リース枠':'家賃枠')")
rep('setStatus((a===SAL?"給与枠":"家賃枠")', 'setStatus((a===SAL?"給与枠":a==="リース料"?"リース枠":"家賃枠")')


# 売上高の追加枠（オーナー 12/04「OTA手数料などに関連しない 他の数字とも関連しない 売上高の追加」）：売上高にだけ足す（OTA手数料・広告運用・法定福利費は変わらない）
rep('const FR={"給与手当":SAL_DEF,"地代家賃":[],"リース料":[]};', 'const FR={"給与手当":SAL_DEF,"地代家賃":[],"リース料":[],"売上高":[]};')
rep('      if(k==="auto"){o[a]=a==="売上高"?((D.sales[ym]&&D.sales[ym].tot_r)||0):Math.round(D.fee[ym]||0)+ac(x);auto[a]=o[a];}',
    '      if(k==="auto"){o[a]=a==="売上高"?((D.sales[ym]&&D.sales[ym].tot_r)||0):Math.round(D.fee[ym]||0)+ac(x);auto[a]=o[a];\n        if(FR[a])frNames(D,a).forEach(n=>{const v=mn(a+"/"+n)||0;o[a+"/"+n]=v;o[a]+=v;});}   // 売上高の追加枠（オーナー 2026-12-04「OTA手数料などに関連しない 他の数字とも関連しない 売上高の追加」）：売上高にだけ足す。OTA手数料は予約の売上から別に出すので変わらない')
rep(":a===\"リース料\"?'枠の名前（例：社用車・送迎車）':", ":a===\"リース料\"?'枠の名前（例：社用車・送迎車）':a===\"売上高\"?'枠の名前（例：物販・その他売上）':")
rep(":a===\"リース料\"?'リース枠':'家賃枠')", ":a===\"リース料\"?'リース枠':a===\"売上高\"?'売上枠':'家賃枠')")
rep(':a==="リース料"?"リース枠":"家賃枠")', ':a==="リース料"?"リース枠":a==="売上高"?"売上枠":"家賃枠")')

rep("Object.keys(PLD.MAN).forEach(id=>{if(id.indexOf(pre)!==0)return;const ac=id.slice(pre.length);if(PLD.MAN[nx+':'+ac]!=null)",
    "Object.keys(PLD.MAN).forEach(id=>{if(id.indexOf(pre)!==0)return;const ac=id.slice(pre.length);if(ac.indexOf(\"売上高/\")===0)return;if(PLD.MAN[nx+':'+ac]!=null)")   # 翌月へコピーは支出だけ
rep("売上高＝サマリと同じ（返却月・予約＋予約外）", "売上高＝サマリと同じ（返却月・予約＋予約外）＋売上枠（手入力）")

left = [m.group(0) for m in re.finditer(r'bt_[a-z_0-9]+|BUDDICA|tourism', s)]
open(dst, "w", encoding="utf-8").write(s)
print("残り:", sorted(set(left)))
