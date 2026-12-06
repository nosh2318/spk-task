-- newsletter_20261206.sql を戻す（配信の記録・停止リスト・セグメントも消える）
drop function if exists public.nl_segment_delete(bigint), public.nl_segment_save(jsonb), public.nl_suppressions_list(),
  public.nl_unsuppress(text), public.nl_suppress(text,text,text), public.nl_recipients_set(text,text[]),
  public.nl_campaign_save(jsonb), public.nl_dashboard(), public.nl_class_counts(), public.nl_contacts();
drop view if exists mk.nl_contacts_v;
drop table if exists public.nl_recipients, public.nl_campaigns, public.nl_segments, public.nl_consents, public.nl_suppressions;
