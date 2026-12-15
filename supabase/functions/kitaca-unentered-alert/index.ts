// kitaca-unentered-alert — 札幌：公共交通で完了したタスクの Kitaca 残高が30分たっても未入力なら、店のボットで Slack（札幌の知らせる部屋）へ1件1回だけ通知
// 起動元：pg_cron（10分ごと・x-cron-secret）。人のアカウントでは絶対に投稿しない（SLACK_BOT_TOKEN＝店のボット）。
// 書込：spk_kitaca_alert_sent（通知済みの記録）のみ。予約・タスク・残高記録には書かない。顧客情報は含めない（担当者名・日付・時刻・種別のみ）。
// secrets: CRON_SECRET, SLACK_BOT_TOKEN, SLACK_MYPAGE_CHANNEL(未設定時 C0BER0YC6AK)
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";
const SLACK_TOKEN = Deno.env.get("SLACK_BOT_TOKEN") || "";
const CHANNEL = Deno.env.get("SLACK_MYPAGE_CHANNEL") || "C0BER0YC6AK";
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };

Deno.serve(async (req) => {
  if (!CRON_SECRET || req.headers.get("x-cron-secret") !== CRON_SECRET) return new Response("forbidden", { status: 403 });
  if (!SLACK_TOKEN) return Response.json({ ok: false, error: "no SLACK_BOT_TOKEN" });
  const r = await fetch(`${SB_URL}/rest/v1/rpc/spk_kitaca_unentered`, { method: "POST", headers: H, body: "{}" });
  if (!r.ok) return Response.json({ ok: false, error: "list " + r.status });
  const rows: any[] = await r.json();
  let sent = 0;
  for (const t of rows.slice(0, 20)) {
    // 先に「通知済み」を取る（同時起動でも1件1回）。取れた時だけ投稿し、投稿に失敗したら取り消して次回に回す
    const ins = await fetch(`${SB_URL}/rest/v1/spk_kitaca_alert_sent?on_conflict=task_id`, { method: "POST", headers: { ...H, Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify({ task_id: t.task_id }) });
    const got = ins.ok ? await ins.json() : [];
    if (!Array.isArray(got) || got.length === 0) continue;
    // 種類名はタスクの type をそのまま出す（DEL＝お届け・COL＝回収のみ日本語に直す。事前駐車などはそのまま）
    const kind = t.type === "DEL" ? "お届け" : t.type === "COL" ? "回収" : String(t.type || "タスク");
    const how = (t.type === "DEL" || t.type === "COL")
      ? "個別URLの経路画面で「この案を使った」を押して残高を入れてください"
      : "個別URLのタスクの青いボタン「Kitaca残高を入れる」から入れてください";
    const text = `🔴 Kitaca残高が未入力です：${t.staff} さん ${t.date} ${t.time || ""} ${kind}（公共交通で移動・完了から30分以上）。${how}`;
    let ok = false;
    try {
      const s = await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${SLACK_TOKEN}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ channel: CHANNEL, text, unfurl_links: false }) });
      const sj = await s.json().catch(() => ({ ok: false }));
      ok = !!sj.ok;
    } catch (_e) { ok = false; }
    if (ok) sent++;
    else await fetch(`${SB_URL}/rest/v1/spk_kitaca_alert_sent?task_id=eq.${encodeURIComponent(t.task_id)}`, { method: "DELETE", headers: H });
  }
  return Response.json({ ok: true, candidates: rows.length, sent });
});
