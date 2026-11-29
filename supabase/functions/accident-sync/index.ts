// accident-sync — 札幌・那覇の Slack 事故投稿を記録する（高松 bt-accident-sync と同じ作り・main Supabase）
//  設計メモ: spk-task/docs/設計_事故データ_札幌那覇_2026-11-29.md（omni-review 後に実行）
//  ・store=spk … Slack #sapporo_車両管理 (C0B7TQJ0VJ9) → accident_reports / accident_replies（予約 reservations・車両 vehicles・配車 fleet）
//  ・store=nha … Slack #okinawa_事故_イレギュラー報告 (C079UU0MZ44) → nha_accident_reports / nha_accident_replies（nha_reservations・nha_vehicles・nha_fleet）
//  ・正本は Slack の投稿（人が書いたもの）。表はそこから読み取った記録で、APP からは書かない。案件（担当・修理費など）は *_accident_cases（人が書く・この関数は書かない）。
//  ・車種・お客様名・補償は表に写さない（APP 表示時に引く）。照合相手は配車表。
//  ・呼び出し：APP「事故」タブを開いた時（スタッフの JWT）と、Slack Events の受け口 accident-events から（合言葉）。cron なし。
//  ・ボットが投稿するのは「新しい事故の記録に勝った1回だけ」その投稿のスレッドへの「🚨 事故を記録しました」だけ（失敗しても再送しない・取り込みは成功扱い）。
//  ・SINCE より前の投稿は、確認済みの ts（BACKFILL）だけ。初回の取り込みは backfill（x-admin-secret）で1回。
//    BACKFILL から外しても記録は残る（取り消しはオーナー指示で手動 SQL の deleted=true）。
//  ・deploy: supabase functions deploy accident-sync --no-verify-jwt（認証は関数の中で行う）
//  ・Slack トークンは Slack 号機と共有。ふだんの同期は oldest で「記録の最古〜今」だけ読む（全履歴は backfill/list の時だけ）。
//  ・action=image … 写真1枚を Slack から取り出して返す（記録済みのファイルに限る）。複製は保存しない。
//  ・action=probe / list … service 専用の確認（ボットの名前・チャンネル参加・過去の候補の一覧）。書かない。
//  ・ログにお客様名・本文を出さない。
const SB_URL = Deno.env.get("SUPABASE_URL")!;
// 新API鍵を優先し、無ければ旧鍵（staff-action の __newKey と同じ・2026-10-23 移行）
function __newKey(env: string, name: string): string { try { return (JSON.parse(Deno.env.get(env) || "{}") as Record<string, string>)[name] || ""; } catch { return ""; } }
const SB_KEY = (__newKey("SUPABASE_SECRET_KEYS", "edge") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SLACK_TOKEN = Deno.env.get("SLACK_BOT_TOKEN") || ""; // HANDYMAN ワークスペースのボット（既存の secret）
const ADMIN_SECRET = Deno.env.get("ACCIDENT_ADMIN_SECRET") || "";
const KEYWORD = "事故";
const SINCE = 1795909500; // 2026-11-29 08:45 JST（固定の書き方を投稿した直前。これより前は BACKFILL だけ）
const CANCELLED = "(キャンセル,cancelled,cancel)";

type Store = { channel: string; rep: string; rpl: string; resv: string; veh: string; fleet: string; from: string; to: string; booking: string | null; backfill: Set<string> };
const STORES: Record<string, Store> = {
  spk: { channel: "C0B7TQJ0VJ9", rep: "accident_reports", rpl: "accident_replies", resv: "reservations", veh: "vehicles", fleet: "fleet",
         from: "lend_date", to: "return_date", booking: null, backfill: new Set<string>([
           "1785738858.427499",
           "1787227650.348059",
           "1791804522.786149",
           "1792723010.969649"]) }, // 2026-11-29 オーナー OK（事故投稿4件）
  nha: { channel: "C079UU0MZ44", rep: "nha_accident_reports", rpl: "nha_accident_replies", resv: "nha_reservations", veh: "nha_vehicles", fleet: "nha_fleet",
         from: "start_date", to: "end_date", booking: "booking_no", backfill: new Set<string>([
           "1770767937.062389",
           "1772521414.158089",
           "1773363221.352759",
           "1773976730.052469",
           "1776822239.027329",
           
           "1778640848.353259",
           "1780136722.646179",
           "1780715480.955169",
           "1780888354.385229",
           "1782033039.612919",
           "1782345080.664509",
           "1782716883.785769",
           "1782859579.026919",
           "1784987531.066589",
           "1788840122.156589",
           "1789270896.672229",
           "1789539737.949629",
           "1792904278.275709",
           "1794564047.955979",
           "1794622501.701249",
           // 「事故」と書かれていない事故（擦った・ぶつけた・脱輪・飛び石など）2026-11-29 オーナー「擦ったも」
           "1768971582.974359",
           "1770878884.809589",
           "1771668791.194719",
           "1772420369.458289",
           "1773906660.717559",
           "1776824172.758399",
           "1778897147.753089",
           "1780277430.121829",
           "1782195041.786849",
           "1783937167.772459",
           "1784106428.398849",
           "1784596164.416829",
           "1786430865.849749",
           "1786698404.834469",
           "1787355424.997179",
           "1787617626.933549",
           "1789282421.931089",
           "1791683620.363179",
           "1791855448.781779",
           "1793431181.685939",
           "1794306136.534249",
           "1794814626.961519",
           "1795509429.009609"]) }, // 2026-11-29 オーナー OK（2026年の事故 43件）
};

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });

