select cron.unschedule('kitaca-unentered-alert');
delete from private.cron_jobs where job='kitaca-unentered-alert';
