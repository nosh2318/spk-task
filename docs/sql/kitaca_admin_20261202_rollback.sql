-- 戻し：関数2本を消す。列（kind/memo/delta/actor）は既存の最新残高の読み取りに影響しないため残す（記録の物理削除を避ける）。
drop function if exists public.spk_kitaca_admin_record(text,text,integer,text,text);
drop function if exists public.spk_kitaca_admin_state();
-- 列も戻す場合（チャージ/補正の行が無いことを select count(*) from spk_kitaca_log where kind<>'use' で確認後、オーナー指示で）：
-- alter table public.spk_kitaca_log drop column if exists actor, drop column if exists delta, drop column if exists memo, drop column if exists kind;
