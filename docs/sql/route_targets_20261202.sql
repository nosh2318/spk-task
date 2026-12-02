-- 経路画面用：今日・明日のお届け/回収だけ返す読取専用関数（main DB・札幌）
create or replace function public.route_targets()
returns json language sql stable security definer set search_path = public, pg_temp as $$
  with d as (select (now() at time zone 'Asia/Tokyo')::date as t0),
  x as (
    select t.date, t.type, t.assignee, t.done,
      (case when position(' ' in translate(btrim(coalesce(t.name,''),' 　'), '　', ' '))>0 then split_part(translate(btrim(coalesce(t.name,''),' 　'), '　', ' '), ' ', 1) else left(coalesce(t.name,''),2) end) as sei,
      nullif(t.changed_json::json->>'_timeChange','') as tc, nullif(t.changed_json::json->>'_ssTime','') as sst,
      (t.changed_json::json->>'_placeSource') as ps,
      nullif(t.changed_json::json->>'_ssPlace','') as ssp,
      (coalesce(nullif(t.changed_json::json->>'_timeChange',''),nullif(t.changed_json::json->>'_ssTime',''),nullif(t.changed_json::json->>'_manualTimeAt','')) is not null) as thuman,
      (coalesce(t.changed_json::json->>'_placeSource','') in ('manual','customer') or nullif(t.changed_json::json->>'_ssPlace','') is not null) as phuman,
      t.time as ttime, t.place as tplace,
      case when t.type='COL' then coalesce(nullif(r.col_time,''),nullif(r.return_time,'')) else coalesce(nullif(r.del_time,''),nullif(r.lend_time,'')) end as rtime,
      case when t.type='COL' then nullif(r.col_place,'') else nullif(r.del_place,'') end as rplace
    from tasks t left join reservations r on r.id = t.reservation_id, d
    where t.type in ('DEL','COL') and coalesce(t.deleted,false)=false
      and t.date in (d.t0::text, (d.t0+1)::text)
  )
  select coalesce(json_agg(json_build_object(
    'date', date, 'type', type, 'name', sei, 'assignee', coalesce(assignee,''), 'done', coalesce(done,false),
    'time', left(coalesce(tc, sst, case when thuman then ttime else coalesce(rtime,ttime) end),5),
    'place', case when ps='manual' then tplace
                  else coalesce(ssp, case when phuman then tplace else coalesce(rplace,tplace) end) end
  ) order by date, type), '[]'::json) from x;
$$;
revoke all on function public.route_targets() from public;
grant execute on function public.route_targets() to anon, authenticated;
