-- Kitaca残高登録（札幌 main DB）— 追加のみ。既存の表・関数・RLSは無変更。
create table if not exists public.spk_kitaca_log(
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  card text not null check (card in ('A','B')),
  balance integer not null check (balance between 0 and 50000),
  plan text not null default '',      -- 使った案（最短/最安/初期残高 等）
  task_id text not null default '',   -- 使ったタスク(_id)。初期残高などは空
  entered_by text not null,           -- 入力者（個別URLのスタッフ名）
  deleted boolean not null default false
);
alter table public.spk_kitaca_log enable row level security;
revoke all on public.spk_kitaca_log from anon, authenticated;   -- 読み書きは下の関数だけ

create or replace function public.spk_kitaca_state(p_token text)
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $$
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
      and t.updated_at < now()-interval '60 minutes'
      and not exists(select 1 from spk_kitaca_log k where k.task_id=t._id and not k.deleted);
  return jsonb_build_object('ok',true,'cards',cards,'alerts',al);
end $$;

create or replace function public.spk_kitaca_record(p_token text,p_card text,p_balance integer,p_plan text default '',p_task_id text default '')
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $$
declare s text;
begin
  select name into s from staff where share_token::text=p_token and coalesce(active,true)=true limit 1;   -- 既存の spk_staff_punch 等と同じ直接参照
  if s is null then return jsonb_build_object('ok',false,'error','invalid_token'); end if;
  if p_card is null or p_card not in ('A','B') then return jsonb_build_object('ok',false,'error','bad_card'); end if;
  if p_balance is null or p_balance<0 or p_balance>50000 then return jsonb_build_object('ok',false,'error','bad_balance'); end if;
  if coalesce(p_task_id,'')<>'' and not exists(select 1 from tasks t where t._id=p_task_id and t.assignee=s) then return jsonb_build_object('ok',false,'error','not_assigned'); end if;
  insert into spk_kitaca_log(card,balance,plan,task_id,entered_by) values (p_card,p_balance,left(coalesce(p_plan,''),20),coalesce(p_task_id,''),s);
  return spk_kitaca_state(p_token);
end $$;

revoke all on function public.spk_kitaca_state(text), public.spk_kitaca_record(text,text,integer,text,text) from public;
grant execute on function public.spk_kitaca_state(text), public.spk_kitaca_record(text,text,integer,text,text) to anon, authenticated;
