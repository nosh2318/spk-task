-- Kitaca 管理画面（チャージ・残高補正・履歴）— 追加のみ。既存の2関数と既存の行は無変更。
-- omni-review 条件付き判定の必須3点を反映済み（履歴SELECT修正／partner除外／サーバ側 actor 記録）。
-- 管理画面はログイン済みのスタッフ（authenticated・パートナー除く）のみ。anon には実行権限を与えない。
alter table public.spk_kitaca_log add column if not exists kind text not null default 'use' check (kind in ('use','charge','adjust'));
alter table public.spk_kitaca_log add column if not exists memo text not null default '';
alter table public.spk_kitaca_log add column if not exists delta integer;   -- チャージ額／補正差（記録用・残高は balance が正）
alter table public.spk_kitaca_log add column if not exists actor text not null default '';   -- サーバ側で JWT から付ける実際の書込者

-- 履歴＋最新残高（読むだけ）
create or replace function public.spk_kitaca_admin_state()
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $$
declare cards jsonb; hist jsonb;
begin
  if auth.uid() is null or coalesce(auth.role(),'')<>'authenticated' or (select private.kyoritsu_is_me()) then return jsonb_build_object('ok',false,'error','forbidden'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('card',c.card,'balance',l.balance,'at',to_char(l.created_at at time zone 'Asia/Tokyo','MM/DD HH24:MI'),'by',l.entered_by,'low',(l.balance is not null and l.balance<1000)) order by c.card),'[]'::jsonb)
    into cards from (values ('A'),('B')) c(card)
    left join lateral (select * from spk_kitaca_log k where k.card=c.card and not k.deleted order by k.created_at desc, k.id desc limit 1) l on true;
  select coalesce(jsonb_agg(x.h order by x.ord desc, x.id desc),'[]'::jsonb) into hist from (
    select k.created_at ord, k.id id, jsonb_build_object('card',k.card,'balance',k.balance,'kind',k.kind,'delta',k.delta,'plan',k.plan,'memo',k.memo,'at',to_char(k.created_at at time zone 'Asia/Tokyo','MM/DD HH24:MI'),'by',k.entered_by) h
    from spk_kitaca_log k where not k.deleted order by k.created_at desc, k.id desc limit 30) x;
  return jsonb_build_object('ok',true,'cards',cards,'history',hist);
end $$;

-- チャージ（＋金額）／残高を直す（実残高に合わせる）。1回＝1行追記。
create or replace function public.spk_kitaca_admin_record(p_card text,p_kind text,p_amount integer,p_memo text default '',p_by text default '')
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $$
declare cur integer; nb integer; d integer;
begin
  if auth.uid() is null or coalesce(auth.role(),'')<>'authenticated' or (select private.kyoritsu_is_me()) then return jsonb_build_object('ok',false,'error','forbidden'); end if;
  if p_card is null or p_card not in ('A','B') then return jsonb_build_object('ok',false,'error','bad_card'); end if;
  if p_kind is null or p_kind not in ('charge','adjust') then return jsonb_build_object('ok',false,'error','bad_kind'); end if;
  perform pg_advisory_xact_lock(hashtext('spk_kitaca_'||p_card));
  select balance into cur from spk_kitaca_log where card=p_card and not deleted order by created_at desc, id desc limit 1;
  if p_kind='charge' then
    if p_amount is null or p_amount<1 or p_amount>50000 then return jsonb_build_object('ok',false,'error','bad_amount'); end if;
    if cur is null then return jsonb_build_object('ok',false,'error','no_base'); end if;   -- 元の残高が無い時は「残高を直す」で入れる
    nb:=cur+p_amount; d:=p_amount;
  else
    if p_amount is null or p_amount<0 or p_amount>50000 then return jsonb_build_object('ok',false,'error','bad_amount'); end if;
    nb:=p_amount; d:=p_amount-coalesce(cur,0);
  end if;
  if nb>50000 then return jsonb_build_object('ok',false,'error','over_limit'); end if;
  insert into spk_kitaca_log(card,balance,plan,task_id,entered_by,kind,memo,delta,actor,created_at)
    values (p_card,nb,case p_kind when 'charge' then 'チャージ' else '補正' end,'',left(coalesce(nullif(trim(p_by),''),'管理画面'),20),p_kind,left(coalesce(p_memo,''),60),d,
            'APP:'||split_part(coalesce(auth.jwt()->>'email',''),'@',1),clock_timestamp());
  return spk_kitaca_admin_state();
end $$;

revoke all on function public.spk_kitaca_admin_state(), public.spk_kitaca_admin_record(text,text,integer,text,text) from public, anon;
grant execute on function public.spk_kitaca_admin_state(), public.spk_kitaca_admin_record(text,text,integer,text,text) to authenticated;