// ── Supabase（読取エラーは投げる＝「見つからない」と区別する） ───────────────
async function sb(path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json", ...(init.headers || {}) },
  });
}
async function sbGet(path: string): Promise<any[]> {
  const r = await sb(path);
  if (!r.ok) throw new Error(`db read ${path.split("?")[0]} ${r.status}`);
  return await r.json();
}
async function sbWrite(method: string, path: string, body: unknown): Promise<boolean> {
  const r = await sb(path, { method, headers: { Prefer: "return=minimal" }, body: JSON.stringify(body) });
  if (!r.ok) console.error("db write", method, path.split("?")[0], r.status);
  return r.ok;
}
async function staffUser(req: Request): Promise<any | null> {
  const tk = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!tk) return null;
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_ANON || SB_KEY, Authorization: `Bearer ${tk}` } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  if (!u || !u.id || !u.email || u.id === KYORITSU_UID) return null; // 共立自動車ログインは業務表と同じく不可
  return u;
}
// private.kyoritsu_is_me() と同じ uid（main の業務表 171 表の kyoritsu_deny と揃える）
const KYORITSU_UID = "335b9b3d-0990-4ab9-9a9d-922bc6e304cd";
const isService = (req: Request) => ADMIN_SECRET.length >= 32 && req.headers.get("x-admin-secret") === ADMIN_SECRET; // service は合言葉だけ（鍵の比較はしない）

// ── Slack ────────────────────────────────────────────────
async function slack(method: string, params: Record<string, string>): Promise<any> {
  const qs = new URLSearchParams(params).toString();
  const r = await fetch(`https://slack.com/api/${method}?${qs}`, { headers: { Authorization: `Bearer ${SLACK_TOKEN}` } });
  return await r.json().catch(() => ({ ok: false, error: "bad_json" }));
}
async function history(ch: string, oldest = ""): Promise<{ msgs: any[]; complete: boolean }> {
  const out: any[] = [];
  let cursor = "";
  for (let i = 0; i < 20; i++) {
    const p: Record<string, string> = { channel: ch, limit: "200" };
    if (oldest) p.oldest = oldest;
    if (cursor) p.cursor = cursor;
    const d = await slack("conversations.history", p);
    if (!d.ok) throw new Error("slack:" + d.error);
    out.push(...(d.messages || []));
    cursor = d.response_metadata?.next_cursor || "";
    if (!cursor) return { msgs: out, complete: true };
  }
  return { msgs: out, complete: false }; // ページ上限で打ち切り＝墓標処理をしない
}
async function replies(ch: string, ts: string): Promise<any[]> {
  const d = await slack("conversations.replies", { channel: ch, ts, limit: "200" });
  if (!d.ok) throw new Error("slack:" + d.error);
  return (d.messages || []).filter((m: any) => m.ts !== ts && !m.bot_id); // ボット自身の返信は入れない
}

