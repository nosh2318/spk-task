import os,sys,json,subprocess,time,threading,http.server,socketserver,functools,urllib.request,re
sys.path.insert(0,os.path.expanduser('~/tmp/shiftinv'))
from playwright.sync_api import sync_playwright
def key(n): return open(os.path.expanduser('~/.config/keydrop/'+n)).read().strip()
PORT=8799
shim=subprocess.Popen(['/tmp/pgv/bin/python','shim.py',str(PORT)],cwd=os.path.dirname(os.path.abspath(__file__)),stdout=open('/tmp/shim.log','w'),stderr=subprocess.STDOUT)
time.sleep(8)
def ctl(**b):
    r=urllib.request.Request(f'http://127.0.0.1:{PORT}/_ctl',data=json.dumps(b).encode(),headers={'Content-Type':'application/json'})
    return json.load(urllib.request.urlopen(r))
def sql(q,*a): return ctl(sql=q,args=list(a))
# --- 本番の出勤簿（読取のみ）を検証用DBへコピー
P={'A':('https://ckrxttbnawkclshczsia.supabase.co',key('main_service_key')),'B':('https://ggqugvyskyiblxiycpci.supabase.co',key('bt_service_key'))}
def prod(p,path):
    out=[];o=0
    while True:
        u,k=P[p];r=urllib.request.urlopen(urllib.request.Request(u+'/rest/v1/'+path+f'&limit=1000&offset={o}',headers={'apikey':k,'Authorization':'Bearer '+k}),timeout=60);d=json.load(r);out+=d
        if len(d)<1000:return out
        o+=1000
def seed():
    sql("truncate nha_shifts,bt_shifts,shifts,shifthub_scenarios,shifthub_conditions,audit_log restart identity")
    for p,t,cols in [('A','nha_shifts','date,staff_name,symbol,start_time,end_time,memo,status'),('B','bt_shifts','date,staff_name,symbol,start_time,end_time,memo,status'),('A','shifts','date,staff_name,symbol,start_time,end_time,memo,status')]:
        rows=prod(p,t+'?select='+cols+'&date=gte.2026-11-01&order=date')
        for i in range(0,len(rows),500):
            req=urllib.request.Request(f'http://127.0.0.1:{PORT}/rest/v1/{t}',data=json.dumps(rows[i:i+500]).encode(),headers={'Content-Type':'application/json'},method='POST');urllib.request.urlopen(req)
    sql("truncate audit_log restart identity")
    for k,v in NAMES:
        sql("insert into shifthub_conditions(kind,store,key,value,state,source) values('base','bt',%s,to_jsonb(%s::text),'set','roster-check')",k,v)
NAMES=[('name.大下紀孝.bt','大下紀孝'),('name.大下紀孝.nha','大下'),('name.大下紀孝.spk','大下'),('name.廣瀬公平.bt','廣瀬公平'),('name.廣瀬公平.nha','廣瀬'),('name.武山雄人.bt','武山雄人'),('name.武山雄人.spk','武山 雄人'),('name.齊藤竣一.bt','斉藤竣一'),('name.齊藤竣一.nha','齋藤'),('name.齊藤竣一.spk','齋藤')]
def snap(): return {t:sql(f"select * from {t} order by 1,2") for t in ['nha_shifts','bt_shifts','shifts']}
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
srv=socketserver.TCPServer(('127.0.0.1',0),functools.partial(Q,directory='/tmp/shifttest'));hp=srv.server_address[1]
threading.Thread(target=srv.serve_forever,daemon=True).start()
violations=[];results=[]
def check(name,ok,detail=''):
    results.append((name,bool(ok),detail));print(('OK  ' if ok else 'NG  ')+name,detail,flush=True)
