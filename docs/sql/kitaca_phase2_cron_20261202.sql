-- Kitaca 未入力Slack通知の定時起動（10分ごと）。EF kitaca-unentered-alert をデプロイしたあとに実行。
-- 既存の cron 管理（private.cron_jobs ＋ cron.job は private.cron_call 経由）に合わせる。鍵は既存ジョブから SQL 内でコピー（画面・ログに出さない）。
insert into private.cron_jobs(job, orig_command, retry_ok, frequent)
select 'kitaca-unentered-alert',
       replace(orig_command, 'functions/v1/damage-overdue-alert', 'functions/v1/kitaca-unentered-alert'),
       false, true
from private.cron_jobs where job='damage-overdue-alert-spk'
on conflict (job) do nothing;
select cron.schedule('kitaca-unentered-alert','7-59/10 * * * *',$$select private.cron_call('kitaca-unentered-alert')$$);
