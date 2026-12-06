// 2026-10-23 新API鍵移行：新形式の鍵を優先し、無ければ旧鍵（移行期間の保険・旧鍵の無効化前に外す）
function __newKey(env: string, name: string): string { try { return (JSON.parse(Deno.env.get(env) || "{}") as Record<string, string>)[name] || ""; } catch { return ""; } }
console.log("[keymig]", __newKey("SUPABASE_SECRET_KEYS", "edge") ? "secret" : "legacy");
// Supabase Edge Function: line-push (店舗対応: spk / nha)
// 予約番号→userId解決→LINE push→ログ。挨拶文付与・設定ON/OFF・テストモード・誤送信ガード。
// body: { secret, store('spk'|'nha'), resv_no, action, message }
//   action: damage_check | track_del | track_col | test/owner_test
// deploy: functions deploy line-push --no-verify-jwt
//   secrets: LINE_CHANNEL_TOKEN(spk), NHA_LINE_CHANNEL_TOKEN(nha), FUNC_SECRET
// 2026-11-08 同じ通知の二重送信を止める（ボタンの二重押し等）：下の DEDUP_MIN の時間内に同じ予約・同じ通知を送っていたら送らない。

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = (__newKey("SUPABASE_SECRET_KEYS", "edge") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!;
const FUNC_SECRET = Deno.env.get("FUNC_SECRET")!;
const TOKENS: Record<string, string> = {
  spk: Deno.env.get("LINE_CHANNEL_TOKEN") || "",
  nha: Deno.env.get("NHA_LINE_CHANNEL_TOKEN") || "",
};
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
async function sbGet(p: string) { const r = await fetch(`${SB_URL}/rest/v1/${p}`, { headers: H }); return r.ok ? await r.json() : []; }
function json(o: unknown, s = 200) { return new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } }); }

