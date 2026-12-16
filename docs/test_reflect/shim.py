# 本番から切り離した検証環境：ローカル Postgres（pgserver）＋ PostgREST 相当の薄い口。本番には一切つながない
import json,re,sys,threading,urllib.parse
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import pgserver,psycopg2,psycopg2.extras
class DB:
    def __init__(s,path):
        s.srv=pgserver.get_server(path);s.uri=s.srv.get_uri();s.lock=threading.Lock()
        s.c=psycopg2.connect(s.uri);s.c.autocommit=True
        s.fail_after=None;s.writes=0;s.log=[]
    def ex(s,sql,args=None):
        with s.lock:
            cur=s.c.cursor(cursor_factory=psycopg2.extras.RealDictCursor);cur.execute(sql,args or None)
            return cur.fetchall() if cur.description else []
SCHEMA='''
drop table if exists nha_shifts,bt_shifts,shifts,shifthub_scenarios,shifthub_conditions,audit_log cascade;
create table audit_log(id bigserial primary key,tbl text,op text,actor text,old jsonb,new jsonb,at timestamptz default now());
create table nha_shifts(date text not null,staff_name text not null,symbol text default '',start_time text default '',end_time text default '',memo text default '',status text default '確定',furikae_src text,primary key(date,staff_name));
create table bt_shifts(date text not null,staff_name text not null,symbol text default '',start_time text default '',end_time text default '',memo text default '',status text default '',primary key(date,staff_name));
create table shifts(id bigserial primary key,date text not null,staff_name text not null,symbol text default '',start_time text default '',end_time text default '',memo text default '',updated_at timestamptz default now(),store text default 'NAHA',status text not null default '確定' check(status in('計画','確定')),unique(date,staff_name));
create table shifthub_scenarios(id bigserial primary key,name text not null,conditions jsonb not null default '{}',result jsonb,created_by uuid,created_at timestamptz default now(),deleted boolean not null default false);
create table shifthub_conditions(id bigserial primary key,kind text,store text,key text,value jsonb,state text,valid_from date,valid_to date,note text,source text,updated_by uuid,updated_at timestamptz default now(),deleted boolean not null default false);
create or replace function _audit() returns trigger language plpgsql as $$ begin
 insert into audit_log(tbl,op,actor,old,new) values(TG_TABLE_NAME,TG_OP,coalesce(nullif(current_setting('request.actor',true),''),'staff'),case when TG_OP<>'INSERT' then to_jsonb(OLD) end,case when TG_OP<>'DELETE' then to_jsonb(NEW) end);
 return coalesce(NEW,OLD); end $$;
create trigger a1 after insert or update or delete on nha_shifts for each row execute function _audit();
create trigger a2 after insert or update or delete on bt_shifts for each row execute function _audit();
create trigger a3 after insert or update or delete on shifts for each row execute function _audit();
create trigger a4 after insert or update or delete on shifthub_scenarios for each row execute function _audit();
'''
TABLES={'nha_shifts','bt_shifts','shifts','shifthub_scenarios','shifthub_conditions'}
def where(qs):
    w=[];a=[]
    for k,vs in qs.items():
        if k in('select','order','limit','offset'):continue
        for v in vs:
            m=re.match(r'(eq|gte|lte|is|neq)\.(.*)$',v,re.S)
            if not m:raise ValueError('filter '+k+'='+v)
            op,val=m.groups()
            if op=='eq':w.append(f'"{k}"=%s');a.append(val)
            elif op=='gte':w.append(f'"{k}">=%s');a.append(val)
            elif op=='lte':w.append(f'"{k}"<=%s');a.append(val)
            elif op=='neq':w.append(f'"{k}"<>%s');a.append(val)
            elif op=='is':w.append(f'"{k}" is '+('null' if val=='null' else 'not null' if val=='not.null' else 'false' if val=='false' else 'true'))
    return (' where '+' and '.join(w)) if w else '',a