// ── 読み取り（投稿の文から項目を拾う） ──────────────────
const z2h = (s: string) => String(s || "")
  .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
  .replace(/：/g, ":").replace(/　/g, " ").replace(/／/g, "/");
const clean = (s: string) => z2h(s).replace(/<tel:[^|>]*\|([^>]*)>/g, "$1").replace(/<(https?:[^|>]*)\|([^>]*)>/g, "$2").replace(/\*/g, "");
function val(lines: string[], labels: string[]): string {
  for (const raw of lines) {
    const line = raw.replace(/^[・\s]+/, "").trim();
    for (const lb of labels) {
      const m = line.match(new RegExp("^" + lb + "\\s*:\\s*(.*)$"));
      if (m) return m[1].trim();
    }
  }
  return "";
}
const pad = (n: number | string) => String(n).padStart(2, "0");
function okDate(y: number, mo: number, d: number): string { // 13/45 のような不正日は null 扱い
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? `${y}-${pad(mo)}-${pad(d)}` : "";
}
function toDate(raw: string, postedJst: Date): string {
  const s = z2h(raw);
  let m = s.match(/(20\d{2})[\/\-年.](\d{1,2})[\/\-月.](\d{1,2})/);
  if (m) return okDate(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})[\/月](\d{1,2})/);
  if (m) {
    let y = postedJst.getUTCFullYear(); // 年をまたぐ：投稿日より7日以上先になる時だけ前年
    if (Date.UTC(y, +m[1] - 1, +m[2]) > postedJst.getTime() + 7 * 86400e3) y -= 1;
    return okDate(y, +m[1], +m[2]);
  }
  return "";
}
// ナンバー：那覇・札幌は 1〜4桁（「・・・8」「12-34」）。最後の数字のかたまり（5桁以上なら下4桁）
function plateOf(v: string): string {
  const s = z2h(v).replace(/(\d)\s*[-‐ー−]\s*(\d)/g, "$1$2");
  const g = s.match(/\d+/g);
  if (!g) return "";
  const last = g[g.length - 1];
  return String(parseInt(last.length > 4 ? last.slice(-4) : last, 10));
}
function parse(text: string, ts: string) {
  const t = clean(text);
  const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
  const title = (lines.find((l) => /【[^】]*】/.test(l)) || lines.find((l) => !/^<!/.test(l)) || "").slice(0, 120);
  const postedJst = new Date(parseFloat(ts) * 1000 + 9 * 3600 * 1000);
  const booking = (val(lines, ["予約番号"]).replace(/\s/g, "").toUpperCase().match(/[A-Z0-9\-]{5,}/) || [""])[0];
  const plateLine = val(lines, ["ナンバー"]);
  let plate: string = plateOf(plateLine.replace(/[（(]?下4桁[)）]?/g, "")); // 書き方例の「（下4桁）」は取り除いてから読む
  if (!plateLine) { // ナンバー行が無い時だけ 車両/車種 行から。号数（アルファード8）と取り違えないよう3桁以上だけ
    const alt = plateOf(val(lines, ["車両", "車種", "対象車両"]));
    plate = alt.length >= 3 ? alt : "";
  }
  let bookingF = booking;
  if (parseFloat(ts) < SINCE) { // 書き方を決める前の投稿（自由文）だけ：本文の書き方から拾う。採用は照合（車両マスタ・予約にあるか）で決まる
    if (!bookingF) bookingF = (t.toUpperCase().match(/\b(RC\d{15,20}|DY\d{8,}|HDMN?\d{8,}|[A-Z]{3}\d{5}|[A-Z]\d{7,}|C\d{9}|[A-Z0-9]{8})\b/) || [""])[0];
    if (!plate) {
      const a = t.toUpperCase().match(/\b(?:ALH|PLU|VOX|VOXY|VEL|VIT|HIA|NTO|SRH|NRM|NRH|PRI|AQA|ESQ|SER|NOA|ALP)\s?(\d{2,4})\b/);
      const b = lines.slice(0, 3).map((l) => l.match(/^(\d{2,4})(?:\s|$|号|[^\d\/:年月日時分円])/)).find(Boolean);
      const k = t.match(/[ァ-ヶー]{2,}\s?(\d{3,4})(?!\d)/); // デリカ6057・セレナ761（号数の「アルファード8」と取り違えないよう3桁以上）
      plate = a ? String(parseInt(a[1], 10)) : k ? String(parseInt(k[1], 10)) : b ? String(parseInt(b[1], 10)) : "";
    }
  }
  const occRaw = val(lines, ["発生日", "事故発生日", "発生", "事故日"]);
  const occ = toDate(occRaw, postedJst) || toDate(lines.find((l) => /^20\d{2}\/\d{1,2}\/\d{1,2}$/.test(l)) || "", postedJst);
  const part = val(lines, ["事故箇所", "傷範囲", "損傷箇所", "被害箇所", "事故内容"]);
  let stop = val(lines, ["売り止め", "売止め", "売止"]);
  if (!stop) {
    const lend = val(lines, ["貸出可否", "貸出"]);
    if (/不可/.test(lend)) stop = "する"; else if (/可/.test(lend)) stop = "しない";
  }
  stop = /する\s*[\/]\s*しない/.test(stop) ? "" : /しない|なし|不要/.test(stop) ? "しない" : (/する|要|あり/.test(stop) ? "する" : "");
  const next = val(lines, ["今後の対応", "対応"]);
  return { title, booking_raw: bookingF || null, plate4: plate || null, occurred_on: occ || null, occurred_raw: occRaw || null,
    damage_part: part || null, stop_sale: stop || null, next_action: next || null };
}
const fileMeta = (m: any) => (m.files || []).filter((f: any) => f && f.id && f.mode !== "tombstone")
  .map((f: any) => ({ id: f.id, name: f.name || "", mimetype: f.mimetype || "" }));
