-- 戻し（第1段）：関数2本だけ消す。画面は帯を隠すだけで済む。
drop function if exists public.spk_kitaca_record(text,text,integer,text,text);
drop function if exists public.spk_kitaca_state(text);
-- 第2段（表の削除）は人が入力した記録の物理削除になるため、0行確認か退避(select * from spk_kitaca_log)のあと、オーナー指示で別に行う：
-- drop table if exists public.spk_kitaca_log;
