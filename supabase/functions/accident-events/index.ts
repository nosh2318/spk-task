// accident-events — Slack（GL・アプリ SNS Auto）の Event Subscriptions の受け口。札幌・那覇の事故チャンネルに投稿・編集・削除があったら accident-sync を1回呼ぶ
//  設計メモ: spk-task/docs/設計_事故データ_札幌那覇_2026-11-29.md §8（2026-11-29 オーナー「取り込み終わったら通知出して」→「Slackのイベントで即時」）
//  ・Slack の署名（SLACK_SIGNING_SECRET・v0 HMAC-SHA256・5分以内）を検証してから動く。検証に失敗したら何もしない（401）
//  ・ここでは DB も Slack も直接さわらない。accident-sync（store 指定・backfill なし）を合言葉で呼ぶだけ。記録と「記録しました」の返信は accident-sync が行う
//  ・3秒以内に 200 を返す（処理は後ろで続ける）。Slack の再送は「時間切れ（http_timeout）」の時だけ無視（他の再送は取り込みを呼ぶ・取り込みは何度呼んでも同じ結果）
//  ・新しい親投稿は「【事故」がある時だけ呼ぶ。スレッド返信・編集・削除は毎回呼ぶ
//  ・ボット自身の投稿（返信）は無視（ループ防止）
//  ・deploy: supabase functions deploy accident-events --no-verify-jwt（Slack は JWT を付けないため）
const SIGNING = Deno.env.get("SLACK_SIGNING_SECRET") || "";
const ADMIN_SECRET = Deno.env.get("ACCIDENT_ADMIN_SECRET") || "";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const STORE_OF: Record<string, string> = { C0B7TQJ0VJ9: "spk", C079UU0MZ44: "nha" };

const enc = new TextEncoder();
async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sameStr(a: string, b: string): boolean { // 長さが同じ時だけ、全文字を比べる（途中で抜けない）
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function verified(req: Request, raw: string): Promise<boolean> {
  if (SIGNING.length < 16) return false;
  const ts = req.headers.get("x-slack-request-timestamp") || "";
  const sig = req.headers.get("x-slack-signature") || "";
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - parseInt(ts, 10)) > 300) return false;
  return sameStr(sig, "v0=" + await hmacHex(SIGNING, `v0:${ts}:${raw}`));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const raw = await req.text();
  if (!(await verified(req, raw))) return new Response("bad signature", { status: 401 });
  let body: any = {};
  try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  if (body.type === "url_verification") return new Response(JSON.stringify({ challenge: String(body.challenge || "") }), { headers: { "content-type": "application/json" } });
  if (req.headers.get("x-slack-retry-num") && req.headers.get("x-slack-retry-reason") === "http_timeout") return new Response("ok"); // 時間切れの再送だけ無視（1回目は裏で動いている）
  const ev = body.event || {};
  const store = STORE_OF[String(ev.channel || "")];
  const isBot = !!(ev.bot_id || ev.message?.bot_id || ev.subtype === "bot_message");
  // 新しい親投稿（スレッド返信・編集・削除ではない）は「【事故」の見出しがある時だけ取り込みを呼ぶ（取り込み側の判定と同じ。Slack の呼び出し枠を号機と共有しているため）
  const newParent = (!ev.subtype || ev.subtype === "file_share") && !(ev.thread_ts && ev.thread_ts !== ev.ts);
  const worth = !newParent || String(ev.text || "").indexOf("【事故") >= 0;
  if (body.type === "event_callback" && ev.type === "message" && store && !isBot && worth && ADMIN_SECRET.length >= 32) {
    const run = fetch(`${SB_URL}/functions/v1/accident-sync`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-secret": ADMIN_SECRET },
      body: JSON.stringify({ store }),
    }).then(async (r) => console.log("[accident-events]", store, r.status, (await r.text()).slice(0, 200)))
      .catch((e) => console.error("[accident-events]", store, String(e)));
    // @ts-ignore EdgeRuntime は Supabase の実行環境にある
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(run); else await run;
  }
  return new Response("ok");
});
