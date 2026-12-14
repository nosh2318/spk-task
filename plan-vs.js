// 🎯 計画対比（2026-12-15 代表「事業計画PDFの仕様に、目標と実績が並び実績はリアルタイムで更新され、達成率と差異が見えるものに。売上は補償・デリバリー・公式など今年度の指標を可視化。支出も全て出てるのでリアルタイムで足が出たところがわかる仕様に」）
// 目標＝store_plan_target（来期事業計画PL 2026/11〜2027/10 の店の数字。PLと比べるため税込に換算：給与・法定福利・保険料・租税公課はそのまま、他は×1.1）
// 実績＝PLタブと同じ計算（FIN.plActual）＋予約の内訳（store_plan_view の kpi）。開くたび・🔄で正本から読み直す。
window.PLANVS=(function(){
  const STORE=window.STORE, KEY=window.STORE_KEY, $=id=>document.getElementById(id);
  const esc=s=>String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const yen=n=>n==null||!isFinite(n)?'—':(n<0?'−':'')+'¥'+Math.abs(Math.round(n)).toLocaleString();
  const pct=n=>n==null||!isFinite(n)?'—':(Math.round(n*1000)/10)+'%';
  const MONTHS=["2026-11","2026-12","2027-01","2027-02","2027-03","2027-04","2027-05","2027-06","2027-07","2027-08","2027-09","2027-10"];
  const jst=()=>new Date(Date.now()+9*3600e3), ymNow=()=>{const d=jst();return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0');};
  const ml=m=>(+m.slice(5))+'月';
  const addYm=(ym,n)=>{let y=+ym.slice(0,4),m=+ym.slice(5)-1+n;y+=Math.floor(m/12);m=((m%12)+12)%12;return y+'-'+String(m+1).padStart(2,'0');};
  let S=null, sel=null;

  async function load(){
    const [pv,act]=await Promise.all([sb.rpc("store_plan_view",{p_key:KEY,p_store:STORE}),FIN.plActual()]);
    if(pv.error)throw pv.error;
    return {T:pv.data.targets||{},K:pv.data.kpi||{},gen:act.gen||pv.data.generated,sales:act.sales||{},A:{},act};
  }
  const T=(it,m)=>{const v=S.T[it]&&S.T[it][m];return v==null?null:+v;};
  function actual(m){if(!S.A[m])S.A[m]=S.act.month(m);return S.A[m];}
  // 終わった月まで（当月は途中）。選んだ月までの合計を「累計」にする
  function range(m){const i=MONTHS.indexOf(m);return MONTHS.slice(0,i+1);}
  const sumT=(it,ms)=>{let s=0,any=false;ms.forEach(m=>{const v=T(it,m);if(v!=null){s+=v;any=true;}});return any?s:null;};
  const sumA=(f,ms)=>ms.reduce((s,m)=>s+(f(m)||0),0);

  // 売上の指標（目標は事業計画の売上の内訳）
  function kp(m){return S.K[m]||{};}
  function util(m){const u=(S.sales[m]&&S.sales[m].util)||{};let rd=0,ad=0;Object.values(u).forEach(x=>{rd+=+x.rd||0;ad+=+x.ad||0;});return ad?rd/ad:null;}
  function offPrev(m){const p=S.sales[addYm(m,-12)];if(!p)return null;let r=0;Object.entries(p.chan||{}).forEach(([c,x])=>{if(["自社HP","HANDYMAN","直予約"].includes(c))r+=+x.r||0;});return r;}
  const SALES=[
    {n:"売上高（税込）",t:m=>T("売上高",m),a:m=>actual(m)["売上高"],b:1},
    {n:"└ 基本料金",t:m=>T("#基本料金",m),a:m=>kp(m).base},
    {n:"└ 補償・オプション（補償・デリバリー料を含む）",t:m=>{const a=T("#補償オプション",m);return a==null?null:a+(T("#補償改定",m)||0)+(T("#デリバリー改定",m)||0);},a:m=>kp(m).opt,note:"うち補償の値上げ分・デリバリー料の改定分の目標を含む"},
    {n:"└ 公式サイトの売上",t:m=>{const p=offPrev(m);return p==null?null:p+(T("#公式獲得",m)||0);},a:m=>kp(m).off_r,note:"目標＝前年同月の公式売上＋新サイトでの獲得増（前年のデータがある2027年2月から）"},
    {n:"件数",t:()=>null,a:m=>kp(m).n,cnt:1},
    {n:"補償の加入率（免責以上）",t:()=>null,a:m=>{const k=kp(m);return k.n?k.ins/k.n:null;},rate:1},
    {n:"安心ワイドパックの加入率",t:()=>null,a:m=>{const k=kp(m);return k.n?k.noc/k.n:null;},rate:1},
    {n:"稼働率",t:()=>0.5,a:util,rate:1,note:"目標50%（全店・全月）"}];

  function rowSales(r,m,ms){
    const ta=r.t(m),aa=r.a(m);
    let tc=null,ac=null;
    if(!r.rate){tc=0;let any=false;ms.forEach(x=>{const v=r.t(x);if(v!=null){tc+=v;any=true;}});if(!any)tc=null;ac=sumA(r.a,ms);}
    const f=r.rate?pct:(r.cnt?(n=>n==null?'—':Math.round(n).toLocaleString()+'件'):yen);
    const cell=(t,a)=>{const d=(t!=null&&a!=null)?a-t:null,rt=(t&&a!=null)?a/t:null,cls=d==null?'':(d>=0?'pv-ok':'pv-ng');
      return '<td>'+f(t)+'</td><td><b>'+f(a)+'</b></td><td class="'+cls+'">'+(d==null?'—':(r.rate?(d>=0?'+':'−')+Math.abs(Math.round(d*1000)/10)+'pt':(d>=0?'+':'')+f(d)))+'</td><td class="'+cls+'">'+(r.rate?'—':pct(rt))+'</td>';};
    return '<tr'+(r.b?' class="pv-b"':'')+'><td class="pv-n">'+esc(r.n)+(r.note?'<div class="pv-note">'+esc(r.note)+'</div>':'')+'</td>'+cell(ta,aa)+(r.rate?'<td colspan="4" class="pv-mute">—</td>':cell(tc,ac))+'</tr>';
  }
  // 支出：計画の科目＋実績が出ている科目。足が出た（実績＞目標）は赤
  function costItems(){
    const rows=FIN.PLROWS.filter(([a,k])=>k!=="calc"&&a!=="売上高").map(([a])=>a);
    return rows.filter(a=>S.T[a]||MONTHS.some(m=>(actual(m)[a]||0)!==0));
  }
  function rowCost(a,m,ms,bold){
    const t=a==="販管費合計"||a==="営業利益"||a==="粗利"?null:T(a,m);
    const calcT=(x)=>{if(a==="販管費合計")return costItems().filter(i=>i!=="売上原価").reduce((s,i)=>s+(T(i,x)||0),0);if(a==="粗利")return (T("売上高",x)||0)-(T("売上原価",x)||0);if(a==="営業利益")return (T("売上高",x)||0)-costItems().reduce((s,i)=>s+(T(i,x)||0),0);return T(a,x)||0;};
    const ta=t!=null?t:calcT(m), aa=actual(m)[a]||0;
    const tc=ms.reduce((s,x)=>s+calcT(x),0), ac=sumA(x=>actual(x)[a],ms);
    const isProfit=a==="粗利"||a==="営業利益";
    const cell=(tv,av)=>{const d=av-tv;const over=isProfit?d<0:d>0;const cls=d===0?'':(over?'pv-ng':'pv-ok');
      const rt=tv>0?av/tv:null;   // 目標がマイナス（赤字計画）の月は率を出さない
      return '<td>'+yen(tv)+'</td><td><b>'+yen(av)+'</b></td><td class="'+cls+'">'+(d>=0?'+':'')+yen(d)+(over&&!isProfit?' ⚠️':'')+'</td><td class="'+cls+'">'+pct(rt)+'</td>';};
    return '<tr'+(bold?' class="pv-b"':'')+'><td class="pv-n">'+esc(a)+'</td>'+cell(ta,aa)+cell(tc,ac)+'</tr>';
  }
  // 年間サマリ（2026-12-15 代表「年間サマリを追加」）：主な科目を12か月＋年間で。今月より先の実績は入っている予約まで
  function yearSummary(now){
    const ci=costItems();
    const costT=x=>ci.reduce((s,i)=>s+(T(i,x)||0),0);
    const items=[
      {n:"売上高（税込）",t:m=>T("売上高",m),a:m=>actual(m)["売上高"]||0},
      {n:"補償・オプション",t:SALES[2].t,a:m=>kp(m).opt||0},
      {n:"公式サイトの売上",t:SALES[3].t,a:m=>kp(m).off_r||0},
      {n:"支出合計",t:costT,a:m=>actual(m)._cost||0,cost:1},
      {n:"営業利益",t:m=>(T("売上高",m)||0)-costT(m),a:m=>actual(m)["営業利益"]||0,b:1}];
    let h='<h3 class="pv-h">年間サマリ（2026年11月〜2027年10月）</h3><div class="fn-scroll"><table class="pv pv-y"><tr><th class="pv-n">科目</th><th></th>'+MONTHS.map(m=>'<th'+(m===now?' class="pv-now"':'')+'>'+ml(m)+(m>now?'<div class="pv-note">予約分</div>':'')+'</th>').join('')+'<th>年間</th><th>年間の進捗</th></tr>';
    items.forEach(it=>{
      const ts=MONTHS.map(it.t),as=MONTHS.map(it.a);
      const tY=ts.every(v=>v==null)?null:ts.reduce((s,v)=>s+(v||0),0), aY=as.reduce((s,v)=>s+(v||0),0);
      const prog=(tY&&tY>0)?aY/tY:null;
      const dcls=(t,a)=>{if(t==null)return '';const d=a-t;const bad=it.cost?d>0:d<0;return d===0?'':(bad?'pv-ng':'pv-ok');};
      h+='<tr class="pv-yt'+(it.b?' pv-b':'')+'"><td class="pv-n" rowspan="3">'+esc(it.n)+'</td><td class="pv-k">目標</td>'+ts.map(v=>'<td>'+yen(v)+'</td>').join('')+'<td>'+yen(tY)+'</td><td rowspan="3" class="'+(prog==null?'':'pv-big')+'">'+pct(prog)+'<div class="pv-note">年間目標に対する実績</div></td></tr>';
      h+='<tr><td class="pv-k">実績</td>'+as.map((v,i)=>'<td><b>'+yen(v)+'</b></td>').join('')+'<td><b>'+yen(aY)+'</b></td></tr>';
      h+='<tr class="pv-yd"><td class="pv-k">差異</td>'+as.map((v,i)=>{const t=ts[i];return '<td class="'+dcls(t,v)+'">'+(t==null?'—':(v-t>=0?'+':'')+yen(v-t))+'</td>';}).join('')+'<td class="'+dcls(tY,aY)+'">'+(tY==null?'—':(aY-tY>=0?'+':'')+yen(aY-tY))+'</td></tr>';
    });
    return h+'</table></div>';
  }
  function render(){
    const now=ymNow();
    const m=sel, ms=range(m), part=m>=now;
    const head='<tr><th rowspan="2" class="pv-n">科目</th><th colspan="4">'+ml(m)+(part?'（途中・入っている予約まで）':'')+'</th><th colspan="4">累計（11月〜'+ml(m)+'）</th></tr><tr>'+['目標','実績','差異','達成率','目標','実績','差異','達成率'].map(x=>'<th>'+x+'</th>').join('')+'</tr>';
    let h=yearSummary(now)+'<h3 class="pv-h">月ごとの目標と実績</h3><div class="pv-months">'+MONTHS.map(x=>'<button class="pv-m'+(x===m?' on':'')+(x===now?' now':'')+'" data-m="'+x+'">'+ml(x)+'</button>').join('')+'</div>';
    // 足が出ている科目（選んだ月）
    const over=costItems().filter(a=>{const t=T(a,m)||0,v=actual(m)[a]||0;return v>t;}).map(a=>a+' '+yen((actual(m)[a]||0)-(T(a,m)||0)));
    h+='<div class="pv-alert'+(over.length?'':' ok')+'">'+(over.length?'⚠️ '+ml(m)+'に目標を超えている支出：'+over.map(esc).join('／'):'✅ '+ml(m)+'は、どの支出も目標の範囲内です')+'</div>';
    h+='<h3 class="pv-h">売上と今年度の指標</h3><div class="fn-scroll"><table class="pv">'+head+SALES.map(r=>rowSales(r,m,ms)).join('')+'</table></div>';
    const ci=costItems();
    h+='<h3 class="pv-h">支出と利益</h3><div class="fn-scroll"><table class="pv">'+head+
      (ci.includes("売上原価")?rowCost("売上原価",m,ms):'')+rowCost("粗利",m,ms,1)+
      ci.filter(a=>a!=="売上原価").map(a=>rowCost(a,m,ms)).join('')+rowCost("販管費合計",m,ms,1)+rowCost("営業利益",m,ms,1)+'</table></div>';
    h+='<div class="fn-note">目標＝来期事業計画（2026/11〜2027/10）の'+(STORE==="nha"?"那覇":"札幌")+'店の数字を、PLと同じ税込に直したもの（給与・法定福利費・保険料・租税公課はそのまま、他は×1.1）。実績＝📒PLタブと同じ計算（売上は返却月の予約＋予約外、支出は出納帳・カード・車両マスタ・手入力）。'+
      '差異は実績−目標。支出は目標を超えると赤（⚠️）、売上・利益は目標に届かないと赤。売上の内訳と加入率は返却月の予約から。更新：'+esc(S.gen||'')+'</div>';
    $("finPV").innerHTML=h;
    document.querySelectorAll("#finPV .pv-m").forEach(b=>b.onclick=()=>{sel=b.dataset.m;render();});
  }
  async function show(){
    const body=$("finPV");body.innerHTML='<div class="fn-empty">読み込み中…</div>';
    $("pvReload").onclick=show;
    try{S=await load();const now=ymNow();if(!sel)sel=MONTHS.includes(now)?now:(now<MONTHS[0]?MONTHS[0]:MONTHS[11]);render();}
    catch(e){body.innerHTML='<div class="fn-empty">読み込めませんでした：'+esc(e.message||e)+'</div>';}
  }
  return {show};
})();
