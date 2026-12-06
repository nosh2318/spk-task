// review-request — 札幌の口コミのお願い（2026-12-06 nosh「札幌はタスク完了ボタンを押された30分後に自動送信」）
// 設計: docs/設計_口コミ依頼ボタン_2026-12-06.md ／ 台帳 ORG-20261206-205603-994 ／ omni-review 12/6 条件付き
// 流れ: pg_cron(5分ごと・private.cron_call('review-request-spk')) → このEF
//   → rpc spk_review_candidates（回収タスク完了から30分〜3時間・返却日が今日/昨日・KEYDROP/直接予約/キャンセル除外・未送信）
//   → spk_review_sends に「印」を先に入れる（主キー＝予約番号。入らなければ送らない＝1予約1回・再試行しない）
//   → line-push（action=review_req。LINEなし→メール。本文はテンプレートそのまま）
// 札幌だけ（那覇・高松は対象外・オーナー確定）。ON/OFF＝spk_line_config.review_enabled／review_since より後の完了だけ。
// deploy: functions deploy review-request --no-verify-jwt （secrets: CRON_SECRET, FUNC_SECRET＝既存）
function __newKey(env: string, name: string): string { try { return (JSON.parse(Deno.env.get(env) || "{}") as Record<string, string>)[name] || ""; } catch { return ""; } }
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = (__newKey("SUPABASE_SECRET_KEYS", "edge") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!;
const FUNC_SECRET = Deno.env.get("FUNC_SECRET")!;
const CRON_SECRET = Deno.env.get("CRON_SECRET")!;
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
function json(o: unknown, s = 200) { return new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } }); }

// テンプレート（12/6 オーナー確定・一字一句このまま。{お名前}だけ予約のお名前に置き換える）
export function buildReviewMsg(name: string): string {
  return name + "様\n\n" +
    "このたびは HANDYMAN 札幌店をご利用いただき、誠にありがとうございました！\n" +
    "道中、お困りのことはございませんでしたでしょうか？\n" +
    "数あるレンタカーの中から、旅の移動のお供に当店をお選びいただきましたこと、心より感謝申し上げます。\n\n" +
    "私どもは、お客様の声をもとに、より良いサービスを目指して日々改善を重ねております。\n" +
    "もしお時間のあるときにお気持ちが向きましたら、Googleマップにご感想をお寄せいただけますと幸いです。\n" +
    "https://search.google.com/local/writereview?placeid=ChIJDVzEj5AvC18R2cgWoHqh8M8\n\n" +
    "ひと言だけでも、私どもにとって大きな励みになります。\n" +
    "お気づきの点がございましたら、ぜひお聞かせください。\n\n" +
    "またお会いできる日を、スタッフ一同心よりお待ちしております。\n" +
    "引き続き、どうぞよろしくお願い申し上げます。";
}

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== CRON_SECRET) return new Response("unauthorized", { status: 401 });
  // ON/OFF（OFF・対象0件でも ok:true を返す＝cron_watch が異常にしない）
  const cr = await fetch(`${SB_URL}/rest/v1/spk_line_config?id=eq.1&select=review_enabled`, { headers: H });
  const cfg = cr.ok ? ((await cr.json())[0] || {}) : {};
  if (cfg.review_enabled !== true) return json({ ok: true, skipped: "disabled" });

  const rr = await fetch(`${SB_URL}/rest/v1/rpc/spk_review_candidates`, { method: "POST", headers: H, body: JSON.stringify({ p_limit: 20 }) });
  if (!rr.ok) return json({ ok: true, error: "candidates_rpc:" + rr.status });
  const cands = (await rr.json()) as { resv_no: string; cust_name: string }[];
  const results: unknown[] = [];
  for (const c of cands) {
    const name = String(c.cust_name || "").trim();
    if (!c.resv_no || !name) continue;
    // 印を先に入れる（主キーで弾かれた＝もう印がある→送らない）
    const ins = await fetch(`${SB_URL}/rest/v1/spk_review_sends`, { method: "POST", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify({ resv_no: c.resv_no }) });
    if (!ins.ok) { results.push({ resv_no: c.resv_no, skipped: "claimed:" + ins.status }); continue; }
    let out: any = {};
    try {
      const pr = await fetch(`${SB_URL}/functions/v1/line-push`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: FUNC_SECRET, store: "spk", resv_no: c.resv_no, action: "review_req", message: buildReviewMsg(name) }) });
      out = await pr.json().catch(() => ({ ok: false, reason: "bad_json:" + pr.status }));
    } catch (e) { out = { ok: false, reason: "fetch_error:" + String(e).slice(0, 80) }; }
    const result = out.ok ? (out.channel || "line") : ("ng:" + (out.reason || out.error || "") + (out.mail ? "/" + out.mail : ""));
    await fetch(`${SB_URL}/rest/v1/spk_review_sends?resv_no=eq.${encodeURIComponent(c.resv_no)}`, { method: "PATCH", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify({ result: result.slice(0, 120), done_at: new Date().toISOString() }) });
    results.push({ resv_no: c.resv_no, result });
  }
  return json({ ok: true, candidates: cands.length, results });
});
