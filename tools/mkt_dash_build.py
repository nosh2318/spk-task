#!/usr/bin/env python3
# mkt-dash.html を作る：claude.ai アーティファクト KCFbYpuCbjDRvBLQqYVtXK（集客ダッシュボード）のページ本体（files/index.html の text）を
# hq の中で動くように包む。データは EF mk-dash（ログイン済みスタッフ・読むだけ）から毎回読む。2026-12-04
# 使い方: python3 tools/mkt_dash_build.py <アーティファクトの index.html を保存したファイル> > mkt-dash.html
import sys, re
src = open(sys.argv[1], encoding="utf-8").read()
src = re.sub(r'<meta name="dash-[^"]*"[^>]*>\s*', '', src)
HEAD = r'''<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>集客ダッシュボード</title>
<!-- 原本：claude.ai アーティファクト KCFbYpuCbjDRvBLQqYVtXK（Dashboard 型）の files/index.html。画面を直す時は原本を直してから tools/mkt_dash_build.py で作り直す -->
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js"></script>
<style>
:root{--font-anthropic-sans:ui-sans-serif,system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;--font-anthropic-serif:"Hiragino Mincho ProN","Yu Mincho",serif;
--color-bg:#ffffff;--color-panel:#f7f7f5;--color-fg:#1f1f1e;--color-fg-muted:#6b6b68;--color-border-line:#e3e2de;--color-ok:#2e7d32;--color-bad:#c62828;
--cds-chart-grid:#ebeae6;--cds-chart-muted:#b9b8b2;--cds-font-size-body:14px;--cds-font-size-caption:12px;--cds-font-size-heading:17px;--cds-font-size-title:24px;--cds-font-weight-medium:600;
--cds-gap-xs:4px;--cds-gap-sm:8px;--cds-gap-md:12px;--cds-gap-lg:20px;--cds-gap-xl:32px;--cds-pad-lg:16px;--cds-radius:10px;--dash-c0:#2c6fdb;--dash-c1:#e07a2e;--dash-c2:#2a9d8f}
html,body{margin:0;background:var(--color-bg)}
#dash-root{color:var(--color-fg);font-size:14px;line-height:1.45;padding:16px;max-width:1280px;margin:0 auto;box-sizing:border-box}
#dash-root *,#dash-root *:before,#dash-root *:after{box-sizing:border-box}
#dash-root .dash-select{font:inherit;padding:6px 10px;border:1px solid var(--color-border-line);border-radius:8px;background:var(--color-bg);color:var(--color-fg);max-width:100%}
#mkd-status{font-size:12px;color:var(--color-fg-muted);margin:0 0 8px}
#mkd-status a{color:#2c6fdb}
</style>
<script>
/* dash の最小実装：アーティファクトの Dashboard 型と同じ呼び方（data / onData / calc / loader / draw / colors）。データは EF mk-dash から開くたびに読む */
(function(){
  const SB='https://ckrxttbnawkclshczsia.supabase.co',ANON='sb_publishable_aTVhlY0YD-5BBfI03ZNnsg_MzO_vsIe';
  const DS={},LOAD={},CALC={},DRAW={},ON=[];let ver=0;const memo={};
  const blank=()=>({status:'loading',data:[],message:'',refreshing:false,truncated:false,meta:null,columns:[]});
  const st=(id)=>DS[id]||(DS[id]=blank());
  const cols=(d)=>Array.isArray(d)&&d[0]&&typeof d[0]==='object'?Object.keys(d[0]):[];
  function calcVal(id){
    const c=CALC[id];if(memo[id]&&memo[id].v===ver)return memo[id].r;
    const ins=c.inputs.map(i=>dash.data(i));const bad=ins.find(x=>x.status!=='ok');
    let r=blank();r.data=null;
    if(bad){r.status=bad.status;r.message=bad.message||''}
    else{try{const d=c.fn(...ins.map(x=>x.data));r.status='ok';r.data=d;r.columns=cols(d)}
      catch(e){console.error('[calc]',id,e);r.status='error';r.message=String(e&&e.message||e)}}
    memo[id]={v:ver,r};return r;
  }
  const visible=(el)=>el.isConnected&&!el.closest('[hidden]');
  function runDraw(name){
    const d=DRAW[name];if(!d)return;
    document.querySelectorAll('[data-draw="'+name+'"]').forEach(el=>{
      if(!visible(el))return;
      try{
        if(typeof d==='function')d(el);
        else{if(!el.__mkdMounted){el.replaceChildren();el.__mkdMade=d.mount?d.mount(el):undefined;el.__mkdMounted=true}if(d.update)d.update(el,el.__mkdMade)}
      }catch(e){console.error('[draw]',name,e)}
    });
  }
  let pend=false;
  function all(){if(pend)return;pend=true;requestAnimationFrame(()=>{pend=false;ON.forEach(f=>{try{f()}catch(e){console.error('[onData]',e)}});Object.keys(DRAW).forEach(runDraw)})}
  window.dash={
    data(id){return CALC[id]?calcVal(id):st(id)},
    onData(fn){ON.push(fn);try{fn()}catch(e){console.error('[onData]',e)}},
    calc(id,o){CALC[id]=o},
    loader(id,o){LOAD[id]=o.fn},
    draw(name,fn){if(fn===undefined){runDraw(name);return}DRAW[name]=fn},
    colors:['#2c6fdb','#e07a2e','#2a9d8f','#8e5bd6','#d64b7a','#7a8b2e','#4b9bd6','#b07a3e'],
    refresh(){load()},params(){return {}},setParams(){},resetParams(){},setLink(){}
  };
  function put(id,rows,err){
    const s=st(id);
    if(err){s.status='error';s.message=err;s.data=[];ver++;return}
    try{let d=rows;if(LOAD[id]){d=LOAD[id]({answer:'<untrusted-data-0>\n'+JSON.stringify(rows)+'\n</untrusted-data-0>',status:'ok'})}
      s.data=d;s.columns=cols(d);s.status='ok';s.message=''}
    catch(e){console.error('[loader]',id,e);s.status='error';s.message=String(e&&e.message||e);s.data=[]}
    ver++;
  }
  const IDS={main:['ad_hdm','ad_live','ad_meta','ad_now','ad_now_c','main_hdm','sales_hdm','sess_tkm'],main2:['own_hdm','rep_cust','rep_m'],util:['util_hdm','area_hdm','okd_spk','lead_hdm','age_hdm'],bt:['ad_bt','main_tkm','sales_tkm','util_tkm','own_tkm','area_tkm','lead_tkm','age_tkm']};
  const ALL=[].concat(...Object.values(IDS));
  /* 文字は textContent で出す（例外メッセージ等をマークアップにしない）。login=true の時だけ管理APPへのリンクを足す */
  function line(msg,login){const e=document.getElementById('mkd-status');if(!e)return;e.textContent=msg;if(login){const a=document.createElement('a');a.href='index.html';a.target='_blank';a.rel='noopener';a.textContent='管理APPでログインしてから、この画面を開き直してください。';e.append(' ',a)}}
  async function load(){
    line('データを読み込み中…');
    let tk='';try{const c=window.supabase.createClient(SB,ANON);const g=await c.auth.getSession();tk=g.data&&g.data.session&&g.data.session.access_token||''}catch(e){}
    if(!tk){line('🔒 未ログインです。',true);ALL.forEach(i=>put(i,null,'login'));all();return}
    try{
      const r=await fetch(SB+'/functions/v1/mk-dash',{method:'POST',headers:{apikey:ANON,Authorization:'Bearer '+tk,'content-type':'application/json'},body:'{}'});
      if(r.status===401){line('🔒 ログインが切れています。',true);ALL.forEach(i=>put(i,null,'login'));all();return}
      const j=await r.json();const bad=[];
      Object.keys(IDS).forEach(g=>{const x=j[g]||{};IDS[g].forEach(i=>{if(x.ok&&x.data&&Array.isArray(x.data[i]))put(i,x.data[i]);else{put(i,null,x.error||'読めませんでした');bad.push(i)}})});
      const at=j.main&&j.main.data&&j.main.data._at?new Date(j.main.data._at):new Date();
      const t=at.toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      line('データは '+t+' 時点（開くたびに最新を読込）'+(bad.length?'　⚠️ 読めなかったデータ：'+bad.join('・'):''));
    }catch(e){line('データを読めませんでした（'+String(e&&e.message||e).slice(0,120)+'）');ALL.forEach(i=>{if(st(i).status==='loading')put(i,null,'error')})}
    all();
  }
  window.__mkdStart=function(){
    let w=0;new ResizeObserver(()=>{const x=document.body.clientWidth;if(x!==w){w=x;all()}}).observe(document.body);
    new MutationObserver(()=>all()).observe(document.getElementById('dash-root'),{attributes:true,subtree:true,attributeFilter:['hidden','open']});
    document.addEventListener('change',()=>setTimeout(all,0));
    all();load();
  };
})();
</script>
</head><body><div id="dash-root"><p id="mkd-status">データを読み込み中…</p>
'''
TAIL = '''
</div><script>window.__mkdStart()</script></body></html>
'''
sys.stdout.write(HEAD + src + TAIL)
