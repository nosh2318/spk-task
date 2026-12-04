-- 計画/確定：スタッフ側・勤怠関数を確定のみに（2026-12-04）
CREATE OR REPLACE FUNCTION public.attendance_log(p_store text, p_date text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_date text := coalesce(nullif(p_date,''), to_char((now() at time zone 'Asia/Tokyo')::date,'YYYY-MM-DD')); r jsonb;
  OFFS text[] := array['休','有','公','欠','×','希','代','夏','特','有休','代休','公休'];
begin
  if p_store='nha' then
    select coalesce(jsonb_agg(jsonb_build_object('staff',x.staff_name,'symbol',x.symbol,
      'shift_start',x.ss,'shift_end',x.se,'punch_start',x.ps,'punch_end',x.pe) order by x.staff_name),'[]'::jsonb) into r from (
      select coalesce(s.staff_name,a.staff_name) staff_name, s.symbol,
        coalesce(s.start_time,'') ss, coalesce(s.end_time,'') se,
        -- 2026-10-27: 承認済みの打刻行は HH:MM:SS → 画面は HH:MM のみ受け付けるため先頭5文字。手修正も表示
        case when coalesce(a.memo,'') in ('打刻','打刻中','仮申請','手修正') then left(coalesce(a.start_time,''),5) else '' end ps,
        case when coalesce(a.memo,'') in ('打刻','打刻中','仮申請','手修正') then left(coalesce(a.end_time,''),5) else '' end pe
      from (select * from nha_shifts where date::text=v_date and coalesce(symbol,'') <> all(OFFS) and (symbol='●' or coalesce(start_time,'')<>'')) s
      full join (
        select staff_name, start_time, end_time, memo from nha_attendance where date::text=v_date
        union all
        -- 2026-10-27: 承認前は個別URLの打刻（正式）を表示（勤怠行がない人だけ）
        select p.staff_name,
          coalesce(to_char((min(p.punched_at) filter (where p.kind='in')) at time zone 'Asia/Tokyo','HH24:MI'),''),
          coalesce(to_char((max(p.punched_at) filter (where p.kind='out')) at time zone 'Asia/Tokyo','HH24:MI'),''),
          '打刻'
        from nha_punches p
        where p.work_date::text=v_date and not p.deleted and not p.is_test
          and not exists (select 1 from nha_attendance a2 where a2.date::text=v_date and a2.staff_name=p.staff_name)
        group by p.staff_name
      ) a on a.staff_name=s.staff_name) x;
  elsif p_store='spk' then
    select coalesce(jsonb_agg(jsonb_build_object('staff',x.staff_name,'symbol',x.symbol,
      'shift_start',x.ss,'shift_end',x.se,'punch_start',x.ps,'punch_end',x.pe) order by x.staff_name),'[]'::jsonb) into r from (
      select coalesce(s.staff_name,a.staff_name) staff_name, s.symbol,
        coalesce(s.start_time,'') ss, coalesce(s.end_time,'') se,
        case when coalesce(a.memo,'') in ('打刻','打刻中','仮申請') then coalesce(a.start_time,'') else '' end ps,
        case when coalesce(a.memo,'') in ('打刻','打刻中','仮申請') then coalesce(a.end_time,'') else '' end pe
      from (select * from (select * from shifts where status='確定') shifts where date::text=v_date and coalesce(symbol,'') <> all(OFFS) and (symbol='●' or coalesce(start_time,'')<>'')) s
      full join (select * from spk_attendance where date::text=v_date) a on a.staff_name=s.staff_name) x;
  else r := '[]'::jsonb; end if;
  return jsonb_build_object('ok',true,'date',v_date,'rows',r);
end $function$;

CREATE OR REPLACE FUNCTION public.company_roster(p_store text)
 RETURNS TABLE(nm text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare d date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if p_store='spk' then
    return query select s.staff_name from (select * from shifts where status='確定') s
      where s.date::date=d
        and coalesce(s.symbol,'') not in ('公','有','休','欠','×','振','代','夏','特','育','産')
        and (coalesce(s.symbol,'')<>'' or coalesce(s.start_time,'')<>'');
  elsif p_store='nha' then
    return query select s.staff_name from nha_shifts s
      where s.date::date=d and s.status='確定'
        and coalesce(s.symbol,'') not in ('公','有','休','欠','×','振','代','夏','特','育','産')
        and (coalesce(s.symbol,'')<>'' or coalesce(s.start_time,'')<>'');
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.company_shift_today()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with d as (select to_char((now() at time zone 'Asia/Tokyo')::date,'YYYY-MM-DD') dd),
off as (select array['公','有','休','欠','×','振','代','夏','特','育','産','希','出'] a)
select jsonb_build_object(
 'spk', coalesce((select jsonb_agg(jsonb_build_object('nm',s.staff_name,'st',s.start_time,'en',s.end_time) order by s.start_time, s.staff_name)
          from (select * from shifts where status='確定') s, d, off where s.date=d.dd and not (coalesce(s.symbol,'') = any(off.a)) and coalesce(s.start_time,'')<>''),'[]'::jsonb),
 'nha', coalesce((select jsonb_agg(jsonb_build_object('nm',s.staff_name,'st',s.start_time,'en',s.end_time) order by s.start_time, s.staff_name)
          from nha_shifts s, d, off where s.date=d.dd and s.status='確定' and not (coalesce(s.symbol,'') = any(off.a)) and coalesce(s.start_time,'')<>''),'[]'::jsonb));
$function$;

CREATE OR REPLACE FUNCTION public.company_staff_tasks(p_store text)
 RETURNS TABLE(nm text, cnt integer, tok text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare d date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if p_store='spk' then
    return query
    with ros as (
      select s.staff_name nm from (select * from shifts where status='確定') s
      where s.date::date=d
        and coalesce(s.symbol,'') not in ('公','有','休','欠','×','振','代','夏','特','育','産','希')
        and coalesce(s.start_time,'')<>''
    ),
    tk as (
      select r.nm,
        (select st.share_token from staff st
          where regexp_replace(trim(st.name),'さん$','')=regexp_replace(trim(r.nm),'さん$','')
            and coalesce(st.active,true)=true limit 1) token
      from ros r
    )
    select tk.nm,
      coalesce((select count(*)::int from jsonb_array_elements((spk_staff_view(tk.token))->'tasks') e
                where coalesce((e->>'done')::bool,false)=false
                  and (e->>'date')::date = (now() at time zone 'Asia/Tokyo')::date),0),
      tk.token::text
    from tk;
  elsif p_store='nha' then
    return query
    with ros as (
      select s.staff_name nm from nha_shifts s
      where s.date::date=d and s.status='確定'
        and coalesce(s.symbol,'') not in ('公','有','休','欠','×','振','代','夏','特','育','産','希')
        and coalesce(s.start_time,'')<>''
    ),
    tk as (
      select r.nm,
        (select st.share_token from nha_staff st
          where regexp_replace(trim(st.name),'さん$','')=regexp_replace(trim(r.nm),'さん$','')
            and coalesce(st.active,true)=true limit 1) token
      from ros r
    )
    select tk.nm,
      coalesce((select count(*)::int from jsonb_array_elements((nha_staff_view(tk.token))->'tasks') e
                where coalesce((e->>'done')::bool,false)=false
                  and (e->>'date')::date = (now() at time zone 'Asia/Tokyo')::date),0),
      tk.token::text
    from tk;
  end if;
end
$function$;

CREATE OR REPLACE FUNCTION public.company_unpunched()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_td text := to_char((now() at time zone 'Asia/Tokyo')::date,'YYYY-MM-DD');
  v_now text := to_char((now() at time zone 'Asia/Tokyo'),'HH24:MI'); v_spk int; v_nha int;
  OFFS text[] := array['休','有','公','欠','×','希','代','夏','特','有休','代休','公休'];
begin
  select count(*) into v_spk from (
    select staff_name, min(nullif(start_time,'')) st from (select * from shifts where status='確定') shifts
    where date::text=v_td and (symbol='●' or coalesce(start_time,'')<>'') and coalesce(symbol,'') <> all(OFFS)
    group by staff_name) sc
  where not exists (select 1 from spk_attendance a where a.date::text=v_td and a.staff_name=sc.staff_name
      and coalesce(a.start_time,'')<>'' and coalesce(a.memo,'') in ('打刻','打刻中','仮申請'))
    and (coalesce(sc.st,'')='' or sc.st<=v_now);
  select count(*) into v_nha from (
    select staff_name, min(nullif(start_time,'')) st from nha_shifts
    where date::text=v_td and (symbol='●' or coalesce(start_time,'')<>'') and coalesce(symbol,'') <> all(OFFS)
    group by staff_name) sc
  where not exists (select 1 from nha_attendance a where a.date::text=v_td and a.staff_name=sc.staff_name
      and coalesce(a.start_time,'')<>'' and coalesce(a.memo,'') in ('打刻','打刻中','仮申請'))
    -- 2026-10-27: 個別URLの出勤打刻（正式）があれば打刻済み
    and not exists (select 1 from nha_punches p where p.work_date::text=v_td and p.staff_name=sc.staff_name
      and p.kind='in' and not p.deleted and not p.is_test)
    and (coalesce(sc.st,'')='' or sc.st<=v_now);
  return jsonb_build_object('spk',v_spk,'nha',v_nha);
end $function$;

CREATE OR REPLACE FUNCTION public.spk_staff_month_pay(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s staff%ROWTYPE; v_today date := (now() AT TIME ZONE 'Asia/Tokyo')::date; v_ym text; r record;
  v_monthly int; v_hourly int; v_daily int; v_fixed text; v_brk int; is_p boolean; is_mb boolean; mb_h boolean; has_d boolean;
  d_done int:=0; d_left int:=0; tot_h numeric:=0; fix_d int:=0; var_h numeric:=0; ot_pay numeric:=0; h numeric; isfix boolean; ot numeric;
  wage numeric; spot int:=0; hist jsonb;
BEGIN
  SELECT * INTO s FROM staff WHERE share_token=p_token AND coalesce(active,true)=true;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','invalid_token'); END IF;
  v_ym := to_char(v_today,'YYYY-MM');
  v_monthly:=coalesce(s.monthly_salary,0); v_hourly:=coalesce(s.hourly_wage,0); v_daily:=coalesce(s.daily_wage,0); v_fixed:=coalesce(s.fixed_days,''); v_brk:=coalesce(s.break_minutes,0);
  IF _spk_is_spot_staff(s.name) AND v_ym >= '2026-11' THEN v_monthly:=150000; v_hourly:=0; v_daily:=0; v_fixed:=''; END IF;
  is_p := s.type='アルバイト'; is_mb := is_p AND v_monthly>0; mb_h := is_mb AND v_hourly>0 AND v_fixed<>''; has_d := v_daily>0 AND v_fixed<>'';
  FOR r IN SELECT date, symbol, start_time, end_time from (select * from shifts where status='確定') shifts WHERE staff_name=s.name AND date LIKE v_ym||'-%' LOOP
    IF coalesce(btrim(r.symbol),'') ~ '(公|希|有|欠|休|×|✕)' THEN CONTINUE; END IF;
    IF coalesce(btrim(r.symbol),'')='' AND coalesce(r.start_time,'')='' THEN CONTINUE; END IF;
    IF r.date::date <= v_today THEN d_done:=d_done+1; ELSE d_left:=d_left+1; END IF;
    h := greatest(0, round(((split_part(coalesce(nullif(r.end_time,''),'18:00'),':',1)::int*60+split_part(coalesce(nullif(r.end_time,''),'18:00'),':',2)::int)
          -(split_part(coalesce(nullif(r.start_time,''),'09:00'),':',1)::int*60+split_part(coalesce(nullif(r.start_time,''),'09:00'),':',2)::int)-v_brk)/60.0,1));
    tot_h:=tot_h+h;
    isfix := (has_d OR mb_h) AND position((ARRAY['日','月','火','水','木','金','土'])[extract(dow from r.date::date)::int+1] in v_fixed)>0;
    IF isfix THEN fix_d:=fix_d+1; ELSE var_h:=var_h+h; END IF;
    ot := greatest(0, round((h-8)*10)/10);
    IF is_p AND v_hourly>0 AND ot>0 THEN ot_pay:=ot_pay+v_hourly*(CASE WHEN isfix THEN 1.25 ELSE 0.25 END)*ot; END IF;
  END LOOP;
  IF is_mb THEN wage := v_monthly + CASE WHEN mb_h THEN v_hourly*var_h ELSE 0 END;
  ELSIF is_p AND has_d THEN wage := v_daily*fix_d + v_hourly*var_h;
  ELSIF is_p THEN wage := v_hourly*tot_h;
  ELSE wage := v_monthly; END IF;
  wage := wage + ot_pay;
  IF _spk_is_spot_staff(s.name) THEN
    BEGIN hist := spk_staff_history(p_token, v_ym); spot := coalesce((hist->>'spot_count')::int,0); EXCEPTION WHEN others THEN spot:=0; END;
  END IF;
  RETURN jsonb_build_object('ok',true,'ym',v_ym,'days_done',d_done,'days_left',d_left,
    'wage',round(wage),'transport',coalesce(s.transport_cost,0)*(d_done+d_left),'spot_count',spot,'spot_pay',spot*600,
    'total',round(wage)+coalesce(s.transport_cost,0)*(d_done+d_left)+spot*600);
END $function$;

CREATE OR REPLACE FUNCTION public.spk_staff_timecard(p_token text, p_date text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_name text;
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_date date;
  v_row spk_attendance%ROWTYPE;
  v_reqs jsonb;
  v_recent jsonb;
  v_real boolean;
BEGIN
  SELECT name INTO v_name FROM staff WHERE share_token::text=p_token AND coalesce(active,true)=true;
  IF v_name IS NULL THEN RETURN jsonb_build_object('ok',false,'error','invalid_token'); END IF;
  IF p_date IS NOT NULL AND p_date ~ '^\d{4}-\d{2}-\d{2}$' THEN v_date := p_date::date; ELSE v_date := v_today; END IF;
  SELECT * INTO v_row FROM spk_attendance WHERE date=v_date AND staff_name=v_name;
  -- ★計画行(出勤簿で管理者が入れたシフト・memo='')は「実打刻」ではない→未打刻として返す（打刻ボタンを出す）
  v_real := (coalesce(v_row.memo,'') IN ('打刻','打刻中','仮申請') OR coalesce(v_row.memo,'') LIKE '協議中%');
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'field',field,'sub',sub,'break_index',break_index,'old_value',old_value,'new_value',new_value,'reason',reason,'status',status) ORDER BY created_at DESC),'[]'::jsonb)
    INTO v_reqs FROM spk_timecard_requests WHERE staff_name=v_name AND date=v_date;
  SELECT coalesce(jsonb_agg(dd ORDER BY dd DESC),'[]'::jsonb) INTO v_recent FROM (
    SELECT DISTINCT date::date AS dd FROM spk_attendance
      WHERE staff_name=v_name AND date::text ~ '^\d{4}-\d{2}-\d{2}$' AND date::date BETWEEN (v_today - 30) AND v_today
    UNION
    SELECT DISTINCT date::date AS dd from (select * from shifts where status='確定') shifts
      WHERE staff_name=v_name AND date::text ~ '^\d{4}-\d{2}-\d{2}$' AND date::date BETWEEN (v_today - 30) AND v_today
        AND (coalesce(symbol,'')='●' OR (coalesce(symbol,'')='' AND coalesce(start_time,'')<>''))
  ) u;
  RETURN jsonb_build_object(
    'ok',true,'staff',v_name,'date',v_date,'today',v_today,
    'start', CASE WHEN v_real THEN coalesce(v_row.start_time,'') ELSE '' END,
    'end',   CASE WHEN v_real THEN coalesce(v_row.end_time,'')   ELSE '' END,
    'breaks',CASE WHEN v_real THEN coalesce(v_row.breaks,'[]'::jsonb) ELSE '[]'::jsonb END,
    'requests',v_reqs,'recent_dates',v_recent
  );
END; $function$;

CREATE OR REPLACE FUNCTION public.spk_staff_shifts(p_token text, p_ym text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_name text; v_today date := (now() at time zone 'Asia/Tokyo')::date;
        v_ym text := coalesce(nullif(p_ym,''), to_char((now() at time zone 'Asia/Tokyo'),'YYYY-MM'));
        v_rows jsonb; v_editable boolean;
BEGIN
  SELECT name INTO v_name FROM staff WHERE share_token::text=p_token AND coalesce(active,true)=true;
  IF v_name IS NULL THEN RETURN jsonb_build_object('ok',false,'error','invalid_token'); END IF;
  v_editable := to_date(v_ym||'-01','YYYY-MM-DD') > date_trunc('month',v_today)::date;
  SELECT coalesce(jsonb_agg(jsonb_build_object('date',t.date,'symbol',t.sy,'start',t.st,'end',t.en,'memo',t.me) ORDER BY t.date),'[]'::jsonb)
    INTO v_rows FROM (
      SELECT date, coalesce(symbol,'') sy, coalesce(start_time,'') st, coalesce(end_time,'') en, coalesce(memo,'') me FROM shifts
        WHERE staff_name=v_name AND date LIKE v_ym||'-%' AND status='確定'
      UNION ALL
      SELECT date, '希', '', '', substr(coalesce(memo,''),3) FROM shifts
        WHERE staff_name=v_name AND date LIKE v_ym||'-%' AND status='計画' AND coalesce(memo,'') LIKE '希:%'
    ) t;
  RETURN jsonb_build_object('ok',true,'staff',v_name,'ym',v_ym,'today',to_char(v_today,'YYYY-MM-DD'),
    'cur_ym',to_char(v_today,'YYYY-MM'),'editable',v_editable,'shifts',v_rows);
END; $function$;

CREATE OR REPLACE FUNCTION public.spk_staff_wish(p_token text, p_date text, p_on boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_name text; v_today date := (now() at time zone 'Asia/Tokyo')::date; v_cur text; v_st text; v_cm text;
BEGIN
  SELECT name INTO v_name FROM staff WHERE share_token::text=p_token AND coalesce(active,true)=true;
  IF v_name IS NULL THEN RETURN jsonb_build_object('ok',false,'error','invalid_token'); END IF;
  IF p_date !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN jsonb_build_object('ok',false,'error','bad_date'); END IF;
  IF date_trunc('month',p_date::date) <= date_trunc('month',v_today) THEN
    RETURN jsonb_build_object('ok',false,'error','not_future','msg','先の月の休み希望のみ入力できます'); END IF;
  SELECT symbol,status,memo INTO v_cur,v_st,v_cm FROM shifts WHERE staff_name=v_name AND date=p_date;
  IF v_st='計画' THEN
    -- 計画行：記号・時刻は触らず、希望だけ memo='希:..' に保持（計画の内容は返さない）
    IF p_on THEN
      IF coalesce(v_cm,'')<>'' AND v_cm NOT LIKE '希:%' THEN RETURN jsonb_build_object('ok',false,'error','locked','msg','登録できませんでした。担当者に連絡してください'); END IF;
      UPDATE shifts SET memo='希:'||'',updated_at=now() WHERE staff_name=v_name AND date=p_date AND status='計画';
      RETURN jsonb_build_object('ok',true,'symbol','希');
    ELSE
      UPDATE shifts SET memo='',updated_at=now() WHERE staff_name=v_name AND date=p_date AND status='計画' AND coalesce(memo,'') LIKE '希:%';
      RETURN jsonb_build_object('ok',true,'symbol','');
    END IF;
  END IF;
  IF p_on THEN
    IF coalesce(v_cur,'') NOT IN ('','希') THEN
      RETURN jsonb_build_object('ok',false,'error','locked','msg','すでに予定（'||v_cur||'）が入っています。担当者に連絡してください','symbol',v_cur); END IF;
    INSERT INTO shifts(date,staff_name,symbol) VALUES(p_date,v_name,'希')
      ON CONFLICT (date,staff_name) DO UPDATE SET symbol='希',updated_at=now()
      WHERE coalesce(shifts.symbol,'') IN ('','希');
    RETURN jsonb_build_object('ok',true,'symbol','希');
  ELSE
    IF coalesce(v_cur,'')='希' THEN
      UPDATE shifts SET symbol='',updated_at=now() WHERE staff_name=v_name AND date=p_date AND coalesce(symbol,'')='希';
      RETURN jsonb_build_object('ok',true,'symbol','');
    ELSIF coalesce(v_cur,'')='' THEN
      RETURN jsonb_build_object('ok',true,'symbol','');
    ELSE
      RETURN jsonb_build_object('ok',false,'error','locked','msg','この日は管理者の予定（'||v_cur||'）です','symbol',v_cur);
    END IF;
  END IF;
END; $function$;

CREATE OR REPLACE FUNCTION public.spk_staff_wish(p_token text, p_date text, p_on boolean, p_pattern text DEFAULT 'full'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_name text; v_today date := (now() at time zone 'Asia/Tokyo')::date; v_cur text; v_st text; v_cm text; v_memo text;
BEGIN
  SELECT name INTO v_name FROM staff WHERE share_token::text=p_token AND coalesce(active,true)=true;
  IF v_name IS NULL THEN RETURN jsonb_build_object('ok',false,'error','invalid_token'); END IF;
  IF p_date !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN jsonb_build_object('ok',false,'error','bad_date'); END IF;
  IF date_trunc('month',p_date::date) <= date_trunc('month',v_today) THEN
    RETURN jsonb_build_object('ok',false,'error','not_future','msg','先の月の休み希望のみ入力できます'); END IF;
  v_memo := CASE lower(coalesce(p_pattern,'full')) WHEN 'am' THEN 'AM' WHEN 'pm' THEN 'PM' ELSE '' END;
  SELECT symbol,status,memo INTO v_cur,v_st,v_cm FROM shifts WHERE staff_name=v_name AND date=p_date;
  IF v_st='計画' THEN
    -- 計画行：記号・時刻は触らず、希望だけ memo='希:..' に保持（計画の内容は返さない）
    IF p_on THEN
      IF coalesce(v_cm,'')<>'' AND v_cm NOT LIKE '希:%' THEN RETURN jsonb_build_object('ok',false,'error','locked','msg','登録できませんでした。担当者に連絡してください'); END IF;
      UPDATE shifts SET memo='希:'||v_memo,updated_at=now() WHERE staff_name=v_name AND date=p_date AND status='計画';
      RETURN jsonb_build_object('ok',true,'symbol','希','memo',v_memo);
    ELSE
      UPDATE shifts SET memo='',updated_at=now() WHERE staff_name=v_name AND date=p_date AND status='計画' AND coalesce(memo,'') LIKE '希:%';
      RETURN jsonb_build_object('ok',true,'symbol','');
    END IF;
  END IF;
  IF p_on THEN
    IF coalesce(v_cur,'') NOT IN ('','希') THEN
      RETURN jsonb_build_object('ok',false,'error','locked','msg','すでに予定（'||v_cur||'）が入っています。担当者に連絡してください','symbol',v_cur); END IF;
    INSERT INTO shifts(date,staff_name,symbol,memo) VALUES(p_date,v_name,'希',v_memo)
      ON CONFLICT (date,staff_name) DO UPDATE SET symbol='希',memo=v_memo,updated_at=now()
      WHERE coalesce(shifts.symbol,'') IN ('','希');
    RETURN jsonb_build_object('ok',true,'symbol','希','memo',v_memo);
  ELSE
    IF coalesce(v_cur,'')='希' THEN
      UPDATE shifts SET symbol='',memo='',updated_at=now() WHERE staff_name=v_name AND date=p_date AND coalesce(symbol,'')='希';
      RETURN jsonb_build_object('ok',true,'symbol','');
    ELSIF coalesce(v_cur,'')='' THEN
      RETURN jsonb_build_object('ok',true,'symbol','');
    ELSE
      RETURN jsonb_build_object('ok',false,'error','locked','msg','この日は管理者の予定（'||v_cur||'）です','symbol',v_cur);
    END IF;
  END IF;
END; $function$;
