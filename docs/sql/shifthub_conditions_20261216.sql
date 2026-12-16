-- shift-hub 条件・比較案（main）。omni-review 2026-12-16 条件付き可の5条件を反映。実行は SQL Editor。
create table if not exists shifthub_conditions(
  id bigint generated always as identity primary key,
  kind text not null check (kind in('base','compare')),
  store text not null check (store in('all','nha','spk','bt')),
  key text not null,
  value jsonb,
  state text not null check (state in('set','provisional','unset')),
  valid_from date, valid_to date, note text, source text,
  updated_by uuid default auth.uid(), updated_at timestamptz default now(),
  deleted boolean not null default false,
  check ((state='unset') = (value is null))
);
create unique index if not exists shifthub_conditions_live on shifthub_conditions(kind,store,key) where not deleted and valid_to is null;
create table if not exists shifthub_scenarios(
  id bigint generated always as identity primary key,
  name text not null, conditions jsonb not null default '{}'::jsonb, -- 上書きは {state,value} 形で持つ（裸の null 禁止）
  result jsonb, created_by uuid default auth.uid(), created_at timestamptz default now(), deleted boolean not null default false);
alter table shifthub_conditions enable row level security; alter table shifthub_scenarios enable row level security;
drop policy if exists shifthub_conditions_rw on shifthub_conditions; drop policy if exists shifthub_scenarios_rw on shifthub_scenarios;
create policy shifthub_conditions_rw on shifthub_conditions for all to authenticated using(true) with check(true);
create policy shifthub_scenarios_rw on shifthub_scenarios for all to authenticated using(true) with check(true);
drop policy if exists kyoritsu_deny on shifthub_conditions; drop policy if exists kyoritsu_deny on shifthub_scenarios;
create policy kyoritsu_deny on shifthub_conditions as restrictive for all to authenticated using(not private.kyoritsu_is_me()) with check(not private.kyoritsu_is_me());
create policy kyoritsu_deny on shifthub_scenarios as restrictive for all to authenticated using(not private.kyoritsu_is_me()) with check(not private.kyoritsu_is_me());
revoke all on shifthub_conditions,shifthub_scenarios from public,anon,authenticated;
grant select,insert,update on shifthub_conditions,shifthub_scenarios to authenticated;
grant usage,select on all sequences in schema public to authenticated;
-- audit_log（既存30表と同型）
create trigger trg_audit_all after insert or update on shifthub_conditions for each row execute function _audit_row();
create trigger trg_audit_all after insert or update on shifthub_scenarios for each row execute function _audit_row();
