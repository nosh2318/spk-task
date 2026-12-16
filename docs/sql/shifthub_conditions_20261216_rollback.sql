-- 人が入れた条件が載っている場合は先に export（物理削除になるため）：
-- select count(*) from shifthub_conditions where coalesce(source,'')<>'test';  -- 0 でなければ export してから
drop table if exists shifthub_scenarios; drop table if exists shifthub_conditions;
