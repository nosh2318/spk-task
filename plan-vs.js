// 🎯 計画対比（2026-12-15 代表）：事業計画PDFの「損益計算書（月次推移）」と同じ試算表の形で、各科目に 計画・実績・差異 を並べる。
// 実績はリアルタイム（📒PLタブと同じ計算＝FIN.plActual）。売上は補償・オプション・公式など今年度の指標も。支出は計画を超えた月を赤。
// 計画＝store_plan_target（来期事業計画PLの店の数字を税込に換算：給与・法定福利・保険料・租税公課はそのまま、他は×1.1）。
window.PLANVS=(function(){
  const STORE=window.STORE, KEY=window.STORE_KEY, $=id=>document.getElementById(id);
  const esc=s=>String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const n0=n=>n==null||!isFinite(n)?'—':(n<0?'△':'')+Math.abs(Math.round(n)).toLocaleString();
  const pct=n=>n==null||!isFinite(n)?'—':(Math.round(n*1000)/10).toFixed(1)+'%';
  const MONTHS=["2026-11","2026-12","2027-01","2027-02","2027-03","2027-04","2027-05","2027-06","2027-07","2027-08","2027-09","2027-10"];
  const jst=()=>new Date(Date.now()+9*3600e3), ymNow=()=>{const d=jst();return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0');};
  const addYm=(ym,n)=>{let y=+ym.slice(0,4),m=+ym.slice(5)-1+n;y+=Math.floor(m/12);m=((m%12)+12)%12;return y+'-'+String(m+1).padStart(2,'0');};
  let S=null;

  async function load(){
    const [pv,act]=await Promise.all([sb.rpc("store_plan_view",{p_key:KEY,p_store:STORE}),FIN.plActual()]);
    if(pv.error)throw pv.error;
    return {T:pv.data.targets||{},K:pv.data.kpi||{},gen:act.gen||pv.data.generated,sales:act.sales||{},A:{},act};
  }
  const T=(it,m)=>{const v=S.T[it]&&S.T[it][m];return v==null?null:+v;};
  // 2026-12-15 代表「なぜ計画の数字を変えるの？」→ 計画は共有した事業計画（税抜）のまま。実績（PLは税込）を税抜に直して比べる。
  // 給与・法定福利・保険料・租税公課・減価償却などは消費税がかからないのでそのまま、他は÷1.1
  const NOTAX=new Set(["給与手当","賞与","賞与引当金繰入額","法定福利費","福利厚生費","保険料","租税公課","減価償却費"]);
  const ex=(k,v)=>(v==null?v:(NOTAX.has(k)||k.indexOf("給与手当/")===0?v:Math.round(v/1.1)));
  const A=m=>{if(S.A[m])return S.A[m];const o=S.act.month(m),x={};Object.keys(o).forEach(k=>{if(typeof o[k]==="number")x[k]=ex(k,o[k]);});
    const sga=FIN.PLROWS.filter(([a,k])=>k!=="calc"&&a!=="売上高"&&a!=="売上原価").reduce((t,[a])=>t+(x[a]||0),0);
    x["粗利"]=(x["売上高"]||0)-(x["売上原価"]||0);x["販管費合計"]=sga;x["営業利益"]=x["粗利"]-sga;x._cost=(x["売上原価"]||0)+sga;return S.A[m]=x;};
  const kp=m=>{const k=S.K[m]||{},o={};Object.keys(k).forEach(j=>{o[j]=['n','ins','noc','off_n','opt_n'].includes(j)?k[j]:Math.round((+k[j]||0)/1.1);});return o;};
  const util=m=>{const u=(S.sales[m]&&S.sales[m].util)||{};let rd=0,ad=0;Object.values(u).forEach(x=>{rd+=+x.rd||0;ad+=+x.ad||0;});return ad?rd/ad:null;};
  const offPrev=m=>{const p=S.sales[addYm(m,-12)];if(!p)return null;let r=0;Object.entries(p.chan||{}).forEach(([c,x])=>{if(["自社HP","HANDYMAN","直予約"].includes(c))r+=+x.r||0;});return Math.round(r/1.1);};
  function costItems(){return FIN.PLROWS.filter(([a,k])=>k!=="calc"&&a!=="売上高"&&a!=="売上原価").map(([a])=>a).filter(a=>S.T[a]||MONTHS.some(m=>(A(m)[a]||0)!==0));}

  // 1科目＝3行（計画・実績・差異）。kind: sales・profit（届かないと赤）／cost（超えると赤）
  function block(name,tf,af,kind,o){
    o=o||{};const now=ymNow();
    const ts=MONTHS.map(tf), as=MONTHS.map(af);
    const tY=ts.every(v=>v==null)?null:ts.reduce((s,v)=>s+(v||0),0), aY=as.reduce((s,v)=>s+(v||0),0);
    const sY=MONTHS.reduce((s,m)=>s+(T("売上高",m)||0),0);
    const bad=(t,a)=>{if(t==null||a==null)return false;const d=a-t;return kind==="cost"?d>0:d<0;};
    const cls=(t,a)=>t==null||a==null||a===t?'':(bad(t,a)?'pv-ng':'pv-ok');
    let h='<tr class="pv-p'+(o.b?' pv-b':'')+'"><td class="pv-n'+(o.sub?' pv-sub':'')+'" rowspan="3">'+esc(name)+(o.note?'<div class="pv-note">'+esc(o.note)+'</div>':'')+'</td><td class="pv-k">計画</td>'+ts.map(v=>'<td>'+n0(v)+'</td>').join('')+'<td>'+n0(tY)+'</td><td>'+(o.share&&sY&&tY!=null?pct(tY/sY):'')+'</td></tr>';
    h+='<tr class="pv-a'+(o.b?' pv-b':'')+'"><td class="pv-k">実績</td>'+as.map((v,i)=>'<td class="'+(MONTHS[i]>now?'pv-fut':'')+'">'+n0(v)+'</td>').join('')+'<td>'+n0(aY)+'</td><td>'+(tY>0?pct(aY/tY):'')+'</td></tr>';
    h+='<tr class="pv-d"><td class="pv-k">差異</td>'+as.map((v,i)=>{const t=ts[i];if(t==null||MONTHS[i]>now)return '<td>—</td>';return '<td class="'+cls(t,v)+'">'+(v-t>0?'+':'')+n0(v-t)+(kind==="cost"&&bad(t,v)?' ⚠️':'')+'</td>';}).join('')+(()=>{let tt=0,aa=0,any=false;MONTHS.forEach((m,i)=>{if(m<=now&&ts[i]!=null){tt+=ts[i];aa+=as[i]||0;any=true;}});return '<td class="'+(any?cls(tt,aa):'')+'">'+(any?(aa-tt>0?'+':'')+n0(aa-tt):'—')+'</td><td class="pv-note">今月までの差異</td>';})()+'</tr>';
    return h;
  }
  function rateRow(name,tf,af,note){
    const now=ymNow();
    return '<tr class="pv-p"><td class="pv-n" rowspan="2">'+esc(name)+(note?'<div class="pv-note">'+esc(note)+'</div>':'')+'</td><td class="pv-k">計画</td>'+MONTHS.map(m=>'<td>'+(tf(m)==null?'—':pct(tf(m)))+'</td>').join('')+'<td></td><td></td></tr>'+
      '<tr class="pv-a pv-d"><td class="pv-k">実績</td>'+MONTHS.map(m=>{const t=tf(m),a=af(m);const c=t==null||a==null?'':(a>=t?'pv-ok':'pv-ng');return '<td class="'+c+(m>now?' pv-fut':'')+'">'+pct(a)+'</td>';}).join('')+'<td></td><td></td></tr>';
  }
  function cntRow(name,af){
    const now=ymNow(),as=MONTHS.map(af);
    return '<tr class="pv-p pv-d"><td class="pv-n">'+esc(name)+'</td><td class="pv-k">実績</td>'+as.map((v,i)=>'<td class="'+(MONTHS[i]>now?'pv-fut':'')+'">'+(v==null?'—':Math.round(v).toLocaleString())+'</td>').join('')+'<td>'+as.reduce((s,v)=>s+(v||0),0).toLocaleString()+'</td><td></td></tr>';
  }
  const sec=t=>'<tr class="pv-sec"><td colspan="16">'+esc(t)+'</td></tr>';

  function render(){
    const now=ymNow(), ci=costItems();
    const sgaT=m=>ci.reduce((s,i)=>s+(T(i,m)||0),0);
    const costT=m=>(T("売上原価",m)||0)+sgaT(m);
    const over=["売上原価"].concat(ci).filter(a=>T(a,now)!=null&&(A(now)[a]||0)>(T(a,now)||0)).map(a=>a+' +'+n0((A(now)[a]||0)-(T(a,now)||0))+'円');
    let h='<div class="pv-title"><b>損益計算書（月次推移）</b>　2026/11〜2027/10　'+(STORE==="nha"?"那覇店":"札幌店")+'　（税抜）（単位：円）</div>';
    h+='<div class="pv-alert'+(over.length?'':' ok')+'">'+(over.length?'⚠️ 今月（'+(+now.slice(5))+'月）計画を超えている支出：'+over.map(esc).join('／'):'✅ 今月（'+(+now.slice(5))+'月）は、どの支出も計画の範囲内です')+'</div>';
    h+='<div class="fn-scroll"><table class="pv"><tr><th class="pv-n">科目</th><th></th>'+MONTHS.map(m=>'<th'+(m===now?' class="pv-now"':'')+'>'+(+m.slice(5))+'月</th>').join('')+'<th>合計</th><th>構成比／達成率</th></tr>';
    h+=sec("売上");
    h+=block("基本料金",m=>T("#基本料金",m),m=>kp(m).base,"sales",{sub:1});
    h+=block("補償・オプション",m=>T("#補償オプション",m),m=>{const k=kp(m);return k.opt==null?null:k.opt-(k.ins_up||0)-(k.dlv_up||0);},"sales",{sub:1,note:"値上げ分・デリバリー料の改定分を除いた額"});
    h+=block("補償料金の改定による増収",m=>T("#補償改定",m),m=>kp(m).ins_up,"sales",{sub:1,note:"実績＝12/12以降に入った予約の日数×値上げ幅（免責+550円・安心ワイドパック"+(STORE==="nha"?"+850円":"+350円")+"）"});
    h+=block(STORE==="nha"?"デリバリー料の改定による増収":"デリバリー料の新設による増収",m=>T("#デリバリー改定",m),m=>kp(m).dlv_up,"sales",{sub:1,note:STORE==="nha"?"実績＝12/12以降の公式予約のお届け・回収 各+500円":"実績＝12/14以降に入った予約 1予約+1,000円"});
    h+=block("公式予約の獲得増",m=>T("#公式獲得",m),m=>{const p=offPrev(m);return p==null||m>ymNow()?null:(kp(m).off_r||0)-p;},"sales",{sub:1,note:"実績＝公式サイトの売上−前年同月の公式売上（2027年2月から）"});
    h+=block("【売上高合計】",m=>T("売上高",m),m=>A(m)["売上高"]||0,"sales",{b:1,share:1,note:"予約＋予約外"});
    if(S.T["売上原価"]||MONTHS.some(m=>A(m)["売上原価"]))h+=block("【売上原価】",m=>T("売上原価",m),m=>A(m)["売上原価"]||0,"cost",{b:1,share:1});
    h+=block("【売上総利益】",m=>(T("売上高",m)||0)-(T("売上原価",m)||0),m=>A(m)["粗利"]||0,"profit",{b:1,share:1});
    h+=sec("販売費及び一般管理費");
    const MNT=["整備費用","点検","車検"];   // 代表 2026-12-15「整備費用も 修理 点検 車検 に分解」（全店共通）
    const sumT=(ks,m)=>{let v=0,any=false;ks.forEach(k=>{const x=T(k,m);if(x!=null){v+=x;any=true;}});return any?v:null;};
    ci.forEach(a=>{
      if(a==="点検"||a==="車検")return;
      if(a==="整備費用"){
        h+=block("整備費用",m=>sumT(MNT,m),m=>MNT.reduce((v,k)=>v+(A(m)[k]||0),0),"cost",{share:1,note:"修理＋点検＋車検"});
        h+=block("修理",m=>T("整備費用",m),m=>A(m)["整備費用"]||0,"cost",{sub:1});
        h+=block("点検",m=>T("点検",m),m=>A(m)["点検"]||0,"cost",{sub:1});
        h+=block("車検",m=>T("車検",m),m=>A(m)["車検"]||0,"cost",{sub:1});
        return;}
      h+=block(a,m=>T(a,m),m=>A(m)[a]||0,"cost",{share:1});
      if(a==="給与手当"){   // 代表 2026-12-15「給与はアルバイトと固定を分解」
        h+=block("アルバイト",m=>T("給与手当/アルバイト",m),m=>A(m)["給与手当/アルバイト"]||0,"cost",{sub:1});
        h+=block("固定給（社員）",m=>T("給与手当/社員",m),m=>A(m)["給与手当/社員"]||0,"cost",{sub:1});
        const oth=m=>(A(m)["給与手当"]||0)-(A(m)["給与手当/アルバイト"]||0)-(A(m)["給与手当/社員"]||0);
        if(MONTHS.some(m=>oth(m)!==0))h+=block("その他（本部・会計の給与手当）",()=>null,oth,"cost",{sub:1,note:"計画に無い分"});
      }});
    h+=block("【販売費及び一般管理費合計】",m=>T("#販管費合計",m)!=null?T("#販管費合計",m):sgaT(m),m=>A(m)["販管費合計"]||0,"cost",{b:1,share:1});
    h+=block("【営業利益】",m=>T("#営業利益",m)!=null?T("#営業利益",m):(T("売上高",m)||0)-costT(m),m=>A(m)["営業利益"]||0,"profit",{b:1,share:1});
    h+=sec("今年度の指標");
    h+=cntRow("件数",m=>kp(m).n);
    h+=block("公式サイトの売上",m=>null,m=>kp(m).off_r,"sales",{});
    h+=rateRow("補償の加入率（免責以上）",()=>null,m=>{const k=kp(m);return k.n?k.ins/k.n:null;});
    h+=rateRow("安心ワイドパックの加入率",()=>null,m=>{const k=kp(m);return k.n?k.noc/k.n:null;});
    h+=rateRow("稼働率",()=>0.5,util,"計画50%（全店・全月）");
    h+='</table></div>';
    h+='<div class="fn-note">計画＝共有した来期事業計画（2026/11〜2027/10）の店の数字そのまま（税抜）。実績＝📒PLタブと同じ計算（税込）を税抜に直したもの（給与・法定福利費・保険料・租税公課はそのまま、他は÷1.1）。'+
      '差異＝実績−計画（今月まで。合計の差異も今月までの合計）。支出は計画を超えると赤（⚠️）、売上・利益は計画に届かないと赤。右端は、計画の行が構成比（年間の売上高に対する割合）、実績の行が達成率（年間の計画に対する実績）。今月より先の実績（薄い字）は、今入っている予約の分。更新：'+esc(S.gen||'')+'</div>';
    $("finPV").innerHTML=h;
  }
  async function show(){
    const body=$("finPV");body.innerHTML='<div class="fn-empty">読み込み中…</div>';
    $("pvReload").onclick=show;
    try{S=await load();render();}
    catch(e){body.innerHTML='<div class="fn-empty">読み込めませんでした：'+esc(e.message||e)+'</div>';}
  }
  return {show};
})();
