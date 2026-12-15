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
    const tY=ts.every(v=>v==null)?null:ts.reduce((s,v)=>s+(v||0),0), aY=as.every(v=>v==null)?null:as.reduce((s,v)=>s+(v||0),0);
    const sY=MONTHS.reduce((s,m)=>s+(T("売上高",m)||0),0);
    const bad=(t,a)=>{if(t==null||a==null)return false;const d=a-t;return kind==="cost"?d>0:d<0;};
    const cls=(t,a)=>t==null||a==null||a===t?'':(bad(t,a)?'pv-ng':'pv-ok');
    const sc=o.sub?' pv-s':'';
    let h='<tr class="'+(o.sub?'pv-s pv-s1':'pv-p')+(o.b?' pv-b':'')+'"><td class="pv-n'+(o.sub?' pv-sub':'')+'" rowspan="3">'+(o.sub?'└ ':'')+esc(name)+(o.note?'<div class="pv-note">'+esc(o.note)+'</div>':'')+'</td><td class="pv-k">計画</td>'+ts.map(v=>'<td>'+n0(v)+'</td>').join('')+'<td>'+n0(tY)+'</td><td>'+(o.share&&sY&&tY!=null?pct(tY/sY):'')+'</td></tr>';
    h+='<tr class="pv-a'+sc+(o.b?' pv-b':'')+'"><td class="pv-k">実績</td>'+as.map((v,i)=>'<td class="'+(MONTHS[i]>now?'pv-fut':'')+'">'+n0(v)+'</td>').join('')+'<td>'+n0(aY)+'</td><td>'+(tY>0?pct(aY/tY):'')+'</td></tr>';
    h+='<tr class="pv-d'+sc+'"><td class="pv-k">差異</td>'+as.map((v,i)=>{const t=ts[i];if(t==null||MONTHS[i]>now)return '<td>—</td>';return '<td class="'+cls(t,v)+'">'+(v-t>0?'+':'')+n0(v-t)+(kind==="cost"&&bad(t,v)?' ⚠️':'')+'</td>';}).join('')+(()=>{let tt=0,aa=0,any=false;MONTHS.forEach((m,i)=>{if(m<=now&&ts[i]!=null){tt+=ts[i];aa+=as[i]||0;any=true;}});return '<td class="'+(any?cls(tt,aa):'')+'">'+(any?(aa-tt>0?'+':'')+n0(aa-tt):'—')+'</td><td class="pv-note">今月までの差異</td>';})()+'</tr>';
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

  // 代表 12/15「各店この数字をそのまま使え・科目も全て」：行と計画の数字は事業計画書PDF（plan-rows.js）そのもの。実績は📒PLの科目を計画の科目に当てはめる
  function actOf(name){
    const g=k=>m=>A(m)[k]||0, sum=(...ks)=>m=>ks.reduce((t,k)=>t+(A(m)[k]||0),0);
    const map={
      "レンタカー売上":g("売上高"),"【売上高合計】":g("売上高"),
      "基本料金":m=>kp(m).base,"補償・オプション":m=>{const k=kp(m);return k.opt==null?null:k.opt-(k.ins_up||0)-(k.dlv_up||0);},
      "補償料金の改定による増収（1月〜）":m=>kp(m).ins_up,"デリバリー料の改定による増収（1月〜）":m=>kp(m).dlv_up,
      "公式予約の獲得増（新サイト）":m=>{const p=offPrev(m);return p==null||m>ymNow()?null:(kp(m).off_r||0)-p;},
      "車両賃借料（協力会社の車）":g("売上原価"),"【売上原価】":g("売上原価"),"【売上総利益】":g("粗利"),
      "給料賃金":g("給与手当"),"アルバイト":g("給与手当/アルバイト"),"社員":g("給与手当/社員"),"法定福利費":g("法定福利費"),
      "広告宣伝費":sum("広告宣伝費","広告運用"),"広告":g("広告宣伝費"),"広告運用の手数料":g("広告運用"),
      "旅費交通費":g("旅費交通費"),"水道光熱費":g("水道光熱費"),
      "車両費":STORE==="spk"?sum("燃料費","車検","点検","整備費用","外注費"):sum("燃料費","車検","点検","整備費用"),
      "燃料":g("燃料費"),"車検":g("車検"),"点検":g("点検"),"修理":g("整備費用"),"洗車・清掃":g("外注費"),
      "地代家賃":sum("地代家賃","駐車場代"),"事務所・駐車場（月極）":g("地代家賃"),"駐車場（都度）":g("駐車場代"),
      "保険料":g("保険料"),"租税公課":g("租税公課"),"支払手数料":g("支払手数料"),"予約サイト・決済の手数料":g("支払手数料"),
      "消耗品費":g("消耗品費"),"雑費":g("雑費"),"賃借料":g("リース料"),
      "【販売費及び一般管理費合計】":g("販管費合計"),"【営業利益】":g("営業利益")};
    return map[name]||(()=>null);
  }
  // PLの科目で、計画の科目に当てはまらないもの（計画にない支出）
  const USED=new Set(["売上高","売上原価","給与手当","法定福利費","広告宣伝費","広告運用","旅費交通費","水道光熱費","燃料費","車検","点検","整備費用","地代家賃","駐車場代","保険料","租税公課","支払手数料","消耗品費","雑費","リース料"].concat(STORE==="spk"?["外注費"]:[]));
  function render(){
    const now=ymNow(), rows=(window.PLAN_ROWS||{})[STORE]||[];
    const kindOf=n=>/売上|利益|基本料金|補償|デリバリー|公式/.test(n)&&!/原価/.test(n)?(/利益/.test(n)?"profit":"sales"):"cost";
    const extra=FIN.PLROWS.filter(([a,k])=>k!=="calc"&&!USED.has(a)).map(([a])=>a).filter(a=>MONTHS.some(m=>(A(m)[a]||0)!==0));
    const over=rows.filter(r=>kindOf(r.n)==="cost"&&!/【/.test(r.n)).map(r=>{const i=MONTHS.indexOf(now),t=r.v[i],a=actOf(r.n)(now);return t!=null&&a!=null&&a>t?r.n+' +'+n0(a-t)+'円':null;}).filter(Boolean)
      .concat(extra.filter(a=>(A(now)[a]||0)>0).map(a=>a+'（計画にない）'+' +'+n0(A(now)[a])+'円'));
    let h='<div class="pv-title"><b>損益計算書（月次推移）</b>　2026/11〜2027/10　'+(STORE==="nha"?"那覇店":"札幌店")+'　（税抜）（単位：円）</div>';
    h+='<div class="pv-alert'+(over.length?'':' ok')+'">'+(over.length?'⚠️ 今月（'+(+now.slice(5))+'月）計画を超えている支出：'+over.map(esc).join('／'):'✅ 今月（'+(+now.slice(5))+'月）は、どの支出も計画の範囲内です')+'</div>';
    h+='<div class="fn-scroll"><table class="pv"><tr><th class="pv-n">科目</th><th></th>'+MONTHS.map(m=>'<th'+(m===now?' class="pv-now"':'')+'>'+(+m.slice(5))+'月</th>').join('')+'<th>合計</th><th>構成比／達成率</th></tr>';
    rows.forEach(r=>{
      if(r.n==="【販売費及び一般管理費合計】")extra.forEach(a=>{h+=block(a+"（計画にない）",()=>null,m=>A(m)[a]||0,"cost",{note:"PLにあり、計画に科目がない支出"});});
      const b=/^【/.test(r.n)||r.n==="レンタカー売上";
      h+=block(r.n,m=>r.v[MONTHS.indexOf(m)],actOf(r.n),kindOf(r.n),{sub:r.sub,b,share:!r.sub});
    });
    h+=sec("今年度の指標");
    // 代表 12/15「現場指標となる税込売上を追加」：計画＝売上高合計（税抜）×1.1、実績＝予約システムと同じ税込の売上（予約＋予約外）
    {const sr=rows.find(r=>r.n==="【売上高合計】");if(sr)h+=block("売上（税込）",m=>{const v=sr.v[MONTHS.indexOf(m)];return v==null?null:Math.round(v*1.1);},m=>S.act.month(m)["売上高"]||0,"sales",{b:1,note:"現場の指標。予約システムと同じ税込の金額（計画は売上高合計×1.1）"});}
    h+=cntRow("件数",m=>kp(m).n);
    h+=block("公式サイトの売上",()=>null,m=>kp(m).off_r,"sales",{});
    h+=rateRow("補償の加入率（免責以上）",()=>null,m=>{const k=kp(m);return k.n?k.ins/k.n:null;});
    h+=rateRow("安心ワイドパックの加入率",()=>null,m=>{const k=kp(m);return k.n?k.noc/k.n:null;});
    h+=rateRow("稼働率",()=>0.5,util,"計画50%（全店・全月）");
    h+='</table></div>';
    h+='<div class="fn-note">計画＝共有した来期事業計画書（2026/11〜2027/10）の科目と数字そのまま（税抜）。実績＝📒PLタブと同じ計算（税込）を税抜に直し（給与・法定福利費・保険料・租税公課はそのまま、他は÷1.1）、計画の科目に当てはめたもの。計画にない科目の支出は「（計画にない）」として販管費合計の上に出します。'+
      '差異＝実績−計画（今月まで）。支出は計画を超えると赤（⚠️）、売上・利益は届かないと赤。右端は、計画の行が構成比、実績の行が年間の達成率。今月より先の実績（薄い字）は今入っている予約の分。—は実績を取る元がない行。更新：'+esc(S.gen||'')+'</div>';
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