const isParent = (st: Store, m: any) => {
  if (m.thread_ts && m.thread_ts !== m.ts) return false; // スレッド返信（「チャンネルにも送信」含む）は続報
  if (m.bot_id || (m.subtype && m.subtype !== "file_share")) return false;
  if (parseFloat(m.ts) < SINCE) return st.backfill.has(m.ts);
  const t = z2h(String(m.text || ""));
  return t.indexOf("【" + KEYWORD) >= 0 && t.indexOf("書き方") < 0; // 新しい投稿は【事故…】の見出しが必須・固定の指示文は除外
};

// ── 予約・車両との照合（配車表優先） ─────────────────────
async function match(st: Store, p: any, vehicles: any[], legacyOn = "") { // legacyOn＝書き方を決める前の投稿の投稿日（発生日が無い時の推定にだけ使う）
  let resv: any = null, status = "不明";
  const notes: string[] = [];
  const sel = `select=id,${st.from},${st.to},status`;
  if (p.booking_raw) {
    const enc = encodeURIComponent(p.booking_raw);
    resv = (await sbGet(`${st.resv}?${sel}&id=eq.${enc}&limit=2`))[0] || null;
    if (!resv && st.booking) { const b = await sbGet(`${st.resv}?${sel}&${st.booking}=eq.${enc}&limit=2`); if (b.length === 1) resv = b[0]; }
    if (!resv) notes.push("予約番号が見つかりません");
  } else notes.push("予約番号の記入なし");
  let hit = p.plate4 ? vehicles.filter((v: any) => v.active !== false && plateOf(String(v.plate_no || "")) === p.plate4) : [];
  if (p.plate4 && !hit.length) hit = vehicles.filter((v: any) => plateOf(String(v.plate_no || "")) === p.plate4); // 返却・退役した車（稼働中に無い時だけ）
  const vehicle = hit.length === 1 ? hit[0] : null;
  let vehicleCode: string | null = vehicle ? vehicle.code : null;
  if (p.plate4 && !vehicle) notes.push(hit.length > 1 ? "同じナンバーの車が複数あります" : "ナンバーが車両マスタにありません");
  if (!p.plate4) notes.push("ナンバーの記入なし");
  const onDay = p.occurred_on || legacyOn;
  if (!resv && vehicle && onDay) { // 予約番号が無い時だけ：配車表で その車×発生日（過去の自由文は投稿日）の予約を推定
    const fl = await sbGet(`${st.fleet}?select=reservation_id&vehicle_code=eq.${encodeURIComponent(vehicle.code)}`);
    const ids = fl.map((f: any) => f.reservation_id).filter(Boolean);
    if (ids.length) {
      const c = await sbGet(`${st.resv}?${sel}&id=in.(${ids.map((x: string) => encodeURIComponent(`"${x}"`)).join(",")})&${st.from}=lte.${onDay}&${st.to}=gte.${onDay}&status=not.in.${encodeURIComponent(CANCELLED)}`);
      if (c.length === 1) { resv = c[0]; status = "推定"; notes.push(p.occurred_on ? "ナンバーと発生日から予約を推定" : "ナンバーと投稿日から予約を推定"); }
    }
  }
  if (resv && status !== "推定") {
    const fl = await sbGet(`${st.fleet}?select=vehicle_code&reservation_id=eq.${encodeURIComponent(resv.id)}&limit=2`);
    const fc = fl.length === 1 ? fl[0].vehicle_code : null;
    if (vehicle && fc && fc === vehicle.code) status = "一致";
    else if (vehicle && fc && fc !== vehicle.code) {
      status = "食い違い";
      const o = vehicles.find((v: any) => v.code === fc);
      notes.push(`配車表のこの予約の車は ${o ? o.name + o.plate_no : fc}`);
    } else if (!vehicle && fc && legacyOn) { // 過去の自由文でナンバーが無い時だけ：予約の配車表の車を推定（事故後の入替があり得るため「推定」）
      vehicleCode = fc; status = "推定"; notes.push("車は配車表から推定");
    } else notes.push(fc ? "ナンバーを確認できません" : "配車表に記録がありません");
  }
  if (!p.occurred_on) notes.push("発生日の記入なし");
  return { reservation_id: resv ? resv.id : null, vehicle_code: vehicleCode, match_status: status, match_note: notes.join("／") || null };
}

