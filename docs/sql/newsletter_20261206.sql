-- 案内メール（hq.html 顧客管理 → 案内メール / newsletter.html）第1段  2026-12-06
-- 連絡先の区分・セグメント・配信停止リスト・配信の記録と計測。送信はしない（第2段で Resend）。
-- 既存の表・関数は変えない。戻し方: newsletter_20261206_rollback.sql
-- 関数はすべて「管理APPにログインした人だけ」（authenticated）が使える。anon は不可。

-- ===== 表 =====
-- 配信停止・不達・苦情・手動除外。ここにあるアドレスには送らない
create table if not exists public.nl_suppressions(
  mail text primary key check (mail = lower(mail)),
  reason text not null check (reason in ('unsubscribe','bounce','complaint','manual')),
  store text, note text,
  created_at timestamptz not null default now()
);
-- 受け取りの同意（特商法の承諾。予約画面のチェック欄などから入れる。第1段は空）
create table if not exists public.nl_consents(
  mail text primary key check (mail = lower(mail)),
  source text, consented_at timestamptz not null default now()
);
-- 保存したセグメント（絞り込み条件）
create table if not exists public.nl_segments(
  id bigserial primary key, name text not null, filter jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
-- 1回の配信＝1行。配信数・不達・クリック・停止は第2段までは手入力
create table if not exists public.nl_campaigns(
  campaign text primary key check (campaign ~ '^[0-9]{6}_[a-z]+_[a-z0-9_]+$'), -- utm_campaign と同じ（例 202601_nha_spring）。数字だけは Meta広告判定になるので不可
  store text not null check (store in ('nha','spk','tak','all')),
  sent_on date not null,
  subject text, segment_id bigint references public.nl_segments(id) on delete set null,
  sent int, bounced int, clicks int, unsubscribed int,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- 送った相手（予約との照合用）
create table if not exists public.nl_recipients(
  campaign text not null references public.nl_campaigns(campaign) on delete cascade,
  mail text not null, store text,
  primary key (campaign, mail)
);
alter table public.nl_suppressions enable row level security;
alter table public.nl_consents enable row level security;
alter table public.nl_segments enable row level security;
alter table public.nl_campaigns enable row level security;
alter table public.nl_recipients enable row level security;
revoke all on public.nl_suppressions, public.nl_consents, public.nl_segments, public.nl_campaigns, public.nl_recipients from anon, authenticated;

-- ===== 連絡先と区分（メール単位・小文字） =====
-- 那覇・札幌：mk.sheet ＋ nha_reservations / reservations の mail。高松は別DBのため未対応
-- 区分は上から順に最初に当たったもの（スレッド「配信対象の線引きと送信上限を確認」の案）
create or replace view mk.nl_contacts_v as
with b as (
  select s.store, s.res_id, s.own_or_ota='自社' own, coalesce(s.cancelled,false) cx, s.lend_date, s.return_date, s.sales, s.customer_type ctype,
         lower(trim(coalesce(n.mail, r.mail))) mail, coalesce(n.name, r.name) nm
  from mk.sheet s
  left join public.nha_reservations n on s.store='nha' and n.id::text=s.res_id
  left join public.reservations r on s.store='spk' and r.id::text=s.res_id),
m as (select mail,
   (array_agg(store order by lend_date desc))[1] store,
   (array_agg(nm order by lend_date desc))[1] nm,
   bool_or(own and not cx) own_ok, bool_or(own) own_any, bool_or(res_id ~* '(demo|qa|test)') test_res,
   max(return_date) filter (where own and not cx and lend_date<=current_date) last_used,
   min(lend_date) filter (where not cx and coalesce(return_date,lend_date)>=current_date) next_lend,
   (count(*) filter (where own and not cx))::int trips,
   round(sum(sales) filter (where own and not cx)) sales,
   (array_agg(ctype order by lend_date desc) filter (where own and not cx))[1] ctype
  from b where coalesce(mail,'')<>'' group by mail)
select m.*, case
  when mail !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then '01 形式不正'
  when test_res or split_part(mail,'@',2) ~ '(^|\.)(mileshare\.jp|g-lines\.jp|rent-handyman\.(jp|com)|hdm-rentacar\.jp|example\.com|t\.com)$' then '02 社内・テスト'
  when split_part(mail,'@',2) ~ '\.(uk|de|fr|it|es|nl|be|at|ie|pt|se|dk|fi|pl|cz|gr|hu|ro|bg|hr|si|sk|lt|lv|ee|lu|mt|cy)$' then '03 EU・英国'
  when split_part(mail,'@',1) in ('info','admin','support','contact','sales','office','noreply','no-reply','webmaster','postmaster') then '04 共用アドレス'
  when not own_any then '05 OTAのみ'
  when not own_ok then '06 公式はキャンセルのみ'
  when next_lend is not null then '07 今後の予約・利用中'
  when last_used >= current_date - interval '12 months' then '08 送信可 12か月以内'
  when last_used >= current_date - interval '24 months' then '09 送信可 12〜24か月'
  else '10 24か月超' end cls
from m;
revoke all on mk.nl_contacts_v from anon, authenticated;

-- 画面用：公式の客（区分 05 OTAのみ は件数だけ。アドレスは返さない）
create or replace function public.nl_contacts()
returns table(mail text, nm text, store text, cls text, last_used date, next_lend date, trips int, sales numeric, ctype text, suppressed text, consent boolean)
language sql stable security definer set search_path to 'public','mk' as $$
  select v.mail, v.nm, v.store, v.cls, v.last_used, v.next_lend, v.trips, v.sales, v.ctype, s.reason, c.mail is not null
  from mk.nl_contacts_v v left join public.nl_suppressions s using (mail) left join public.nl_consents c using (mail)
  where v.cls <> '05 OTAのみ';
$$;

-- 画面用：区分ごとの件数（OTAのみも含む）
create or replace function public.nl_class_counts()
returns table(store text, cls text, n int)
language sql stable security definer set search_path to 'public','mk' as $$
  select store, cls, count(*)::int from mk.nl_contacts_v group by 1,2 order by 2,1;
$$;

-- ===== 計測 =====
-- 予約（utm）: mk.sheet entry='newsletter' かつ entry_campaign=campaign。キャンセル除く
-- 予約（照合）: 送った相手のアドレスの自社予約で、配信日〜30日以内に予約が入り、utm で数えていないもの
create or replace function public.nl_dashboard()
returns jsonb language sql stable security definer set search_path to 'public','mk' as $$
with c as (select * from public.nl_campaigns),
s as (select s.store, s.res_id, s.booked_date, s.sales, s.entry, s.entry_campaign, s.own_or_ota,
        lower(trim(coalesce(n.mail, r.mail))) mail
      from mk.sheet s
      left join public.nha_reservations n on s.store='nha' and n.id::text=s.res_id
      left join public.reservations r on s.store='spk' and r.id::text=s.res_id
      where not coalesce(s.cancelled,false)),
u as (select c.campaign, s.res_id, s.store, s.booked_date, s.sales from c join s on s.entry='newsletter' and s.entry_campaign=c.campaign),
m as (select distinct on (s.store, s.res_id) c.campaign, s.res_id, s.store, s.booked_date, s.sales
      from c join public.nl_recipients r on r.campaign=c.campaign
      join s on s.mail=r.mail and s.own_or_ota='自社' and s.booked_date between c.sent_on and c.sent_on+30
      where not exists (select 1 from u where u.res_id=s.res_id and u.store=s.store)
      order by s.store, s.res_id, c.sent_on desc),
camp as (select c.*, (select count(*) from public.nl_recipients r where r.campaign=c.campaign) recipients,
   (select count(*) from u where u.campaign=c.campaign) utm_n, (select coalesce(sum(sales),0) from u where u.campaign=c.campaign) utm_yen,
   (select count(*) from m where m.campaign=c.campaign) match_n, (select coalesce(sum(sales),0) from m where m.campaign=c.campaign) match_yen
   from c),
allb as (select res_id, store, booked_date, sales from u union select res_id, store, booked_date, sales from m),
mon as (select to_char(booked_date,'YYYY-MM') ym, count(*) n, sum(sales) yen from allb group by 1)
select jsonb_build_object(
  'campaigns', coalesce((select jsonb_agg(to_jsonb(camp) order by sent_on desc, campaign) from camp),'[]'),
  'months', coalesce((select jsonb_agg(to_jsonb(mon) order by ym) from mon),'[]'),
  'segments', coalesce((select jsonb_agg(to_jsonb(g) order by id) from public.nl_segments g),'[]'),
  'own_month_yen', (select sum(sales) from mk.sheet where own_or_ota='自社' and not coalesce(cancelled,false) and booked_date>=date_trunc('month',current_date)),
  'read_at', now());
$$;

-- ===== 書き込み（画面から） =====
create or replace function public.nl_campaign_save(p jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  insert into public.nl_campaigns(campaign, store, sent_on, subject, segment_id, sent, bounced, clicks, unsubscribed, note)
  values (p->>'campaign', p->>'store', (p->>'sent_on')::date, nullif(p->>'subject',''), nullif(p->>'segment_id','')::bigint,
          nullif(p->>'sent','')::int, nullif(p->>'bounced','')::int, nullif(p->>'clicks','')::int, nullif(p->>'unsubscribed','')::int, nullif(p->>'note',''))
  on conflict (campaign) do update set store=excluded.store, sent_on=excluded.sent_on, subject=excluded.subject, segment_id=excluded.segment_id,
    sent=excluded.sent, bounced=excluded.bounced, clicks=excluded.clicks, unsubscribed=excluded.unsubscribed, note=excluded.note, updated_at=now();
end $$;

-- 送った相手を記録（置き換え）。停止リストと送信可以外の区分は自動で外す。入った件数を返す
create or replace function public.nl_recipients_set(p_campaign text, p_mails text[])
returns int language plpgsql security definer set search_path to 'public','mk' as $$
declare k int;
begin
  delete from public.nl_recipients where campaign=p_campaign;
  insert into public.nl_recipients(campaign, mail, store)
  select p_campaign, v.mail, v.store from mk.nl_contacts_v v
  where v.mail = any(select lower(trim(x)) from unnest(p_mails) x)
    and v.cls in ('08 送信可 12か月以内','09 送信可 12〜24か月')
    and not exists (select 1 from public.nl_suppressions s where s.mail=v.mail);
  get diagnostics k = row_count; return k;
end $$;

create or replace function public.nl_suppress(p_mail text, p_reason text, p_note text default null)
returns void language sql security definer set search_path to 'public','mk' as $$
  insert into public.nl_suppressions(mail, reason, note, store)
  values (lower(trim(p_mail)), p_reason, nullif(p_note,''), (select store from mk.nl_contacts_v where mail=lower(trim(p_mail))))
  on conflict (mail) do update set reason=excluded.reason, note=excluded.note;
$$;
create or replace function public.nl_unsuppress(p_mail text)
returns void language sql security definer set search_path to 'public' as $$
  delete from public.nl_suppressions where mail=lower(trim(p_mail));
$$;
create or replace function public.nl_suppressions_list()
returns setof public.nl_suppressions language sql stable security definer set search_path to 'public' as $$
  select * from public.nl_suppressions order by created_at desc;
$$;

create or replace function public.nl_segment_save(p jsonb)
returns bigint language plpgsql security definer set search_path to 'public' as $$
declare i bigint;
begin
  if nullif(p->>'id','') is null then
    insert into public.nl_segments(name, filter) values (p->>'name', coalesce(p->'filter','{}')) returning id into i;
  else
    update public.nl_segments set name=p->>'name', filter=coalesce(p->'filter','{}'), updated_at=now() where id=(p->>'id')::bigint returning id into i;
  end if;
  return i;
end $$;
create or replace function public.nl_segment_delete(p_id bigint)
returns void language sql security definer set search_path to 'public' as $$
  delete from public.nl_segments where id=p_id;
$$;

do $$ declare f text; begin
  foreach f in array array['nl_contacts()','nl_class_counts()','nl_dashboard()','nl_campaign_save(jsonb)','nl_recipients_set(text,text[])',
    'nl_suppress(text,text,text)','nl_unsuppress(text)','nl_suppressions_list()','nl_segment_save(jsonb)','nl_segment_delete(bigint)'] loop
    execute 'revoke all on function public.'||f||' from public, anon';
    execute 'grant execute on function public.'||f||' to authenticated';
  end loop;
end $$;