TB=re.compile(r'^https://(ckrxttbnawkclshczsia|ggqugvyskyiblxiycpci)\.supabase\.co/rest/v1/(bt_shifts|nha_shifts|shifts|shifthub_scenarios|shifthub_conditions)(\?.*)?$')
def handler(route):
    req=route.request;m=TB.match(req.url)
    if m:
        u=f'http://127.0.0.1:{PORT}/rest/v1/{m.group(2)}'+(m.group(3) or '')
        h={k:v for k,v in req.headers.items() if k.lower() in('x-hdm-actor','content-type','prefer')}
        r=route.fetch(url=u,headers=h);route.fulfill(response=r);return
    if '/auth/v1/token' in req.url:
        route.fulfill(status=400,content_type='application/json',body='{"error":"invalid_grant"}');return
    if 'supabase.co' in req.url and req.method!='GET':
        violations.append(req.method+' '+req.url[:100]);route.abort();return
    route.continue_()
exp=int(time.time())+7200
seed()
with sync_playwright() as pw:
    b=pw.chromium.launch(channel='chrome',headless=True);pg=b.new_page(viewport={'width':1500,'height':1000})
    errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.on('dialog',lambda d:d.accept('検証案'))
    pg.route(re.compile(r'https://.*\.supabase\.co/.*'),handler)
    pg.goto(f'http://127.0.0.1:{hp}/shift-hub.html')
    pg.evaluate("""([a,b])=>{localStorage.clear();localStorage.setItem('shifthub_tokA',JSON.stringify({access_token:a,expires_at:%d}));localStorage.setItem('shifthub_tokB',JSON.stringify({access_token:b,expires_at:%d}));}"""%(exp,exp),[key('main_service_key'),key('bt_service_key')])
    pg.reload();pg.wait_for_timeout(9000);pg.click('#tab-gl');pg.wait_for_timeout(5000)
    pg.evaluate("['齊藤竣一','武山雄人','大下紀孝','廣瀬公平'].forEach(n=>{GL.plans[n+'.2026-12-01']={from:'2026-12-01',fromP:'',to:'2027-12-31',toP:'',at:'bt',note:'試験用'};})");pg.evaluate("GL.scn='3';GL_REFLECT_ENABLED=true;['break_min','handover_min','van_driver','van2','margin_min','yard_staff'].forEach(k=>{GL.vals[k]={v:k==='van_driver'?'含む':'1',st:'set'};})");pg.evaluate("glScnSave()");pg.wait_for_timeout(6000)
    try:print(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/rest/v1/shifthub_scenarios?select=id,name,created_at,result&deleted=eq.false&order=id.desc&limit=1000&offset=0').read()[:200])
    except urllib.error.HTTPError as e:print(e.read())
    print('DEBUG',pg.evaluate("[glScnState,glScnErr,glScnList.length]"),sql("select count(*) from shifthub_scenarios"),violations,errs[:3])
    sid=pg.evaluate("glScnList[0].id");ch=pg.evaluate("glScnList[0].result.changes")
    groups={}
    for c in ch:groups.setdefault(c['g'],[]).append(c)
    print('案の行数',len(ch),'グループ',len(groups),'update',sum(1 for c in ch if c['op']=='update'),'stats',pg.evaluate("glScnList[0].result.stats"))
    base=snap();sql("truncate audit_log restart identity")
    def make():
        pg.evaluate("(async()=>{glScnState='none';await glScnSave();})()");pg.wait_for_timeout(3000)
        pg.evaluate("(async()=>{glScnState='none';await glScnLoad();})()");pg.wait_for_timeout(3000)
        sid=pg.evaluate("glScnList[0].id");ch=pg.evaluate("glScnList[0].result.changes")
        groups={}
        for c in ch:groups.setdefault(c['g'],[]).append(c)
        return sid,ch,groups
    def reflect():
        try:pg.evaluate(f"glReflect({sid})")
        except Exception as e:print('REFLECT ERR',str(e)[:300])
        print('toast',pg.inner_text('#toast')[:80],errs[-2:],violations[-2:])
        pg.wait_for_timeout(1500)
        for _ in range(60):
            if pg.evaluate("!!(glPre&&glPre.report)"):break
            pg.wait_for_timeout(1000)
        return pg.evaluate("glPre.report")
    def newrows(a,bb):
        out=[]
        for t in a:
            ka={(r['date'],r['staff_name']):r for r in a[t]};kb={(r['date'],r['staff_name']):r for r in bb[t]}
            for k in kb:
                if k not in ka or ka[k]!=kb[k]:out.append((t,k,'new' if k not in ka else 'chg'))
            for k in ka:
                if k not in kb:out.append((t,k,'del'))
        return out
    # ---- T1 正常
    rep=reflect();after=snap();d=newrows(base,after)
    done=[r for r in rep if r['st']=='反映しました']
    check('T1 正常反映：全グループ完了',len(done)==len(groups),f'{len(done)}/{len(groups)}')
    exp_rows=len(ch);check('T1 変更行数＝案の行数',len(d)==exp_rows,f'{len(d)} vs {exp_rows}')
    memo_ok=all(sql(f"select 1 from {t} where date=%s and staff_name=%s and memo like '高松応援 #%%' and status='確定'",k[0],k[1]) for t,k,_ in d)
    check('T1 書いた行は全て目印メモ・確定',memo_ok)
    aud=sql("select actor,count(*) n from audit_log where tbl in('nha_shifts','bt_shifts','shifts') group by actor")
    check('T1 書込の主体は shift-hub のみ',[a['actor'] for a in aud]==['shift-hub'],str(aud))
    pre=sql("select count(*) n from audit_log")[0]['n'];rep2=reflect();post=sql("select count(*) n from audit_log")[0]['n']
    check('T1 再実行しても二重に書かない',all(r['st']=='済み' for r in rep2) and pre==post,f'監査{pre}->{post}')
    # ---- T2 戻し（人が後から変えた行は触らない）
    g0=list(groups)[0];rows0=[c for c in groups[g0]]
    victim=rows0[0];t=GL=None
    tbl={'bt':'bt_shifts','nha':'nha_shifts','spk':'shifts'}[victim['store']]
    sql(f"update {tbl} set memo='人が手で変更' where date=%s and staff_name=%s",victim['date'],victim['name'])
    pg.evaluate(f"glUndoDone({sid},'{g0}')");pg.wait_for_timeout(5000)
    left=sql(f"select memo from {tbl} where date=%s and staff_name=%s",victim['date'],victim['name'])
    check('T2 後から変えられた行は残る（消さない・上書きしない）',left and left[0]['memo']=='人が手で変更',str(left))
    others=[c for c in rows0[1:]]
    gone=all(not sql(f"select 1 from {({'bt':'bt_shifts','nha':'nha_shifts','spk':'shifts'}[c['store']])} where date=%s and staff_name=%s and memo like '高松応援 #%%'",c['date'],c['name']) or c['op']=='update' for c in others)
    check('T2 他の行は戻る（追加行は削除）',gone)
    upd=[c for c in rows0 if c['op']=='update']
    for c in upd:
        r=sql(f"select symbol,memo from nha_shifts where date=%s and staff_name=%s",c['date'],c['name'])
        check('T2 変更行は元の値(●・空メモ)に戻る' if c is not victim else 'T2 (変更行が人の変更対象)',(r[0]['symbol']=='●' and r[0]['memo']=='') if c is not victim else True,str(r))
    rec=pg.evaluate(f"glScnList.find(x=>x.id=={sid}).result.reflect['{g0}'].state")
    check('T2 状態は一部のみ戻した(partial)と記録',rec=='partial',rec)
    # ---- T3 競合：案を作った後に人が入れた行 → そのグループは全体を書かない
    seed();sql("truncate audit_log restart identity");base=snap()
    sid,ch,groups=make();print('T3 make',sid,len(ch),list(groups)[:3],pg.evaluate('[glScnState,glScnErr,glScnList.length]'),sql('select id,jsonb_array_length(result->\'changes\') n from shifthub_scenarios'))
    g1=[g for g in groups if g.startswith('gl:') and any(c['op']=='insert' for c in groups[g])][0];tg=[c for c in groups[g1] if c['op']=='insert'][0]
    tb={'bt':'bt_shifts','nha':'nha_shifts','spk':'shifts'}[tg['store']]
    sql(f"insert into {tb}(date,staff_name,symbol,memo,status) values(%s,%s,'公','人が先に入力','確定')",tg['date'],tg['name'])
    base=snap();sql("truncate audit_log restart identity")
    rep=reflect();after=snap()
    r1=[r for r in rep if r['g']==g1][0]
    check('T3 競合のあるグループは反映しない',r1['st'].startswith('競合'),r1['st'])
    gw=[c for c in groups[g1]]
    nowrote=all(not sql(f"select 1 from {({'bt':'bt_shifts','nha':'nha_shifts','spk':'shifts'}[c['store']])} where date=%s and staff_name=%s and memo like '高松応援 #%%'",c['date'],c['name']) for c in gw)
    check('T3 そのグループは1行も書かれていない（片側だけの反映なし）',nowrote)
    hr=sql(f"select symbol,memo from {tb} where date=%s and staff_name=%s",tg['date'],tg['name'])
    check('T3 人が先に入れた行は無傷',hr[0]['symbol']=='公' and hr[0]['memo']=='人が先に入力',str(hr))
    check('T3 他のグループは反映された',sum(1 for r in rep if r['st']=='反映しました')==len(groups)-1,str([r['st'] for r in rep][:5]))
    # ---- T4 途中失敗→補償
    seed();sql("truncate audit_log restart identity")
    sid,ch,groups=make()
    base=snap();sql("truncate audit_log restart identity")
    gl_groups=[g for g in groups if g.startswith('gl:')]
    big=max(gl_groups,key=lambda g:len(groups[g]));k=len(groups[big])//2
    # 先に他グループを成功させるため、失敗は「書込 n 回目以降」。大きいグループを最初に処理させるため、他のグループ数を足し込む
    order=sorted(groups.keys());pre_n=0
    for g in order:
        if g==big:break
        pre_n+=len(groups[g])
    ctl(fail_after=pre_n+k)
    rep=reflect();ctl(reset=1);after=snap()
    rb=[r for r in rep if r['g']==big][0]
    check('T4 途中失敗は戻した旨を表示',rb['st'].startswith('途中で失敗→戻しました'),rb['st'])
    wrote_big=[c for c in groups[big] if sql(f"select 1 from {({'bt':'bt_shifts','nha':'nha_shifts','spk':'shifts'}[c['store']])} where date=%s and staff_name=%s and memo like '高松応援 #%%'",c['date'],c['name'])]
    check('T4 失敗したグループの書込済み行は全て戻っている',len(wrote_big)==0,f'残り{len(wrote_big)}')
    st=pg.evaluate(f"glScnList.find(x=>x.id=={sid}).result.reflect['{big}'].state")
    check('T4 記録は rolledback',st=='rolledback',st)
    # ---- T5 補償中に人が変更した行を消さない
    seed();sql("truncate audit_log restart identity")
    sid,ch,groups=make()
    gl_groups=sorted([g for g in groups if g.startswith('gl:') and sum(1 for c in groups[g] if c['op']=='insert')>=4]);first=gl_groups[0]
    rows=sorted(groups[first],key=lambda c:(0 if c['store']=='bt' else 1,c['date']))
    # 他グループより先に first が処理される保証が無いので、first 以前の書込数を数える
    pre_n=0
    for g in sorted(groups.keys()):
        if g==first:break
        pre_n+=len(groups[g])
    h=rows[0]
    ctl(hook=[pre_n+2,f"update bt_shifts set memo='現場が変更' where date='{h['date']}' and staff_name='{h['name']}'"])
    ctl_fail=pre_n+3;
    # フックは(pre_n+2)回目の後に人の変更を入れ、その次の書込から失敗させる
    ctl(fail_after=pre_n+2)
    rep=reflect();ctl(reset=1)
    hr=sql("select memo from bt_shifts where date=%s and staff_name=%s",h['date'],h['name'])
    rf=[r for r in rep if r['g']==first][0]
    check('T5 補償でも現場が後から変えた行は消さない・上書きしない',hr and hr[0]['memo']=='現場が変更',f"{rf['st']} {hr}")
    stt=pg.evaluate(f"glScnList.find(x=>x.id=={sid}).result.reflect['{first}'].state")
    check('T5 一部だけ戻せた場合は partial と記録（見える）',stt=='partial',stt)
    # ---- T6 途中停止（画面を閉じた想定）→補償→再実行
    seed();sql("truncate audit_log restart identity")
    sid,ch,groups=make()
    first=sorted(g for g in groups if g.startswith('gl:') and sum(1 for c in groups[g] if c['op']=='insert')>=3)[0]
    pg.evaluate("""async ([id,g])=>{const r=glScnList.find(x=>x.id===id);const rows=r.result.changes.filter(c=>c.g===g).sort((a,b)=>(a.store==='bt'?0:1)-(b.store==='bt'?0:1)||a.date.localeCompare(b.date));
      const marker=glMemo(id,g);const rec={state:'inprogress',marker,rows:rows.map(o=>({store:o.store,date:o.date,name:o.name,op:o.op,sym:o.sym,a:o.a,e:o.e,before:o.before,done:false}))};
      await glRec(id,g,rec);for(let i=0;i<2;i++){const x=await glApplyRow(rec.rows[i],marker);rec.rows[i].done=x.ok;await glRec(id,g,rec);} }""",[sid,first])
    mk=f"高松応援 #{sid}-{first.replace('gl:','')}";n_before=len(sql("select 1 from bt_shifts where memo=%s",mk))
    rep=reflect()
    rf=[r for r in rep if r['g']==first][0]
    check('T6 途中分が残るグループは自動で続けず、先に補償を求める',rf['st'].startswith('前回の途中分'),rf['st'])
    pg.evaluate(f"glUndoGroup({sid},'{first}','補償').then(()=>glPreview({sid}))");pg.wait_for_timeout(4000)
    n_after=len(sql("select 1 from bt_shifts where memo=%s",mk))
    check('T6 補償で途中分が戻る',n_before==2 and n_after==0,f'{n_before}->{n_after}')
    rep=reflect();rf=[r for r in rep if r['g']==first][0]
    check('T6 補償後は再実行で反映できる',rf['st']=='反映しました',rf['st'])
    # ---- T7 「確定」以外の行は変更しない：案を作った後に状態が変わった行を含むグループは書かない
    seed();sql("truncate audit_log restart identity")
    sid,ch,groups=make()
    gu=[g for g in groups if any(c['op']=='update' for c in groups[g])]
    if not gu:   # いまの案に「元の店の出勤を外す」行が無い場合は、切り離し環境の中にだけ元の店の出勤(●)を足して案を作り直す
        g0=[g for g in groups if g.startswith('gl:')][0];c0=[c for c in groups[g0] if c['store']=='bt'][0]
        for tb,nm in [('nha_shifts','齋藤'),('shifts','武山 雄人'),('nha_shifts','大下')]:   # 誰が担当になっても元の店に出勤がある状態にする（切り離し環境だけ）
            sql(f"insert into {tb}(date,staff_name,symbol,start_time,end_time,memo,status) values(%s,%s,'●','','','','確定') on conflict do nothing",c0['date'],nm)
        pg.evaluate('loadAll()');pg.wait_for_timeout(9000)
        sid,ch,groups=make();gu=[g for g in groups if any(c['op']=='update' for c in groups[g])]
    check('T7 変更(update)を含むグループがある',len(gu)>=1,str(gu[:2]))
    ug=gu[0];uc=[c for c in groups[ug] if c['op']=='update'][0]
    utb={'bt':'bt_shifts','nha':'nha_shifts','spk':'shifts'}[uc['store']]
    sql(f"update {utb} set status='計画' where date=%s and staff_name=%s",uc['date'],uc['name'])
    base=snap();sql("truncate audit_log restart identity")
    rep=reflect();after=snap()
    ru=[r for r in rep if r['g']==ug][0]
    check('T7 確定でない行を含むグループは反映しない',ru['st'].startswith('競合'),ru['st'])
    cur=sql(f"select symbol,memo,status from {utb} where date=%s and staff_name=%s",uc['date'],uc['name'])
    check('T7 その行は無傷（記号・メモ・状態そのまま）',cur and cur[0]['symbol']==uc['before']['sym'] and cur[0]['memo']==uc['before']['memo'] and cur[0]['status']=='計画',str(cur))
    wroteU=[c for c in groups[ug] if sql(f"select 1 from {({'bt':'bt_shifts','nha':'nha_shifts','spk':'shifts'}[c['store']])} where date=%s and staff_name=%s and memo like '高松応援 #%%'",c['date'],c['name'])]
    check('T7 そのグループの他の行も書かれていない',len(wroteU)==0,str(len(wroteU)))
    # ---- T8 トークン期限切れ
    seed();sql("truncate audit_log restart identity")
    pg.evaluate('loadAll()');pg.wait_for_timeout(9000)   # 画面の読み込み済みデータを、作り直した検証用DBに合わせる
    sid,ch,groups=make();base=snap();sql("truncate audit_log restart identity")
    pg.evaluate("localStorage.setItem('shifthub_tokB',JSON.stringify({access_token:'x',refresh_token:'r',expires_at:%d}))"%(int(time.time())-100))
    try:pg.evaluate(f"glReflect({sid})")
    except Exception as e:print('ERR',str(e)[:200])
    pg.wait_for_timeout(1500)
    check('T8a 高松の期限切れ：書込0件',not newrows(base,snap()),str(newrows(base,snap())[:2]))
    check('T8a 画面に「高松にログイン」を表示','高松にログイン' in pg.inner_text('#toast'),pg.inner_text('#toast')[:60])
    pg.evaluate("localStorage.setItem('shifthub_tokB',JSON.stringify({access_token:'b',expires_at:%d}))"%(int(time.time())+7200))
    # 途中で高松のトークンが切れる（以降の高松への要求は全部401＝補償の削除も通らない）
    gl2=sorted(g for g in groups if g.startswith('gl:') and sum(1 for c in groups[g] if c['op']=='insert')>=4)[0]
    pre_n=0
    for g in sorted(groups.keys()):
        if g==gl2:break
        pre_n+=len(groups[g])
    ctl(b401_after=pre_n+2)
    rep=reflect();ctl(reset=1)
    rr=[r for r in rep if r['g']==gl2][0]
    print('T8DBG',gl2,rr,len(groups[gl2]),[ (c['store'],c['op']) for c in groups[gl2]][:8],pre_n)
    st=pg.evaluate(f"(glScnList.find(x=>x.id=={sid}).result.reflect||{{}})['{gl2}']?.state")
    mk=f"高松応援 #{sid}-{gl2.replace('gl:','')}"
    left=len(sql("select 1 from bt_shifts where memo=%s",mk))
    check('T8b 途中で期限切れ→戻せない行は残り、状態は partial と記録（rolledback と偽らない）',st=='partial' and left>=1,f'{st} 残り{left} {rr["st"][:40]}')
    check('T8b 期限切れの画面表示が「戻しました」になっていない','戻せず残っています' in rr['st'],rr['st'][:50])
    rep=reflect();rg=[r for r in rep if r['g']==gl2]
    check('T8b 残りがあるグループは再実行しても自動で続けない',rg and rg[0]['st']!='反映しました',rg[0]['st'] if rg else '')
    pg.evaluate(f"glUndoGroup({sid},'{gl2}','補償').then(()=>glPreview({sid}))");pg.wait_for_timeout(4000)
    check('T8b ログインし直して戻すと残りが消える',len(sql("select 1 from bt_shifts where memo=%s",mk))==0)
    # ---- T9 反映記録欄の描画（書込みなし）
    html=pg.evaluate("glScnHtml()")
    check('T9 反映した記録の欄が出る','反映した記録' in html and 'この反映を戻す' in html)
    pg.evaluate("GL_REFLECT_ENABLED=false");html=pg.evaluate("glScnHtml()")
    check('T9 無効の間は反映ボタンも戻すボタンも出ない','確定して出勤簿へ反映（' not in html and '<button class="btn btn-ghost" onclick="glUndoDone' not in html and 'まだ使えません' in html)
    # ---- T10 予約の先読み（読取のみ・画面描画）
    pg.wait_for_timeout(2000)
    r=pg.evaluate("(()=>{const f=glFcGet();if(!f||!f.ok)return {ok:false,msg:f&&f.msg,st:btResState};const h=glFcHtml(null);return {ok:true,n:f.n,days:f.days.length,F30:f.F[30],F60:f.F[60],html:h.length,hasWeek:h.includes('今日から7日ずつ'),hasMonth:h.includes('月ごとの送迎車1台・2台の比較'),hasHour:h.includes('時間帯別の必要人数'),hasCost:h.includes('車両の費用は未設定'),lv:f.days.filter(d=>d.m==='level').length,nan:JSON.stringify(f.days).includes('null')&&false}})()")
    check('T10 予約の先読みが作れる（予約カーブ・184日分）',r.get('ok') and r['days']==184 and r['n']>=400,str({k:r.get(k) for k in ('n','days','F30','F60','msg','st')}))
    check('T10 週・月・時間帯の3つの表と「車両費は未設定」の注記が出る',r.get('hasWeek') and r.get('hasMonth') and r.get('hasHour') and r.get('hasCost'),str(r))
    r2=pg.evaluate("(()=>{const f=glFcGet();return f.days.every(d=>isFinite(d.ev)&&d.hours.every(h=>isFinite(h.uLo)&&isFinite(h.uHi)&&h.uLo<=h.uHi+1e-9))})()")
    check('T10 全日の見込みが数値で、相乗り下限≦上限',r2)
    r3=pg.evaluate("(()=>{const a=glFcBy();const b=Object.keys(a).length;return [b,glBlockScore(curMonth,0,glResBy()).sc]})()")
    check('T10 週の推奨に先読みが使われる',r3[0]==184,str(r3))
    # ---- T11 計画条件（出勤簿にない予定）・未入力は動かせない・出張は二重配置ではない
    pg.evaluate("GL.plans={};GL.plans['GL高松.2027-01-21']={from:'2027-01-21',fromP:'',to:'2027-01-27',toP:'AM',at:'glgap'};GL.plans['武山雄人.2027-01-21']={from:'2027-01-21',fromP:'',to:'2027-01-27',toP:'AM',at:'spk'};GL.plans['齊藤竣一.2027-01-27p']={from:'2027-01-27',fromP:'PM',to:'2027-01-27',toP:'',at:'bt'}")
    q=pg.evaluate("[glPlanOf('武山雄人','2027-01-21').at,glPlanOf('武山雄人','2027-01-27').at,glPlanOf('武山雄人','2027-01-27').part,glPlanOf('武山雄人','2027-01-28').at,glGapOf('2027-01-20'),glGapOf('2027-01-21'),glGapOf('2027-01-27'),glGapOf('2027-01-28'),glPlanOf('齊藤竣一','2027-01-27').at,glPlanOf('齊藤竣一','2027-01-27').part]")
    check('T11 計画の日付判定（終日・午前まで・午後から）',q==['spk','spk',True,None,None,'full','part',None,'bt',True],str(q))
    r=pg.evaluate("(()=>{const a=glHomeImpact('武山雄人',['2027-01-20','2027-01-21'],['2027-01-20','2027-01-21']);const b=glHomeImpact('武山雄人',['2027-01-20','2027-01-21'],['2027-01-20']);return [a.planNg.length,b.planNg.length]})()")
    check('T11 計画と重なる日は高松に置けない・移動日の余白は数えない',r==[1,0],str(r))
    r=pg.evaluate("(()=>{const run=glRun('3',glMonths());let bad=0,gap=0;Object.values(run.res).forEach(R=>{R.blocks.forEach(b=>{if(b.dates.some(d=>d>='2027-01-21'&&d<='2027-01-26'))bad++;gap+=(b.gapDates||[]).length;});R.dayList.forEach(d=>{if(d.dt>='2027-01-21'&&d.dt<='2027-01-26'&&d.gl)bad++;});});return [bad,gap]})()")
    check('T11 GL不在の計画の日にGLを置かない',r[0]==0 and r[1]==6,str(r))
    r=pg.evaluate("(()=>{const x=glJudge([{g:'g',store:'bt',date:'2099-01-01',name:'x',op:'insert',unk:true,before:null,sym:'●'}],{bt:{},nha:{},spk:{}});return x[0].pst+'|'+x[0].msg})()")
    check('T11 本人の予定が未入力の日は確定できない',r.startswith('ng|その日の本人の予定が未入力'),r)
    r2a=pg.evaluate("glExecMissing().length");pg.evaluate("GL.vals={}");r=pg.evaluate("glExecMissing().length==2");r2=pg.evaluate("(()=>{GL_REFLECT_ENABLED=true;return glExecMissing().length})()")
    pg.evaluate("GL_REFLECT_ENABLED=false")
    check('T11 休憩・引継ぎ・2台目導入日が未設定の間は確定不可の理由が出る',r and r2==2 and r2a==0,str((r,r2,r2a)))
    r=pg.evaluate("(()=>{const c=glFcCond('base');GL.vals.ride_min={v:10,st:'set'};GL.vals.margin_min={v:null,st:'unset'};const a=glFcCond('base').cycle;GL.vals.margin_min={v:15,st:'set'};return [a,glFcCond('base').cycle,glFcCond('low').scn,glFcCond('high').scn]})()")
    check('T11 往復の実測と余裕を足して1便の所要時間にする',r[0]==10 and r[1]==25 and r[2]==0.8 and r[3]==1.2,str(r))
    r=pg.evaluate("(()=>{const f=glFcCompute(btRes,jstToday(),Object.assign({},glFcCond('base'),{adj:{},scn:1}),60);const g=glFcCompute(btRes,jstToday(),Object.assign({},glFcCond('base'),{adj:{},scn:1.2}),60);const k=glFcCompute(btRes,jstToday(),Object.assign({},glFcCond('base'),{adj:{[jstToday().slice(0,7)]:2},scn:1}),60);return [f.days[3].ev,g.days[3].ev,k.days[3].ev,!!f.first,f.nBk>=0]})()")
    check('T11 需要想定・月の補正が見込みに掛かる',abs(r[1]/r[0]-1.2)<1e-6 and abs(r[2]/r[0]-2)<1e-6 and r[3] and r[4],str(r))
    html=pg.evaluate("(()=>{GL.vals={};GL.plans={};return glFcHtml(null)})()")
    check('T11 予測の対象・検証方法・60日より先の注記が画面に出る','高松（BUDDICA' in html and '予測精度は未検証' in html and '季節性' in html and '低め想定' in html and '高め想定' in html)
    check('本番への書込は一度もなかった',not violations,str(violations))
    check('画面エラーなし',not [e for e in errs],str(errs[:2]))
    b.close()
print('RESULT',sum(1 for r in results if r[1]),'/',len(results))
shim.terminate()
