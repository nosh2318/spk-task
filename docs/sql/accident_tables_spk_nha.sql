-- 札幌・那覇 事故データ（main ckrxttbnawkclshczsia）。高松 BT と同じ作り（buddica-touring/app sql/bt_accident_reports.sql・bt_accident_cases.sql）
-- 設計メモ: docs/設計_事故データ_札幌那覇_2026-11-29.md ／ 札幌＝接頭なし、那覇＝nha_
-- reports/replies＝EF accident-sync（service_role）だけが書く。cases＝APP のスタッフが1項目ずつ書く（EF は書かない）。anon は不可。
begin;

-- ===== 札幌 =====


create table if not exists public.accident_reports (
  id              text primary key,              -- channel_id || ':' || slack_ts（audit_log の row_id）
  channel_id      text not null,
  slack_ts        text not null,
  source          text not null,                 -- app_sync（タブを開いた時）／backfill（過去分を1回）
  posted_at       timestamptz not null,
  poster_id       text,
  title           text,
  booking_raw     text,                          -- スタッフが書いた予約番号（原文）
  plate4          text,                          -- スタッフが書いたナンバー下4桁
  occurred_on     date,                          -- 読めなければ null（推測日は入れない）
  occurred_raw    text,
  damage_part     text,
  stop_sale       text,                          -- する／しない／null（記録だけ。売り止め・ブロックは人が行う）
  next_action     text,
  reservation_id  text,                          -- 解決後の予約 id（reservations／nha_reservations）（照合できなければ null）
  vehicle_code    text,                          -- ナンバー→車両 code（vehicles／nha_vehicles）（取込時に確定）
  match_status    text,                          -- 取込時の判定：一致／推定／食い違い／不明
  match_note      text,
  files           jsonb not null default '[]'::jsonb,  -- [{id,name,mimetype}]（写真は Slack に置いたまま）
  permalink       text,
  edited_ts       text,
  latest_reply    text,
  raw_text        text,
  deleted         boolean not null default false,      -- 墓標（Slack から消えた投稿）
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (channel_id, slack_ts)
);
create index if not exists accident_reports_posted_idx on public.accident_reports (posted_at desc);
create index if not exists accident_reports_resv_idx on public.accident_reports (reservation_id);

-- 続報（スレッド返信）：1返信＝1行・原文のみ
create table if not exists public.accident_replies (
  id              text primary key,              -- channel_id || ':' || slack_ts
  channel_id      text not null,
  slack_ts        text not null,
  parent_ts       text not null,                 -- accident_reports.slack_ts
  posted_at       timestamptz not null,
  poster_id       text,
  text_raw        text,
  files           jsonb not null default '[]'::jsonb,
  edited_ts       text,
  deleted         boolean not null default false,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (channel_id, slack_ts)
);
create index if not exists accident_replies_parent_idx on public.accident_replies (channel_id, parent_ts);

-- 権限（public の既定権限が anon/authenticated に全権を付けるため明示的に外す）
alter table public.accident_reports enable row level security;
alter table public.accident_replies enable row level security;
revoke all on public.accident_reports from anon, authenticated;
revoke all on public.accident_replies from anon, authenticated;
grant select on public.accident_reports to authenticated;
grant select on public.accident_replies to authenticated;
drop policy if exists staff_read on public.accident_reports;
drop policy if exists staff_read on public.accident_replies;
create policy staff_read on public.accident_reports for select to authenticated using (true);
create policy staff_read on public.accident_replies for select to authenticated using (true);

-- 変更履歴（fleet・nha_fleet と同じ監査トリガー）
drop trigger if exists trg_audit_all on public.accident_reports;
drop trigger if exists trg_audit_all on public.accident_replies;
create trigger trg_audit_all after insert or delete or update on public.accident_reports for each row execute function _audit_row();
create trigger trg_audit_all after insert or delete or update on public.accident_replies for each row execute function _audit_row();




