/* ri-signed.js — 受領請求書・立替領収書（保管場所 received-invoices）を署名URLで開く
 * 2026-12-19 侵入対応で received-invoices を非公開にした。DBには従来どおり公開URL
 * (…/storage/v1/object/public/received-invoices/…) が入っているので、
 * 開く瞬間（リンククリック・window.open・fetch）にログイン中スタッフの入場券で
 * 1時間だけ有効な署名URLへ差し替える。保管場所は公開に戻さない。
 */
(function(){
  if(window.__riSigned)return; window.__riSigned=1;
  var SB='https://ckrxttbnawkclshczsia.supabase.co';
  var KEY='sb_publishable_aTVhlY0YD-5BBfI03ZNnsg_MzO_vsIe';
  var PFX=SB+'/storage/v1/object/public/received-invoices/';
  var _fetch=window.fetch.bind(window);
  var _open=window.open.bind(window);
  var cache={};

  function isRi(u){return typeof u==='string'&&u.indexOf(PFX)===0;}
  function token(){
    try{
      for(var i=0;i<localStorage.length;i++){
        var k=localStorage.key(i);
        if(!k||k.indexOf('sb-ckrxttbnawkclshczsia')!==0||k.indexOf('auth-token')<0)continue;
        var v=JSON.parse(localStorage.getItem(k)||'null'); if(!v)continue;
        var s=v.access_token?v:(v.currentSession||v.session||{});
        if(s.access_token&&(!s.expires_at||Number(s.expires_at)*1000>Date.now()+15000))return s.access_token;
      }
    }catch(e){}
    return null;
  }
  async function freshToken(){
    var t=token(); if(t)return t;
    try{ if(window.HMAuth&&window.HMAuth.require){var h=await window.HMAuth.require(); if(h)return h;} }catch(e){}
    // supabase-js の client があれば更新させる
    try{
      var c=window.sb||window._sb||window.supabaseClient;
      if(c&&c.auth&&c.auth.getSession){var r=await c.auth.getSession();var at=r&&r.data&&r.data.session&&r.data.session.access_token;if(at)return at;}
    }catch(e){}
    return null;
  }
  async function sign(u){
    var path=u.slice(PFX.length).split('#')[0].split('?')[0];
    var c=cache[path]; if(c&&c.exp>Date.now())return c.url;
    var t=await freshToken();
    if(!t)throw new Error('ログインが切れています。ログインし直してから開いてください。');
    var r=await _fetch(SB+'/storage/v1/object/sign/received-invoices/'+path,{method:'POST',headers:{'apikey':KEY,'Authorization':'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify({expiresIn:3600})});
    if(!r.ok){var tx='';try{tx=await r.text();}catch(e){}throw new Error('ファイルを開けませんでした（HTTP '+r.status+'）'+(tx?(' '+tx.slice(0,120)):''));}
    var j=await r.json(); var s=j.signedURL||j.signedUrl; if(!s)throw new Error('署名URLが返りませんでした');
    var url=SB+'/storage/v1'+(s.charAt(0)==='/'?s:'/'+s);
    cache[path]={url:url,exp:Date.now()+50*60*1000};
    return url;
  }
  window.riSignedUrl=function(u){return isRi(u)?sign(u):Promise.resolve(u);};

  window.fetch=function(input,init){
    var u=(typeof input==='string')?input:(input&&input.url);
    if(isRi(u))return sign(u).then(function(s){return _fetch(s,init);});
    return _fetch(input,init);
  };
  window.open=function(url,name,features){
    var u=(url&&url.href)?url.href:url;
    if(!isRi(u))return _open.apply(window,arguments);
    var w=_open('about:blank',name||'_blank');
    sign(u).then(function(s){if(w&&!w.closed)w.location.href=s;else _open(s,'_blank');})
      .catch(function(e){try{if(w)w.close();}catch(x){}alert(e.message||String(e));});
    return w;
  };
  document.addEventListener('click',function(e){
    var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
    if(!a||!isRi(a.href))return;
    if(a.hasAttribute('download'))return; // download属性は使っていない
    e.preventDefault();
    window.open(a.href,'_blank');
  },true);
})();
