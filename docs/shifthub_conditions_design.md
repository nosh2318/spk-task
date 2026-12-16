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

---
# 追記（2026-12-16）採用＝出勤簿への書き戻し 設計
## 実施済み
- shifthub_conditions / shifthub_scenarios を main に作成（審査の5条件を反映：kyoritsu_deny・権限 authenticated の select/insert/update のみ・部分一意・state/value の check・audit トリガ）。検証：RLS有効・anon 権限なし・監査トリガあり。
## 採用の仕様（画面の「この月を採用」）
- 先に「変更の確認」を表示（店・日付・人・変更前→変更後）。1行ずつチェックして反映。一括の自動反映はしない。
- 書込は1行=1リクエスト（全体upsert禁止）。status は「計画」（未確定）。memo に「shift-hub提案」。
  - A 高松バイトの暫定提案：bt_shifts に ●・時刻を insert。既に同じ(date,staff_name)の行があれば書かない（insert のみ・競合は一覧に残す）。
  - B GL社員の高松出勤：bt_shifts に ● を insert（既存行があれば書かない）。
  - C 元の店（nha_shifts/shifts）：その人のセルが空なら「出」（出張）を insert。既に ●/他の記号が入っている行は初期は反映対象にしない（人が入れた値は人が変える）。画面で行ごとに「この変更も反映」を選んだ場合のみ、変更前の値を条件に付けた更新（symbol,status が確認時のままの時だけ書く）を1行ずつ行い、memo に変更前の値を残す。
- 書込は利用者のログイン（authenticated）で行い、各表の audit トリガで audit_log に残る。
- 他店のGAS・取込・cron は shifts を読むが、記号 ●/出 の通常値なので影響なし（要確認：nha_kyuka_guard トリガ）。
## 戻し方
- 反映した行は memo「shift-hub提案」で特定でき、status=計画の行を人が消す（または元の値へ）。更新した行は memo の変更前の値で戻す。

## 方針変更（オーナー指示 2026-12-16）：仮案は出勤簿に入れない・確定反映は別操作
- シミュレーション・条件変更・比較案の保存・案の「採用」は shift-hub 内（shifthub_scenarios）だけ。各店の出勤簿・本人画面・勤怠・給与の表示は変えない。→ 前回レビューの「計画ステータスの見え方」「勤怠自動下書き」「bt_staff_shifts」条件は、仮案を出勤簿に置かないため不要。
- 「確定して出勤簿へ反映」を別ボタンで設ける。流れ：①変更一覧（店・日付・人・変更前→変更後）を出す ②反映直前に3店のマスターを読み直し、シミュレーション時（案の保存時）と変わっている行は自動で除外して「競合」と表示（上書きしない） ③確認チェックを入れた行だけ反映。
- 反映は人の確定入力と同じ扱い：status='確定'。1行=1リクエスト。追加（insert）は空きセルのみ（symbol='' の既存行は競合扱い）。既存セルの変更（元の店の ●→出）は「変更前の記号・メモ・状態」を条件に付けた更新のみ。DB名(raw)で書く。全リクエストに x-hdm-actor: shift-hub:<ログイン名> を付ける。未ログインなら書かない。
- 複数店の変更は「グループ」（GL1ブロック＝高松の追加行＋元の店の ●→出）として一括で確認。グループ内に1つでも競合があればそのグループは全体を反映しない（二重配置・片側だけの反映を防ぐ）。書込順：高松 → 元の店。途中で失敗したらそのグループの書込済み行を、自分が書いた行だけ（memo マーカー＋条件付き）で巻き戻し、結果を表示。
- 戻し：反映した行の一覧を scenarios.result.reflected に記録（店・日・人・前の値）。「この反映を戻す」は actor が shift-hub 以外の更新が入っていない行だけ1行ずつ。
- 実装は GL_REFLECT_ENABLED=false で入れ、レビュー通過まで書込ボタンを出さない。
