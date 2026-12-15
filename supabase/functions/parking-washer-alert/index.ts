// parking-washer-alert — 札幌：倉庫車のウォッシャー液が0になったら #sapporo_operation に店のボットで1回だけ通知
// 呼び出し元：parking.html（倉庫車の保存時）。ブラウザからは {car, label} だけ受け取り、数量は必ず DB(parking_meta.warehouse) を読んで判定する（偽の呼び出しでは送れない）
// 書込：parking_meta の k='washer_alert'（通知済みの印）のみ。0→通知して印を付ける／1以上→印を外す。印がある間は再通知しない。
// secrets: SLACK_BOT_TOKEN（既存）。チャンネル＝#sapporo_operation（C0AS5K1JZNJ）。deploy: --no-verify-jwt
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TOKEN = Deno.env.get("SLACK_BOT_TOKEN") || "";
const CH = "C0AS5K1JZNJ";
const MENTION = "<@U0AVB61CH6D> <@U06KG1P75FC> <@U06KFUHM20K>"; // 三國・大下・武山
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });
async function meta(k: string) {
  const r = await fetch(`${SB_URL}/rest/v1/parking_meta?k=eq.${k}&select=v`, { headers: H });
  const a = r.ok ? await r.json() : null; return Array.isArray(a) && a[0] ? (a[0].v || {}) : null;
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (!TOKEN) return J({ ok: false, error: "no token" });
  let b: any = {}; try { b = await req.json(); } catch (_e) { /* */ }
  const car = String(b.car || "").slice(0, 40);
  if (!car) return J({ ok: false, error: "no car" }, 400);
  const wh = await meta("warehouse");
  if (wh === null) return J({ ok: false, error: "no warehouse" });
  const w = wh[car];
  if (!w) return J({ ok: true, skipped: "not_warehouse" });
  const marks = (await meta("washer_alert")) || {};
  const save = (m: any) => fetch(`${SB_URL}/rest/v1/parking_meta?on_conflict=k`, { method: "POST", headers: { ...H, Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ k: "washer_alert", v: m, updated_at: new Date().toISOString() }) });
  if ((+w.washer || 0) > 0) { if (marks[car]) { delete marks[car]; await save(marks); } return J({ ok: true, cleared: true }); }
  if (!("washer" in w)) return J({ ok: true, skipped: "never_set" }); // ウォッシャー液を一度も入れていない車は対象外
  if (marks[car]) return J({ ok: true, skipped: "already_alerted" });
  if (b.dry) return J({ ok: true, dry: true });
  marks[car] = new Date().toISOString(); await save(marks); // 先に印を付ける（同時でも1回）
  const label = String(b.label || car).replace(/[<>&]/g, "").slice(0, 40);
  const text = `${MENTION}\n🔴 【札幌｜倉庫車】ウォッシャー液がなくなりました（${label}）。補充してください。補充したら駐車場ページの倉庫車の欄で本数を更新してください`;
  let ok = false;
  try {
    const s = await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ channel: CH, text, unfurl_links: false }) });
    ok = !!(await s.json().catch(() => ({ ok: false }))).ok;
  } catch (_e) { ok = false; }
  if (!ok) { delete marks[car]; await save(marks); } // 失敗したら印を戻し次回に回す
  return J({ ok });
});