// ── sync ─────────────────────────────────────────────────
async function sync(st: Store, backfill: boolean) {
  const CH = st.channel;
  const rows = await sbGet(`${st.rep}?select=slack_ts,edited_ts,latest_reply,files,deleted,booking_raw,plate4,occurred_on,reservation_id,vehicle_code,match_status,match_note&channel_id=eq.${CH}`);
  // ふだんは「記録済みの最古の投稿 と SINCE の早い方」から今までだけ読む（Slack 号機と同じトークンのため呼び出しを減らす）
  const minHave = rows.reduce((a: number, r: any) => Math.min(a, parseFloat(r.slack_ts)), SINCE);
  const { msgs, complete } = await history(CH, backfill ? "" : String(Math.floor(minHave) - 1));
  const oldestSeen = msgs.reduce((a: number, m: any) => Math.min(a, parseFloat(m.ts)), Infinity);
  const have = new Map(rows.map((r: any) => [r.slack_ts, r]));
  // 新しい投稿（SINCE 以降）＋記録済みの過去分（続報・編集を追う）。まだ無い過去分を入れるのは backfill の時だけ
  const inRange = (ts: string) => backfill || parseFloat(ts) >= SINCE || have.has(ts);
  const parents = msgs.filter((m: any) => isParent(st, m) && inRange(m.ts)).sort((a: any, b: any) => parseFloat(a.ts) - parseFloat(b.ts));
  const seen = new Set(parents.map((m: any) => m.ts));
  const vehicles = await sbGet(`${st.veh}?select=code,name,plate_no,type,active`);
  const now = () => new Date().toISOString();
  let ins = 0, upd = 0, del = 0, rIns = 0, rUpd = 0, rDel = 0, failed = 0;
  for (const m of parents) { try {
    const cur: any = have.get(m.ts);
    const edited = m.edited?.ts || null, latest = m.latest_reply || null, files = fileMeta(m);
    if (!backfill && cur && !cur.deleted && cur.edited_ts === edited && cur.latest_reply === latest
        && JSON.stringify(cur.files || []) === JSON.stringify(files)) continue; // 変化なし＝何もしない
    const rep = m.reply_count ? await replies(CH, m.ts) : [];
    const p: any = parse(m.text || "", m.ts);
    for (const r of rep) { // 続報の【事故報告】で、親投稿に無い項目だけ補う
      if (!/【事故報告/.test(r.text || "")) continue;
      const q: any = parse(r.text || "", r.ts);
      for (const k of Object.keys(q)) if (k !== "title" && (p[k] === null || p[k] === "") && q[k]) p[k] = q[k];
    }
    const same = !backfill && cur && cur.booking_raw === p.booking_raw && cur.plate4 === p.plate4 && (cur.occurred_on || null) === p.occurred_on;
    const mt = same ? { reservation_id: cur.reservation_id, vehicle_code: cur.vehicle_code, match_status: cur.match_status, match_note: cur.match_note } : await match(st, p, vehicles, parseFloat(m.ts) < SINCE ? new Date(parseFloat(m.ts) * 1000 + 9 * 3600e3).toISOString().slice(0, 10) : "");
    const row: any = { ...p, ...mt, files, edited_ts: edited, latest_reply: latest, raw_text: m.text || "", deleted: false, deleted_at: null, updated_at: now() };
    // 続報：1返信＝1行（親より先に書く。1件でも失敗したら親を更新せず、次回やり直す）
    let rFail = 0;
    const rrows = await sbGet(`${st.rpl}?select=slack_ts,edited_ts,files,deleted&channel_id=eq.${CH}&parent_ts=eq.${m.ts}`);
    const rhave = new Map(rrows.map((r: any) => [r.slack_ts, r]));
    const rseen = new Set(rep.map((r: any) => r.ts));
    for (const r of rep) {
      const rc: any = rhave.get(r.ts);
      const re = r.edited?.ts || null, rf = fileMeta(r);
      if (rc && !rc.deleted && rc.edited_ts === re && JSON.stringify(rc.files || []) === JSON.stringify(rf)) continue;
      const body: any = { text_raw: r.text || "", files: rf, edited_ts: re, deleted: false, deleted_at: null, updated_at: now() };
      if (!rc) {
        Object.assign(body, { id: `${CH}:${r.ts}`, channel_id: CH, slack_ts: r.ts, parent_ts: m.ts,
          posted_at: new Date(parseFloat(r.ts) * 1000).toISOString(), poster_id: r.user || null });
        const x = await sb(`${st.rpl}?on_conflict=id`, { method: "POST", headers: { Prefer: "return=minimal,resolution=ignore-duplicates" }, body: JSON.stringify(body) });
        if (x.ok) rIns++; else { console.error("insert reply", x.status); rFail++; }
      } else if (await sbWrite("PATCH", `${st.rpl}?id=eq.${encodeURIComponent(CH + ":" + r.ts)}`, body)) rUpd++; else rFail++;
    }
    for (const rc of rrows) if (!rc.deleted && !rseen.has(rc.slack_ts)) {
      if (await sbWrite("PATCH", `${st.rpl}?id=eq.${encodeURIComponent(CH + ":" + rc.slack_ts)}`, { deleted: true, deleted_at: now(), updated_at: now() })) rDel++; else rFail++;
    }
    if (rFail) { failed += rFail; continue; }
    if (!cur) {
      const pl = await slack("chat.getPermalink", { channel: CH, message_ts: m.ts });
      Object.assign(row, { id: `${CH}:${m.ts}`, channel_id: CH, slack_ts: m.ts, source: backfill ? "backfill" : "app_sync",
        posted_at: new Date(parseFloat(m.ts) * 1000).toISOString(), poster_id: m.user || null, permalink: pl && pl.ok ? pl.permalink : null });
      const r = await sb(`${st.rep}?on_conflict=id`, { method: "POST", headers: { Prefer: "return=representation,resolution=ignore-duplicates" }, body: JSON.stringify(row) });
      if (r.ok && ((await r.json().catch(() => [])) as any[]).length) { // 記録できた1回目だけ返信（同時に来ても insert に勝った1回だけ）。通知の失敗は取り込みの失敗にしない
        ins++; if (!backfill) { try { await notify(CH, m.ts, row, vehicles); } catch (e) { console.error("[accident-sync] notify", String(e)); } } }
      else if (!r.ok) { console.error("insert report", r.status); failed++; continue; }
    } else if (await sbWrite("PATCH", `${st.rep}?id=eq.${encodeURIComponent(CH + ":" + m.ts)}`, row)) upd++; else { failed++; continue; }
  } catch (e) { failed++; console.error("row", m.ts, String((e as Error).message || e)); } }
  // Slack から消えた投稿は墓標。見えている範囲（最古の取得 ts 以降）だけ判定＝古い投稿が見えなくなっても消さない
  const allTs = new Set(msgs.filter((m: any) => m.subtype !== "tombstone").map((m: any) => m.ts)); // 墓標は Slack から投稿そのものが消えた時だけ（見出しを消した・判定を変えた、では消さない）
  for (const r of (complete ? rows : []) as any[]) {
    if (r.deleted || seen.has(r.slack_ts) || allTs.has(r.slack_ts) || parseFloat(r.slack_ts) < oldestSeen) continue;
    if (await sbWrite("PATCH", `${st.rep}?id=eq.${encodeURIComponent(CH + ":" + r.slack_ts)}`, { deleted: true, deleted_at: now(), updated_at: now() })) del++;
  }
  const res = { ok: failed === 0, failed, parents: parents.length, inserted: ins, updated: upd, tombstoned: del, replies_inserted: rIns, replies_updated: rUpd, replies_tombstoned: rDel };
  console.log("[accident-sync]", CH, JSON.stringify(res));
  return res;
}

