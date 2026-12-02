-- 戻し：spk_kitaca_state を変更前の定義に戻し、追加物を消す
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
      and t.updated_at < now()-interval '60 minutes'
      and not exists(select 1 from spk_kitaca_log k where k.task_id=t._id and not k.deleted);
  return jsonb_build_object('ok',true,'cards',cards,'alerts',al);
end $function$;

drop function if exists public.spk_kitaca_unentered();
-- 表 spk_kitaca_alert_sent の削除は通知履歴の消去になるため、必要なら別途：drop table if exists public.spk_kitaca_alert_sent;
