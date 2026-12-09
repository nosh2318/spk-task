-- Kitaca 3枚化（札幌 main DB・2026-12-09 nosh依頼）。カード記号 A/B/C は内部のまま、画面表示は 1/2/3。
-- 既存の行は無変更。B と C に初期残高 1,500円を1行ずつ追加。
alter table public.spk_kitaca_log drop constraint spk_kitaca_log_card_check;
alter table public.spk_kitaca_log add constraint spk_kitaca_log_card_check check (card in ('A','B','C'));
do $$
declare f text; d text;
begin
  foreach f in array array['spk_kitaca_state(text)','spk_kitaca_record(text,text,integer,text,text)','spk_kitaca_admin_state()','spk_kitaca_admin_record(text,text,integer,text,text)'] loop
    d := pg_get_functiondef(('public.'||f)::regprocedure);
    d := replace(d, 'not in (''A'',''B'')', 'not in (''A'',''B'',''C'')');
    d := replace(d, '(values (''A''),(''B''))', '(values (''A''),(''B''),(''C''))');
    execute d;
  end loop;
end $$;
insert into public.spk_kitaca_log(card,balance,plan,task_id,entered_by,kind,memo,delta,actor)
select c,1500,'初期','','初期設定（nosh指示）','adjust','3枚化 初期残高',1500,'claude'
from (values ('B'),('C')) v(c)
where not exists(select 1 from public.spk_kitaca_log k where k.card=v.c and not k.deleted);
-- 戻し：delete from spk_kitaca_log where card='C'; 関数の 'C' を除いて再作成; 制約を ('A','B') に戻す
