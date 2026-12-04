CREATE OR REPLACE FUNCTION public.shift_audit_list(p_from text, p_to text, p_staff text DEFAULT NULL)
 RETURNS TABLE(id bigint, jst text, op text, actor text, row_id text, date text, staff_name text, diff jsonb)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $f$
 WITH k AS (SELECT DISTINCT ON (a.row_id) a.row_id, a.diff->>'date' d, a.diff->>'staff_name' sn
              FROM audit_log a WHERE a.tbl='shifts' AND a.op IN ('INSERT','GENESIS','DELETE') ORDER BY a.row_id, a.id DESC),
 b AS (SELECT a.id, to_char(a.changed_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD HH24:MI:SS') jst, a.op, a.actor, a.row_id,
              coalesce(s.date,k.d) d, coalesce(s.staff_name,k.sn) sn, a.diff
         FROM audit_log a LEFT JOIN shifts s ON s.id::text=a.row_id LEFT JOIN k ON k.row_id=a.row_id
        WHERE a.tbl='shifts' AND a.op<>'GENESIS')
 SELECT b.id,b.jst,b.op,b.actor,b.row_id,b.d,b.sn,b.diff FROM b
  WHERE auth.role()='authenticated' AND b.d BETWEEN p_from AND p_to AND (p_staff IS NULL OR p_staff='' OR b.sn=p_staff)
  ORDER BY b.id DESC LIMIT 2000
$f$;
REVOKE ALL ON FUNCTION public.shift_audit_list(text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shift_audit_list(text,text,text) TO authenticated;