create table if not exists public.accident_cases (
  id                text primary key references public.accident_reports(id),  -- 事故記録と1対1（channel:ts）
  assignee          text,                                                       -- 担当者（staff の名前）
  repair_status     text not null default '未着手'
                    check (repair_status in ('未着手','見積中','修理中','修理完了','修理しない')),
  insurance_status  text not null default '未確認'
                    check (insurance_status in ('未確認','不要','対応中','完了')),
  repair_cost       integer check (repair_cost is null or (repair_cost >= 0 and repair_cost < 100000000)),  -- 修理費（円・必須・APP で担当者が入力）＝支出
  claim_amount      integer check (claim_amount is null or (claim_amount >= 0 and claim_amount < 100000000)), -- 補償請求（円・お客様への請求額）＝収入
  updated_by        text,                                                       -- 最後に変えた人（ログインのメール。トリガーで入れる）
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- 更新者・更新時刻はトリガーで入れる（APP から送られた値は使わない）
create or replace function public._accident_cases_stamp() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(nullif(current_setting('request.jwt.claims', true), '')::json->>'email', 'system');
  if tg_op = 'UPDATE' then new.id := old.id; new.created_at := old.created_at; end if;
  return new;
end $$;
drop trigger if exists trg_stamp on public.accident_cases;
create trigger trg_stamp before insert or update on public.accident_cases for each row execute function public._accident_cases_stamp();

-- 権限：anon は不可。authenticated は 読む＋5項目だけ（再実行しても claim_amount の権限が消えないよう、ここに含める） insert/update（削除なし）
alter table public.accident_cases enable row level security;
revoke all on public.accident_cases from anon, authenticated;
grant select on public.accident_cases to authenticated;
grant insert (id, assignee, repair_status, insurance_status, repair_cost, claim_amount) on public.accident_cases to authenticated;
grant update (assignee, repair_status, insurance_status, repair_cost, claim_amount) on public.accident_cases to authenticated;
drop policy if exists staff_read on public.accident_cases;
drop policy if exists staff_insert on public.accident_cases;
drop policy if exists staff_update on public.accident_cases;
create policy staff_read   on public.accident_cases for select to authenticated using (true);
create policy staff_insert on public.accident_cases for insert to authenticated with check (true);
create policy staff_update on public.accident_cases for update to authenticated using (true) with check (true);

-- 変更履歴（誰がいつ どの状態にしたか）
drop trigger if exists trg_audit_all on public.accident_cases;
create trigger trg_audit_all after insert or delete or update on public.accident_cases for each row execute function _audit_row();



-- ===== 那覇 =====


create table if not exists public.nha_accident_reports (
  id              text primary key,              -- channel_id || ':' || slack_ts（audit_log の row_id）
  channel_id      text not null,
  slack_ts        text not null,
  source          text not null,                 -- app_sync（タブを開いた時）／backfill（過去分を1回）
  posted_at       timestamptz not null,
  poster_id       text,
  title           text,
  booking_raw     text,                          -- スタッフが書いた予約番号（原文）
  plate4          text,                          -- スタッフが書いたナンバー下4桁
  occurred_on     date,                          -- 読めなければ null（推測日は入れない）
  occurred_raw    text,
  damage_part     text,
  stop_sale       text,                          -- する／しない／null（記録だけ。売り止め・ブロックは人が行う）
  next_action     text,
  reservation_id  text,                          -- 解決後の予約 id（reservations／nha_reservations）（照合できなければ null）
  vehicle_code    text,                          -- ナンバー→車両 code（vehicles／nha_vehicles）（取込時に確定）
  match_status    text,                          -- 取込時の判定：一致／推定／食い違い／不明
  match_note      text,
  files           jsonb not null default '[]'::jsonb,  -- [{id,name,mimetype}]（写真は Slack に置いたまま）
  permalink       text,
  edited_ts       text,
  latest_reply    text,
  raw_text        text,
  deleted         boolean not null default false,      -- 墓標（Slack から消えた投稿）
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (channel_id, slack_ts)
);
create index if not exists nha_accident_reports_posted_idx on public.nha_accident_reports (posted_at desc);
create index if not exists nha_accident_reports_resv_idx on public.nha_accident_reports (reservation_id);

-- 続報（スレッド返信）：1返信＝1行・原文のみ
create table if not exists public.nha_accident_replies (
  id              text primary key,              -- channel_id || ':' || slack_ts
  channel_id      text not null,
  slack_ts        text not null,
  parent_ts       text not null,                 -- nha_accident_reports.slack_ts
  posted_at       timestamptz not null,
  poster_id       text,
  text_raw        text,
  files           jsonb not null default '[]'::jsonb,
  edited_ts       text,
  deleted         boolean not null default false,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (channel_id, slack_ts)
);
create index if not exists nha_accident_replies_parent_idx on public.nha_accident_replies (channel_id, parent_ts);

-- 権限（public の既定権限が anon/authenticated に全権を付けるため明示的に外す）
alter table public.nha_accident_reports enable row level security;
alter table public.nha_accident_replies enable row level security;
revoke all on public.nha_accident_reports from anon, authenticated;
revoke all on public.nha_accident_replies from anon, authenticated;
grant select on public.nha_accident_reports to authenticated;
grant select on public.nha_accident_replies to authenticated;
drop policy if exists staff_read on public.nha_accident_reports;
drop policy if exists staff_read on public.nha_accident_replies;
create policy staff_read on public.nha_accident_reports for select to authenticated using (true);
create policy staff_read on public.nha_accident_replies for select to authenticated using (true);

-- 変更履歴（fleet・nha_fleet と同じ監査トリガー）
drop trigger if exists trg_audit_all on public.nha_accident_reports;
drop trigger if exists trg_audit_all on public.nha_accident_replies;
create trigger trg_audit_all after insert or delete or update on public.nha_accident_reports for each row execute function _audit_row();
create trigger trg_audit_all after insert or delete or update on public.nha_accident_replies for each row execute function _audit_row();




create table if not exists public.nha_accident_cases (
  id                text primary key references public.nha_accident_reports(id),  -- 事故記録と1対1（channel:ts）
  assignee          text,                                                       -- 担当者（staff の名前）
  repair_status     text not null default '未着手'
                    check (repair_status in ('未着手','見積中','修理中','修理完了','修理しない')),
  insurance_status  text not null default '未確認'
                    check (insurance_status in ('未確認','不要','対応中','完了')),
  repair_cost       integer check (repair_cost is null or (repair_cost >= 0 and repair_cost < 100000000)),  -- 修理費（円・必須・APP で担当者が入力）＝支出
  claim_amount      integer check (claim_amount is null or (claim_amount >= 0 and claim_amount < 100000000)), -- 補償請求（円・お客様への請求額）＝収入
  updated_by        text,                                                       -- 最後に変えた人（ログインのメール。トリガーで入れる）
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- 更新者・更新時刻はトリガーで入れる（APP から送られた値は使わない）
create or replace function public._nha_accident_cases_stamp() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(nullif(current_setting('request.jwt.claims', true), '')::json->>'email', 'system');
  if tg_op = 'UPDATE' then new.id := old.id; new.created_at := old.created_at; end if;
  return new;
end $$;
drop trigger if exists trg_stamp on public.nha_accident_cases;
create trigger trg_stamp before insert or update on public.nha_accident_cases for each row execute function public._nha_accident_cases_stamp();

-- 権限：anon は不可。authenticated は 読む＋5項目だけ（再実行しても claim_amount の権限が消えないよう、ここに含める） insert/update（削除なし）
alter table public.nha_accident_cases enable row level security;
revoke all on public.nha_accident_cases from anon, authenticated;
grant select on public.nha_accident_cases to authenticated;
grant insert (id, assignee, repair_status, insurance_status, repair_cost, claim_amount) on public.nha_accident_cases to authenticated;
grant update (assignee, repair_status, insurance_status, repair_cost, claim_amount) on public.nha_accident_cases to authenticated;
drop policy if exists staff_read on public.nha_accident_cases;
drop policy if exists staff_insert on public.nha_accident_cases;
drop policy if exists staff_update on public.nha_accident_cases;
create policy staff_read   on public.nha_accident_cases for select to authenticated using (true);
create policy staff_insert on public.nha_accident_cases for insert to authenticated with check (true);
create policy staff_update on public.nha_accident_cases for update to authenticated using (true) with check (true);

-- 変更履歴（誰がいつ どの状態にしたか）
drop trigger if exists trg_audit_all on public.nha_accident_cases;
create trigger trg_audit_all after insert or delete or update on public.nha_accident_cases for each row execute function _audit_row();


-- 共立自動車ログイン（authenticated だが業務表は見せない）を他の業務表（171表）と同じく締め出す
drop policy if exists kyoritsu_deny on public.accident_reports;
create policy kyoritsu_deny on public.accident_reports as restrictive for all to authenticated using (not (select private.kyoritsu_is_me())) with check (not (select private.kyoritsu_is_me()));
drop policy if exists kyoritsu_deny on public.accident_replies;
create policy kyoritsu_deny on public.accident_replies as restrictive for all to authenticated using (not (select private.kyoritsu_is_me())) with check (not (select private.kyoritsu_is_me()));
drop policy if exists kyoritsu_deny on public.accident_cases;
create policy kyoritsu_deny on public.accident_cases as restrictive for all to authenticated using (not (select private.kyoritsu_is_me())) with check (not (select private.kyoritsu_is_me()));
drop policy if exists kyoritsu_deny on public.nha_accident_reports;
create policy kyoritsu_deny on public.nha_accident_reports as restrictive for all to authenticated using (not (select private.kyoritsu_is_me())) with check (not (select private.kyoritsu_is_me()));
drop policy if exists kyoritsu_deny on public.nha_accident_replies;
create policy kyoritsu_deny on public.nha_accident_replies as restrictive for all to authenticated using (not (select private.kyoritsu_is_me())) with check (not (select private.kyoritsu_is_me()));
drop policy if exists kyoritsu_deny on public.nha_accident_cases;
create policy kyoritsu_deny on public.nha_accident_cases as restrictive for all to authenticated using (not (select private.kyoritsu_is_me())) with check (not (select private.kyoritsu_is_me()));

-- 店の取り違え防止（チャンネルを物理的に固定）
alter table public.accident_reports drop constraint if exists accident_reports_channel_chk;
alter table public.accident_reports add constraint accident_reports_channel_chk check (channel_id = 'C0B7TQJ0VJ9');
alter table public.accident_replies drop constraint if exists accident_replies_channel_chk;
alter table public.accident_replies add constraint accident_replies_channel_chk check (channel_id = 'C0B7TQJ0VJ9');
alter table public.nha_accident_reports drop constraint if exists nha_accident_reports_channel_chk;
alter table public.nha_accident_reports add constraint nha_accident_reports_channel_chk check (channel_id = 'C079UU0MZ44');
alter table public.nha_accident_replies drop constraint if exists nha_accident_replies_channel_chk;
alter table public.nha_accident_replies add constraint nha_accident_replies_channel_chk check (channel_id = 'C079UU0MZ44');

commit;

-- 戻し方：APP を前のコミットへ戻し、EF accident-sync を削除。表は記録なので残す。消す時だけ（オーナー指示）：cases → replies → reports の順に drop（FK のため）。続けて drop function public._accident_cases_stamp(), public._nha_accident_cases_stamp();