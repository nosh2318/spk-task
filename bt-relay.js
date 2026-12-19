/* bt-relay.js — 高松DBの社内向け関数を「共通DBにログインした人」だけが読める中継 hq-relay 経由で呼ぶ（2026-12-19 侵入対応）
   仕組み: このページの fetch を包み、高松DBの /rest/v1/rpc/<下の関数> への呼び出しだけを
     POST <高松>/functions/v1/hq-relay  {fn, args}  + x-main-jwt: <共通DBのログイン中の access_token>
   に付け替える。共通DBにログインしていない時は元の呼び方のまま（中継の外し忘れで画面が止まらないように）。
   supabase-js は作成時に fetch を掴むので、このファイルは他のスクリプトより前に読み込むこと。 */
(function(){
  if (window.__btRelay) return; window.__btRelay = true;
  var BT = 'https://ggqugvyskyiblxiycpci.supabase.co';
  var RELAY = BT + '/functions/v1/hq-relay';
  var MAIN_KEY = 'sb-ckrxttbnawkclshczsia-auth-token';
  var OK = {};
  ('bt_company_alerts bt_company_new_bookings bt_company_new_bookings_amt bt_company_shift_today bt_company_staff_tasks '
  + 'bt_company_task_counts bt_company_clockedin bt_company_mypage_pending bt_company_unpunched bt_company_mileage '
  + 'bt_company_vehicles bt_company_maint_plan bt_mtg_acq bt_mtg_free bt_mtg_h2 bt_mtg_pace bt_mtg_trend mtg_fc mtg_fc_next '
  + 'mpadmin_pending_bt mpadmin_pending_bt_count mpadmin_pending_staff_bt mpadmin_handoff_bt bt_inquiry_pending '
  + 'bt_guide_open_count bt_ota_event_coupon bt_ota_settlement_v2 bt_hq_monthly_rows bt_peer_shift').split(' ').forEach(function(n){ OK[n] = 1; });
  var orig = window.fetch.bind(window);
  var PIN_OK = {bt_guide_open_count:1, mpadmin_handoff_bt:1};
  var MAIN_URL = 'https://ckrxttbnawkclshczsia.supabase.co';
  var MAIN_PUB = 'sb_publishable_aTVhlY0YD-5BBfI03ZNnsg_MzO_vsIe';
  function expOf(t){ try{ return JSON.parse(atob(t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).exp || 0; }catch(e){ return 0; } }
  function fresh(t){ return t && expOf(t) * 1000 > Date.now() + 30000; }
  var refreshing = null;
  /* 共通DBのログイン中の access_token を返す。期限切れなら refresh_token で1回だけ取り直して保存（メインアプリと同じ保存場所）。
     2026-12-19 追記: 本部(hq)等はメインアプリを閉じていると保存済みの入場券が1時間で切れ、中継されずに直接呼んでいたため。
     cs-chat-admin の自前ログイン（localStorage cschat_jwt）も使う。 */
  function mainJwt(){
    var v = null;
    try{ v = JSON.parse(localStorage.getItem(MAIN_KEY) || 'null'); if(v && v.currentSession) v = v.currentSession; }catch(e){ v = null; }
    if(v && fresh(v.access_token)) return Promise.resolve(v.access_token);
    try{ var cj = localStorage.getItem('cschat_jwt'); if(fresh(cj)) return Promise.resolve(cj); }catch(e){}
    if(!(v && v.refresh_token)) return Promise.resolve(null);
    if(!refreshing){
      refreshing = orig(MAIN_URL + '/auth/v1/token?grant_type=refresh_token', {method:'POST', headers:{apikey:MAIN_PUB, 'Content-Type':'application/json'}, body:JSON.stringify({refresh_token:v.refresh_token})})
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(j){
          if(!j || !j.access_token) return null;
          if(!j.expires_at && j.expires_in) j.expires_at = Math.floor(Date.now()/1000) + j.expires_in;
          try{ var cur = JSON.parse(localStorage.getItem(MAIN_KEY) || 'null'); if(!cur || cur.refresh_token === v.refresh_token || !fresh(cur.access_token)) localStorage.setItem(MAIN_KEY, JSON.stringify(j)); }catch(e){}
          return j.access_token;
        })
        .catch(function(){ return null; })
        .then(function(t){ setTimeout(function(){ refreshing = null; }, 0); return t; });
    }
    return refreshing;
  }
  function hdrGet(h, k){
    if(!h) return null;
    if(typeof h.get === 'function') return h.get(k);
    for(var x in h){ if(x.toLowerCase() === k) return h[x]; }
    return null;
  }
  window.fetch = function(input, init){
    try{
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var m = url.match(/^https:\/\/ggqugvyskyiblxiycpci\.supabase\.co\/rest\/v1\/rpc\/([A-Za-z0-9_]+)(\?[^#]*)?/);
      if(m && OK[m[1]]){
        var inp = input, ini = init;
        return mainJwt().then(function(jwt){
        var pin = null;
        if(!jwt && PIN_OK[m[1]]){ try{ pin = localStorage.getItem('mpa_pin') || null; }catch(e){} }   // 2026-12-19: ログインが無いマイページ管理（PIN）用の道
        if(!jwt && !pin) return orig(inp, ini);
        init = ini || {};
        {
          var method = String(init.method || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
          var args = {};
          if(method === 'GET' || method === 'HEAD'){
            if(m[2]) new URLSearchParams(m[2].slice(1)).forEach(function(v, k){ args[k] = v; });
          }else if(typeof init.body === 'string' && init.body){
            try{ args = JSON.parse(init.body) || {}; }catch(e){ args = {}; }
          }
          var key = hdrGet(init.headers, 'apikey');
          if(!key){ var a = hdrGet(init.headers, 'authorization'); if(a) key = String(a).replace(/^Bearer\s+/i, ''); }
          var h = {'apikey': key || '', 'Authorization': 'Bearer ' + (key || ''), 'Content-Type': 'application/json'};
          if(jwt) h['x-main-jwt'] = jwt; else h['x-admin-pin'] = pin;
          var o = {method:'POST', headers:h, body:JSON.stringify({fn:m[1], args:args})};
          if(init.signal) o.signal = init.signal;
          return orig(RELAY, o);
        }
        });
      }
    }catch(e){}
    return orig(input, init);
  };
})();