// 同じ予約・同じ通知を、この分数の間は2回送らない（スタッフのボタン系＝出発/到着/回収、場所更新の案内）
const DEDUP_MIN: Record<string, number> = {
  pu_depart: 15, bd_at_airport: 15,
  depart_mypage: 60, mypage_depart: 60, arrival: 60, collect_mypage: 60, mypage_collect: 60, col_arrival: 60,
  mypage_reconcile: 24 * 60,
  dropoff: 15, // 2026-11-09 乗り捨ても15分に1通
  pu_at_stop: 15, // 2026-11-09 nosh 案A：乗り場着は押し直しても15分は1通だけ（LINE・メール・楽天とも）
};

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad json" }, 400); }
  if (body.secret !== FUNC_SECRET) return json({ ok: false, error: "unauthorized" }, 401);

  const store = (body.store === "nha") ? "nha" : "spk";
  const resv_no = String(body.resv_no || "").trim();
  const action = String(body.action || "").trim();
  const message = String(body.message || "").trim();
  if (!resv_no || !action || !message) return json({ ok: false, error: "missing params" }, 400);

  const LINKS = `${store}_line_links`, CFG = `${store}_line_config`, SENDS = `${store}_line_sends`;
  const RESV = store === "nha" ? "nha_reservations" : "reservations";
  const delCol = store === "nha" ? "start_date" : "lend_date";
  const colCol = store === "nha" ? "end_date" : "return_date";
  const LINE_TOKEN = TOKENS[store];
  const isTest = action === "test" || action === "owner_test";
  const logSend = async (rec: Record<string, unknown>) => {
    await fetch(`${SB_URL}/rest/v1/${SENDS}`, { method: "POST", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify(rec) });
  };

  // 予約の実在・状態・日付ガード（誤送信対策）
  const resv = await sbGet(`${RESV}?id=eq.${encodeURIComponent(resv_no)}&select=id,ota,status,${delCol},${colCol}`);
  // KEYDROP予約も送信対象（linksにuserIDがあれば送る＝HANDYMAN LINE登録済み。無ければno_useridで安全に止まる）
  if (!isTest) {
    if (!resv[0]) { await logSend({ resv_no, action, status: "skipped", error: "reservation_not_found" }); return json({ ok: false, reason: "reservation_not_found" }); }
    const st = String(resv[0].status || "").toLowerCase();
    if (st.includes("cancel") || st.includes("キャンセル")) { await logSend({ resv_no, action, status: "skipped", error: "cancelled" }); return json({ ok: false, reason: "cancelled" }); }
    // マイページ関連通知（mypage_*）は日付ウィンドウ外でも送る（承認/却下・各種案内は将来/過去日どちらでも必要）
    const noticeAct = action.startsWith("mypage_");
    if (!noticeAct) {
    const nowMs = Date.now() + 9 * 3600 * 1000;
    const dstr = (off: number) => new Date(nowMs + off * 86400000).toISOString().slice(0, 10);
    const todayJST = dstr(0);
    // 返却時アクション(回収追跡/乗り捨て/御礼)は返却日で、貸出時アクション(傷チェック/お届け追跡/到着)は貸出日で判定
    const returnAct = action === "bd_at_airport" || action === "bd_left" || action === "track_col" || action === "dropoff" || action === "thanks" || action === "col_arrival" || action === "collect_mypage" || action === "col_delay" || action === "returnday_reminder" || action === "review_req";
    const refDate = returnAct ? resv[0][colCol] : resv[0][delCol];
    const rd = refDate ? String(refDate).slice(0, 10) : "";
    if (action === "thanks") {
      // 御礼は返却が直近(過去7日〜明日)ならOK＝返却翌日の自動送信を通す
      if (!rd || rd < dstr(-7) || rd > dstr(1)) { await logSend({ resv_no, action, status: "skipped", error: "thanks_out_of_window:" + rd }); return json({ ok: false, reason: "thanks_out_of_window" }); }
    } else if (action === "review_req") {
      // 2026-12-06 札幌の口コミのお願い（回収完了30分後・review-request EF）。返却日が過去7日〜今日だけ（利用中＝返却日が先の予約には送らない）
      if (!rd || rd < dstr(-7) || rd > todayJST) { await logSend({ resv_no, action, status: "skipped", error: "review_out_of_window:" + rd }); return json({ ok: false, reason: "review_out_of_window" }); }
    } else {
      if (!rd || rd < todayJST) { await logSend({ resv_no, action, status: "skipped", error: "past_or_no_date:" + rd }); return json({ ok: false, reason: "past_or_no_date" }); }
    }
    }
    // 二重送信ガード（2026-11-08）
    const dm = DEDUP_MIN[action];
    if (dm) {
      const since = new Date(Date.now() - dm * 60000).toISOString();
      const recent = await sbGet(`${SENDS}?resv_no=eq.${encodeURIComponent(resv_no)}&action=eq.${encodeURIComponent(action)}&status=in.(sent,mailed,rax)&sent_at=gte.${encodeURIComponent(since)}&select=id&limit=1`);
      if (recent[0]) { await logSend({ resv_no, action, status: "skipped", error: "duplicate_within_" + dm + "min" }); return json({ ok: true, reason: "duplicate_skipped" }); }
    }
    else {
      // 2026-11-09 決まった間隔のない通知：同じ文面を15分以内に送っていたら送らない（LINEは挨拶が前に付くので「含む」で比べる）
      const since = new Date(Date.now() - 15 * 60000).toISOString();
      const recent = await sbGet(`${SENDS}?resv_no=eq.${encodeURIComponent(resv_no)}&action=eq.${encodeURIComponent(action)}&status=in.(sent,mailed,rax)&sent_at=gte.${encodeURIComponent(since)}&select=message&order=sent_at.desc&limit=5`);
      if (recent.some((x: any) => String(x.message || "").includes(message))) { await logSend({ resv_no, action, status: "skipped", error: "same_message_within_15min" }); return json({ ok: true, reason: "duplicate_skipped" }); }
    }
  }

  // 予約番号 → userId（完全一致）
  const link = await sbGet(`${LINKS}?resv_no=eq.${encodeURIComponent(resv_no)}&select=line_user_id`);
  const realUserId = link[0]?.line_user_id;
  if (!realUserId) {
    // 2026-11-08 LINE未連携→メール（店舗スイッチ mail_fallback_enabled。OFF時は従来どおり no_userid＝手動。テスト宛先があればテスト宛先だけに送る）
    let mail = "";
    try {
      const mr = await fetch(`${SB_URL}/rest/v1/rpc/hdm_enqueue_guest_mail`, { method: "POST", headers: H, body: JSON.stringify({ p_store: store, p_resv: resv_no, p_action: action, p_body: message }) });
      mail = mr.ok ? String(await mr.json()) : "rpc_error:" + mr.status;
    } catch { mail = "rpc_error"; }
    if (mail === "ok") { await logSend({ resv_no, action, status: "mailed", message }); return json({ ok: true, channel: "mail", store }); }
    // 2026-11-09 楽天でメールがない予約は楽天の画面から送る（rax_outbox → Mac mini）。積めたら成功扱い（現場が手で二重に送らないように）
    if (mail === "rakuten") { await logSend({ resv_no, action, status: "rax", message }); return json({ ok: true, channel: "rakuten", store }); }
    await logSend({ resv_no, action, status: "no_userid", message, error: (mail && mail !== "off" && mail !== "bad_action") ? "mail:" + mail : null });
    return json({ ok: false, reason: "no_userid", mail });
  }

  // 安全スイッチ
  const cfg = (await sbGet(`${CFG}?id=eq.1&select=*`))[0] || {};
  let enabled = true;
  if (action === "damage_check") enabled = cfg.damage_enabled === true;
  else if (action === "track_del" || action === "track_col") enabled = cfg.track_enabled === true;
  const testActive = !isTest && cfg.test_mode === true;
  if (!isTest && !testActive && !enabled) { await logSend({ resv_no, action, line_user_id: realUserId, status: "skipped", error: "disabled" }); return json({ ok: false, reason: "disabled" }); }

  const GREETING = "この度はHANDYMANをご利用頂きまして誠にありがとうございます。\n\n";
  const isRealMsg = action === "damage_check" || action === "track_del" || action === "track_col";
  const withGreeting = isRealMsg ? GREETING + message : message;
  let targetUser = realUserId;
  let outMsg = withGreeting;
  if (testActive) {
    if (!cfg.test_user_id) { await logSend({ resv_no, action, status: "skipped", error: "test_no_target" }); return json({ ok: false, reason: "test_no_target(テスト宛先未設定)" }); }
    targetUser = cfg.test_user_id;
    outMsg = "【テストモード】\n" + withGreeting + "\n（本番なら宛先: " + String(realUserId).slice(0, 8) + "…）";
  }

  if (!LINE_TOKEN) { await logSend({ resv_no, action, line_user_id: targetUser, status: "failed", error: "no_line_token(" + store + ")" }); return json({ ok: false, reason: "no_line_token" }, 500); }
  const r = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${LINE_TOKEN}` },
    body: JSON.stringify({ to: targetUser, messages: [{ type: "text", text: outMsg }] }),
  });
  if (r.ok) { await logSend({ resv_no, action, line_user_id: targetUser, status: "sent", message: outMsg, error: testActive ? "TEST_MODE" : null }); return json({ ok: true, test: testActive, store }); }
  const err = await r.text();
  await logSend({ resv_no, action, line_user_id: targetUser, status: "failed", message: outMsg, error: err.slice(0, 300) });
  return json({ ok: false, reason: "line_error", error: err.slice(0, 300) }, 502);
});
