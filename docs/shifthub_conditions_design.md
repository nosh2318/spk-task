# shift-hub 第2段階：条件・シナリオの保存先 設計メモ（2026-12-16）
## 目的
高松GL配置の比較（3/2/1週・なし・任意）で使う「条件」と「比較案」を、チームで共有して保存する。出勤簿（shifts/nha_shifts/bt_shifts）は一切書かない（採用の書戻しは別段階・別審査）。
## 追加するもの（main プロジェクト ckrxttbnawkclshczsia のみ・DDL 2表）
shifthub_conditions（条件1件=1行）
- id bigint identity pk / kind text check in('base','compare') / store text(適用店: all|nha|spk|bt) / key text(例 bt.gl_weeks, bt.need_gl_day, bt.need_nongl_day, bt.open_start…) / value jsonb / state text check in('set','provisional','unset') / valid_from date / valid_to date / note text / source text(例 'owner-chat') / updated_by text / updated_at timestamptz / deleted boolean default false
- 未設定は state='unset'（値なし）。アプリは「制限なし」と解釈しない（要確認一覧に出す）。
shifthub_scenarios（比較案）
- id / name / conditions jsonb（その案の上書き条件）/ result jsonb（計算結果の保存は任意）/ created_by / created_at / deleted
## 方針
- 書込は1アクション=1行。物理削除せず deleted=true（墓標）。既存行の一括再保存なし。
- RLS：shifthub_patterns の全開放（anon 可）は踏襲しない。authenticated のみ select/insert/update、delete 権限なし。
- 既存表・既存画面は変更しない。cron/GAS/Edge Function は追加しない。
## 影響元（§1.0）
- 読む側：shift-hub.html のみ（新規）。書く側：同画面のみ。他店APP・GAS・cron・Edge Function は参照しない。
- 既存 shifthub_patterns は無変更。
## 戻し方
drop table shifthub_conditions, shifthub_scenarios（新規2表で他から参照なし。データは試験値のみ）。
## 実装順
1) 画面はまず手元の下書き（ブラウザ保存）で比較機能を動かす（DB変更なし）。2) 本メモ承認後に2表を作成し共有保存に切替。