// ── 記録しました（事故の投稿のスレッドに1回だけ返信）。お客様名・補償は出さない ─────────
async function notify(ch: string, ts: string, row: any, vehicles: any[]) {
  const v = row.vehicle_code ? vehicles.find((x: any) => x.code === row.vehicle_code) : null;
  const car = v ? `${v.name || ""} ${v.plate_no || ""}${v.type ? `（${v.type}）` : ""}`.trim() : "（車が分かりません）";
  const resv = row.reservation_id ? `予約 ${row.reservation_id}${row.match_status === "一致" ? "" : `（${row.match_status}）`}` : "予約（分かりません）";
  const warn = (row.match_note || "").split("／").filter((x: string) => x && !/推定/.test(x));
  const lines = [`🚨 事故を記録しました：${car} ／ ${resv}`];
  if (warn.length) lines.push(`⚠️ ${warn.join("・")}。この投稿を編集して直すと、記録も直ります`);
  lines.push("担当・修理費・補償請求は APP の「事故」で入力してください");
  const r = await fetch("https://slack.com/api/chat.postMessage", { signal: AbortSignal.timeout(5000),
    method: "POST", headers: { Authorization: `Bearer ${SLACK_TOKEN}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ channel: ch, thread_ts: ts, text: lines.join("\n"), unfurl_links: false }),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.ok) console.error("[accident-sync] notify", ch, d.error || r.status);
}

// ── 確認（service のみ・書かない） ───────────────────────
async function probe() {
  const a = await slack("auth.test", {});
  const out: any = { ok: !!a.ok, error: a.error || null, team: a.team || null, bot_user: a.user || null };
  for (const [k, st] of Object.entries(STORES)) {
    const i = await slack("conversations.info", { channel: st.channel });
    out[k] = { ok: !!i.ok, error: i.error || null, name: i.channel?.name || null, is_member: i.channel?.is_member ?? null };
  }
  return out;
}
async function list(st: Store) { // 過去の候補（ts・日付・見出しの先頭だけ・親投稿すべて）。取り込む ts を人が決めるため
  const { msgs, complete } = await history(st.channel);
  const c = msgs.filter((m: any) => !(m.thread_ts && m.thread_ts !== m.ts) && !m.bot_id && (!m.subtype || m.subtype === "file_share"))
    .map((m: any) => ({ ts: m.ts, jst: new Date(parseFloat(m.ts) * 1000 + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " "),
      head: clean(String(m.text || "")).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 6).join(" / ").slice(0, 220),
      jiko: z2h(String(m.text || "")).indexOf(KEYWORD) >= 0, files: (m.files || []).length, replies: m.reply_count || 0 }));
  return { complete, total: msgs.length, candidates: c };
}

// ── image（写真1枚を返す） ─────────────────────────────────
async function image(st: Store, fileId: string): Promise<Response> {
  if (!/^F[A-Z0-9]{6,}$/.test(fileId)) return json({ error: "bad file id" }, 400);
  const q = `files=cs.${encodeURIComponent(JSON.stringify([{ id: fileId }]))}&deleted=eq.false&limit=1`;
  const known = (await sbGet(`${st.rep}?select=id&${q}`)).length || (await sbGet(`${st.rpl}?select=id&${q}`)).length;
  if (!known) return json({ error: "not an accident file" }, 404);
  const info = await slack("files.info", { file: fileId });
  if (!info.ok) return json({ error: "slack:" + info.error }, 502);
  const f = info.file || {};
  if (!/^image\//.test(f.mimetype || "")) return json({ error: "not an image" }, 415);
  const url = f.thumb_1024 || f.thumb_720 || f.thumb_480 || f.url_private;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${SLACK_TOKEN}` } });
  if (!r.ok) return json({ error: "fetch " + r.status }, 502);
  const ct = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!/^image\/(jpeg|png|gif|webp|heic|heif)$/.test(ct)) { await r.body?.cancel(); return json({ error: "not an image" }, 415); } // SVG などは返さない
  return new Response(r.body, { headers: { ...CORS, "content-type": ct, "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!SLACK_TOKEN) return json({ error: "SLACK_BOT_TOKEN未設定" }, 503);
  const svc = isService(req);
  if (!svc && !(await staffUser(req))) return json({ error: "login required" }, 401);
  const body = await req.json().catch(() => ({}));
  try {
    if (body.action === "probe") return svc ? json(await probe()) : json({ error: "forbidden" }, 403);
    const st = Object.hasOwn(STORES, String(body.store || "")) ? STORES[String(body.store)] : null;
    if (!st) return json({ error: "store" }, 400);
    if (body.action === "list") return svc ? json(await list(st)) : json({ error: "forbidden" }, 403);
    if (body.action === "image") return await image(st, String(body.file_id || ""));
    return json(await sync(st, svc && body.backfill === true));
  } catch (e) {
    console.error("[accident-sync]", String((e as Error).message || e));
    return json({ ok: false, error: String((e as Error).message || e) }, 500);
  }
});
