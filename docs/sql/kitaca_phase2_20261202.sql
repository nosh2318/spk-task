-- Kitaca 第2弾（札幌 main DB）— 追加・差し替え。個人情報なし。
-- （route_targets への id 追加は omni-review の必須条件で削除：anon 出力に予約番号由来のIDを載せない）
-- 1) spk_kitaca_state の赤札待ち 60分→30分
-- 2) 未入力Slack通知：重複防止表 spk_kitaca_alert_sent と一覧関数 spk_kitaca_unentered（service_role 専用）
CREATE OR REPLACE FUNCTION public.spk_kitaca_state(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare s text; cards jsonb; al jsonb;
begin
  select name into s from staff where share_token::text=p_token and coalesce(active,true)=true limit 1;   -- 既存の spk_staff_punch 等と同じ直接参照
  if s is null then return jsonb_build_object('ok',false,'error','invalid_token'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('card',c.card,'balance',l.balance,'at',to_char(l.created_at at time zone 'Asia/Tokyo','MM/DD HH24:MI'),'by',l.entered_by,'low',(l.balance is not null and l.balance<1000)) order by c.card),'[]'::jsonb)
    into cards
    from (values ('A'),('B')) c(card)
    left join lateral (select * from spk_kitaca_log k where k.card=c.card and not k.deleted order by k.created_at desc, k.id desc limit 1) l on true;
  -- 未入力：自分の担当・手段が公共交通（地下鉄/JR/バス/公共交通）・完了から30分以上・記録なし
  select coalesce(jsonb_agg(jsonb_build_object('task_id',t._id,'name',left(coalesce(t.name,''),2),'type',t.type,'time',t.time)),'[]'::jsonb) into al
    from tasks t
    where t.assignee=s and coalesce(t.deleted,false)=false and coalesce(t.done,false)=true
      and t.date>=((now() at time zone 'Asia/Tokyo')::date-1)::text
      and substring(t.changed_json from '"_moveMeans":\s*"([^"]+)"') in ('地下鉄','JR','バス','公共交通')
      and t.updated_at < now()-interval '30 minutes'
      and not exists(select 1 from spk_kitaca_log k where k.task_id=t._id and not k.deleted);
  return jsonb_build_object('ok',true,'cards',cards,'alerts',al);
end $function$;

create table if not exists public.spk_kitaca_alert_sent(
  task_id text primary key,
  sent_at timestamptz not null default now()
);
alter table public.spk_kitaca_alert_sent enable row level security;
revoke all on public.spk_kitaca_alert_sent from anon, authenticated;

create or replace function public.spk_kitaca_unentered()
returns jsonb language sql security definer set search_path to 'public','pg_temp' as $$
  select coalesce(jsonb_agg(jsonb_build_object('task_id',t._id,'staff',t.assignee,'date',t.date,'type',t.type,'time',t.time) order by t.date,t.time),'[]'::jsonb)
  from tasks t
  where coalesce(t.assignee,'')<>'' and coalesce(t.deleted,false)=false and coalesce(t.done,false)=true
    and t.date>=((now() at time zone 'Asia/Tokyo')::date-1)::text
    and substring(t.changed_json from '"_moveMeans":\s*"([^"]+)"') in ('地下鉄','JR','バス','公共交通')
    and t.updated_at < now()-interval '30 minutes'
    and t.updated_at >= timestamptz '2026-12-02 16:00:00+09'   -- 運用開始前に完了した分は通知しない
    and not exists(select 1 from spk_kitaca_log k where k.task_id=t._id and not k.deleted)
    and not exists(select 1 from spk_kitaca_alert_sent a where a.task_id=t._id);
$$;
revoke all on function public.spk_kitaca_unentered() from public, anon, authenticated;
grant execute on function public.spk_kitaca_unentered() to service_role;