def mk(db):
    class H(BaseHTTPRequestHandler):
        def log_message(s,*a):pass
        def _do(s,method):
            u=urllib.parse.urlparse(s.path);qs=urllib.parse.parse_qs(u.query,keep_blank_values=True)
            if u.path=='/_ctl':
                body=json.loads(s.rfile.read(int(s.headers.get('content-length') or 0)) or b'{}')
                if body.get('sql'):
                    out=db.ex(body['sql'],body.get('args'))
                    return s._send(200,json.loads(json.dumps(out,default=str)))
                if 'fail_after' in body:db.fail_after=body['fail_after'];db.writes=0
                if 'b401_after' in body:db.b401=body['b401_after'];db.bw=0
                if 'hook' in body:db.hook=(body['hook'][0],body['hook'][1]);db.writes=0
                if body.get('reset'):db.b401=None;db.fail_after=None;db.hook=None;db.writes=0
                return s._send(200,{'ok':1})
            t=u.path.rsplit('/',1)[-1]
            if t not in TABLES:return s._send(404,{'message':'no table '+t})
            actor=s.headers.get('x-hdm-actor') or ''
            if t=='bt_shifts' and getattr(db,'b401',None) is not None:
                if method in('POST','PATCH','DELETE'):db.bw=getattr(db,'bw',0)+1
                if db.bw>db.b401:return s._send(401,{'message':'JWT expired'})
            try:
                if method=='GET':
                    w,a=where(qs);sel=qs.get('select',['*'])[0];ob=qs.get('order',[''])[0]
                    o=''
                    if ob:o=' order by '+','.join('"%s" %s'%(p.split('.')[0],'desc' if p.endswith('.desc') else 'asc') for p in ob.split(','))
                    lim=int(qs.get('limit',['1000'])[0]);off=int(qs.get('offset',['0'])[0])
                    cols='*' if sel=='*' else ','.join('"%s"'%c for c in sel.split(','))
                    return s._send(200,db.ex(f'select {cols} from {t}{w}{o} limit {lim} offset {off}',a))
                n=int(s.headers.get('content-length') or 0);body=json.loads(s.rfile.read(n)) if n else None
                if method in('POST','PATCH','DELETE') and t in('nha_shifts','bt_shifts','shifts'):
                    db.writes+=1
                    if getattr(db,'hook',None) and db.writes==db.hook[0]+1:
                        with db.lock:db.c.cursor().execute(db.hook[1]);db.hook=None
                    if db.fail_after is not None and db.writes==db.fail_after+1:return s._send(500,{'message':'injected failure'})
                with db.lock:
                    cur=db.c.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
                    cur.execute("select set_config('request.actor',%s,false)",(actor,))
                    if method=='POST':
                        rows=body if isinstance(body,list) else [body]
                        out=[]
                        for r in rows:
                            ks=list(r.keys());cur.execute(f'insert into {t}({",".join(chr(34)+k+chr(34) for k in ks)}) values({",".join(["%s"]*len(ks))}) returning *',[json.dumps(r[k]) if isinstance(r[k],(dict,list)) else r[k] for k in ks]);out+=cur.fetchall()
                        return s._send(201,json.loads(json.dumps(out,default=str)))
                    w,a=where(qs)
                    if method=='PATCH':
                        ks=list(body.keys())
                        cur.execute(f'update {t} set {",".join(chr(34)+k+chr(34)+"=%s" for k in ks)}{w} returning *',[json.dumps(body[k]) if isinstance(body[k],(dict,list)) else body[k] for k in ks]+a)
                    else:cur.execute(f'delete from {t}{w} returning *',a)
                    return s._send(200,json.loads(json.dumps(cur.fetchall(),default=str)))
            except psycopg2.errors.UniqueViolation as e:
                return s._send(409,{'code':'23505','message':str(e)})
            except Exception as e:
                return s._send(400,{'message':str(e)})
        def _send(s,code,obj):
            b=json.dumps(obj,ensure_ascii=False,default=str).encode();s.send_response(code);s.send_header('Content-Type','application/json');s.send_header('Content-Length',str(len(b)));s.end_headers();s.wfile.write(b)
        do_GET=lambda s:s._do('GET');do_POST=lambda s:s._do('POST');do_PATCH=lambda s:s._do('PATCH');do_DELETE=lambda s:s._do('DELETE')
    return H
def start(port=0,path='/tmp/shiftinv_pg'):
    db=DB(path);db.c.cursor().execute(SCHEMA)
    srv=ThreadingHTTPServer(('127.0.0.1',port),mk(db));threading.Thread(target=srv.serve_forever,daemon=True).start()
    return db,srv,srv.server_address[1]
if __name__=='__main__':
    db,srv,port=start(int(sys.argv[1]) if len(sys.argv)>1 else 0);print('port',port);threading.Event().wait()
