// nha-late-fee : 那覇 返却遅延の違約金（約款 細則2）をマイページで精算させる（2026-12-14 代表「これでいい」・札幌 spk-late-fee と同じ仕組み）
//   締め切り：バス見送り(BDB) 18:30／返却のみ・回収 19:00。金額は DB 関数 nha_late_fee_quote（締切+1h 3,300／+2h 6,600／それ以降 1日分・上限1日分）。
//   スタッフが実際の返却時刻と返却方法（BDB/RET。BDBで間に合わず返却のみに切り替えた時は RET）を入れる → Square 支払いリンク → mypage_extra_payments(store=nha, kind=late, unpaid)
//   → 那覇マイページ「お支払い」に出る ＋ line-push（LINEなし→メール）で案内。入金確認は handyman-mypage-nha checkExtra。
//   時間外の返却を承認できるのは社員のみ（21:00まで）＝店の返事 late_wait（帰り）があれば、その時刻まで無料。
// actions: quote / charge / notice / cancel（スタッフ）、daily / sync（cron）。spk-late-fee と同じ。
// deploy: --no-verify-jwt
function __newKey(env: string, name: string): string { try { return (JSON.parse(Deno.env.get(env) || "{}") as Record<string, string>)[name] || ""; } catch { return ""; } }
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = (__newKey("SUPABASE_SECRET_KEYS", "edge") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!;
const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json" };
const STAFF_EMAIL_RE = /@(spk\.hdm|nha\.hdm|g-lines\.jp)$/i; // handyman-mypage と同じ（協力会社 partner.hdm は不可）
const SLACK_CH = Deno.env.get("NHA_LATE_FEE_CH") || "C06L91W6T08"; // 那覇のオペレーションの部屋（omni-desk OPS_CH.nha と同じ）
const enc = encodeURIComponent;
const yen = (n: number) => "¥" + Number(n || 0).toLocaleString("ja-JP");

function cors(o: string | null) { return { "Access-Control-Allow-Origin": o || "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-cron-secret", "Vary": "Origin" }; }
const json = (b: unknown, s: number, o: string | null) => new Response(JSON.stringify(b), { status: s, headers: { ...cors(o), "content-type": "application/json" } });
const actorH = (a: string) => ({ ...H, "x-hdm-actor": a.replace(/[^\x20-\x7e]+/g, (s) => encodeURIComponent(s)) });
async function sbGet(path: string): Promise<any[]> { const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: H }); if (!r.ok) { console.error("GET", path, await r.text()); return []; } return await r.json(); }
async function sbRpc(fn: string, body: unknown): Promise<any> { const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(body) }); const t = await r.text(); if (!r.ok) { let m = t; try { m = JSON.parse(t).message || t; } catch { /* */ } throw new Error(String(m).slice(0, 200)); } return JSON.parse(t); }

async function staffUser(token: string): Promise<{ id: string; email: string } | null> {
  const t = String(token || "").replace(/^Bearer\s+/i, "").trim(); if (!t) return null;
  try {
    const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${t}` } });
    if (!r.ok) return null; const u: any = await r.json().catch(() => null); const email = String(u?.email || "").trim();
    return u?.id && STAFF_EMAIL_RE.test(email) ? { id: String(u.id), email } : null;
  } catch (_) { return null; }
}
async function squareLink(name: string, amount: number, resId: string): Promise<{ url: string; orderId: string } | null> {
  const token = Deno.env.get("SQUARE_ACCESS_TOKEN") || ""; if (!token || amount <= 0) return null;
  try {
    const r = await fetch("https://connect.squareup.com/v2/online-checkout/payment-links", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", "Square-Version": "2024-06-04" },
      body: JSON.stringify({ idempotency_key: `nhalate-${resId}-${Date.now()}`, quick_pay: { name: `那覇空港店 ${name}様（${resId}）返却遅延の違約金`, price_money: { amount, currency: "JPY" }, location_id: Deno.env.get("SQUARE_LOCATION_ID_NHA") || Deno.env.get("SQUARE_LOCATION_ID") || "L8N7J9RKPN3WH" } }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d?.payment_link?.url) { console.log("[square]", JSON.stringify(d).slice(0, 300)); return null; }
    return { url: d.payment_link.url, orderId: d.payment_link.order_id || "" };
  } catch (e) { console.error("[square]", String(e)); return null; }
}
// お客様へ（line-push：LINEがあればLINE・無ければメール。mypage_ で始まる action は日付の制限を受けない）
async function notifyCustomer(resNo: string, message: string): Promise<boolean> {
  const secret = Deno.env.get("LINEPUSH_SECRET"); if (!secret) return false;
  try {
    const r = await fetch(`${SB_URL}/functions/v1/line-push`, { method: "POST", headers: { "content-type": "application/json", apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
      body: JSON.stringify({ secret, store: "nha", resv_no: resNo, action: "mypage_decision", message }) });
    const d = await r.json().catch(() => ({})); if (!d.ok) console.log("[line-push]", JSON.stringify(d).slice(0, 300)); return !!d.ok;
  } catch (e) { console.error("[line-push]", String(e)); return false; }
}
async function slack(text: string) {
  const tk = Deno.env.get("SLACK_BOT_TOKEN"); if (!tk) return;
  try { await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${tk}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ channel: SLACK_CH, text, unfurl_links: false }) }); } catch (_) { /* */ }
}
const adminUrl = (rid: string) => `https://nosh2318.github.io/spk-task/mypage-active.html?tab=list&bucket=hdm_nha&rid=${enc(rid)}`;
const FEE_TABLE = "【バス見送り（締め切り18:30）】\n・18:30〜19:30のご返却 3,300円（19:30発でお見送り）\n・19:30〜20:30のご返却 6,600円（20:30発でお見送り）\n・20:30を過ぎた場合 翌日のご返却扱い（1日分）・タクシー手配のお手伝い（タクシー代はお客様負担）\n【返却のみ・回収（締め切り19:00）】\n・19:00〜20:00のご返却 3,300円\n・20:00〜21:00のご返却 6,600円\n・21:00を過ぎた場合 翌日のご返却扱い（1日分）\n※上限は1日分です。空港までの送迎は無料です";
const custMsg = (amt: number, det: string, myUrl: string, remind = false) =>
  `【HANDYMAN 那覇空港店】${remind ? "【再送】" : ""}ご返却の際の返却遅延の違約金のお支払いをお願いいたします。\n${det}\n合計 ${yen(amt)}\nマイページの「お支払い」から、カードでお支払いいただけます。\n${myUrl}\n※返却方法ごとの締め切り（バス見送り18:30／返却のみ・回収19:00）を過ぎてのご返却で、事前のご相談による店舗の承認がなかった場合、または承認したお時間を過ぎた場合にいただく料金です（約款 細則2）。`;
// 日付をまたいだ返却（0:00〜8:59）は翌日として数える
const toMin = (h: string) => { const m = String(h || "").match(/^(\d{1,2}):(\d{2})/); if (!m) return NaN; const v = +m[1] * 60 + +m[2]; return v < 540 ? v + 1440 : v; };
const jstHm = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16);
// 連絡なし（または承認した時刻を過ぎた）お客様への案内（金額はまだ決めない）
const noticeMsg = (myUrl: string, lim = "") =>
  `【HANDYMAN 那覇空港店】返却遅延に関するご請求のご案内\n${lim ? `お約束の${lim}を過ぎておりますが、まだご返却を確認できておりません。\n店舗が承認したお時間を過ぎてのご返却となった場合は` : `ご予約のご返却時間を過ぎておりますが、まだご連絡をいただけておりません。\nご返却の締め切りは、バス見送りが18:30、返却のみ・回収が19:00です。事前のご相談による店舗の承認がないまま、締め切りを過ぎてのご返却となった場合は`}、約款（細則2）にもとづき、次の返却遅延の違約金をいただいております。\n${FEE_TABLE}\nご返却の見込みを、マイページの「少し遅れます」からお知らせください。ご請求となった場合も、マイページの「お支払い」からカードでお支払いいただけます。\n${myUrl}\nお急ぎいただくことで事故などがあってはいけませんので、道中どうぞお気をつけてお戻りくださいませ。`;

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "POST only" }, 405, origin);
  let p: any; try { p = await req.json(); } catch { return json({ error: "bad json" }, 400, origin); }
  const action = String(p.action || "");
  const byCron = !!CRON_SECRET && req.headers.get("x-cron-secret") === CRON_SECRET;

  // ===== cron：未払いの一覧と催促 =====
  if (action === "daily") {
    if (!byCron) return json({ error: "forbidden" }, 403, origin);
    const rows = await sbGet(`mypage_extra_payments?store=eq.nha&kind=eq.late&direction=eq.charge&status=eq.unpaid&square_url=not.is.null&select=id,reservation_id,kind,detail,amount,created_at,square_url&order=created_at.asc&limit=200`);
    if (!rows.length) return json({ ok: true, unpaid: 0 }, 200, origin);
    const now = Date.now(); let reminded = 0; const lines: string[] = [];
    for (const r of rows) {
      const days = Math.floor((now - Date.parse(r.created_at)) / 864e5);
      lines.push(`・${r.kind === "late" ? "返却遅延の違約金" : "追加料金"} ${yen(r.amount)}（${days}日経過）${String(r.detail || "").slice(0, 60)} ${adminUrl(String(r.reservation_id))}`);
      if (r.kind === "late" && days >= 1 && days % 3 === 0 && !p.dry) {
        const rv = await sbGet(`nha_reservations?id=eq.${enc(String(r.reservation_id))}&select=mypage_token&limit=1`);
        const tk = rv[0]?.mypage_token; if (tk && await notifyCustomer(String(r.reservation_id), custMsg(Number(r.amount), String(r.detail || ""), `https://nosh2318.github.io/naha-project/my-nha.html?t=${tk}`, true))) reminded++;
      }
    }
    const text = `【那覇｜お金／未払い・入金】返却遅延の違約金 未払い ${rows.length}件（支払われるまで毎朝お知らせします）\n${lines.join("\n")}\n→ 返却遅延の違約金はお客様に3日おきに自動で催促しています。現金などで受け取った・取り消す場合は、タスクの「⏰遅延」から取り消してください。`;
    if (!p.dry) await slack(text);
    return json({ ok: true, unpaid: rows.length, reminded, text: p.dry ? text : undefined }, 200, origin);
  }
  if (action === "sync") {
    if (!byCron) return json({ error: "forbidden" }, 403, origin);
    const rows = await sbGet(`mypage_extra_payments?store=eq.nha&kind=eq.late&status=eq.paid&select=id,reservation_id,detail,amount,paid_at,square_url,square_order_id&limit=200`);
    let added = 0;
    for (const r of rows) {
      if (!r.square_order_id) continue;
      const ex = await sbGet(`nha_accounting?square_order_id=eq.${enc(String(r.square_order_id))}&select=id&limit=1`); if (ex.length) continue;
      const d = new Date(Date.parse(r.paid_at || new Date().toISOString()) + 9 * 3600e3).toISOString().slice(0, 10);
      const ir = await fetch(`${SB_URL}/rest/v1/nha_accounting`, { method: "POST", headers: { ...actorH("cron:nha-late-fee"), Prefer: "return=minimal" },
        body: JSON.stringify({ id: `late-${r.square_order_id}`, date: d, type: "extra_sales", category: "その他", description: `返却遅延の違約金 ${String(r.detail || "").slice(0, 80)}`, amount: Number(r.amount), pay_method: "決済リンク", resv_no: r.reservation_id, url: r.square_url, paid: true, square_order_id: r.square_order_id, input_by: "自動（返却遅延の違約金）", memo: "", sub_category: "", staff_name: "", user_name: "", payee: "", pay_content: "" }) });
      if (ir.ok) added++; else console.error("[acct]", await ir.text());
    }
    return json({ ok: true, added }, 200, origin);
  }

  // ===== スタッフ操作 =====
  const who = await staffUser(String(p.staff_token || ""));
  if (!who) return json({ error: "スタッフのログインが必要です" }, 401, origin);
  const actor = `staff:${who.email}`;

  if (action === "cancel") {
    const id = String(p.id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "id不正" }, 400, origin);
    const r = await fetch(`${SB_URL}/rest/v1/mypage_extra_payments?id=eq.${enc(id)}&store=eq.nha&kind=eq.late&status=eq.unpaid`, { method: "PATCH", headers: { ...actorH(actor), Prefer: "return=representation" }, body: JSON.stringify({ status: "cancelled", updated_at: new Date().toISOString(), received_by: who.email, received_via: String(p.reason || "取り消し").slice(0, 60) }) });
    const d = r.ok ? await r.json() : []; return d.length ? json({ ok: true }, 200, origin) : json({ error: "未払いの返却遅延の違約金が見つかりません" }, 404, origin);
  }

  const rid = String(p.reservation_id || "").trim();
  if (!rid || rid.length > 60) return json({ error: "予約番号がありません" }, 400, origin);
  const rv = await sbGet(`nha_reservations?id=eq.${enc(rid)}&select=id,name,return_date:end_date,return_time:end_time,return_type,status,mypage_token&limit=1`);
  const r0 = rv[0]; if (!r0) return json({ error: "予約が見つかりません（那覇）" }, 404, origin);
  const existing = await sbGet(`mypage_extra_payments?store=eq.nha&reservation_id=eq.${enc(rid)}&kind=eq.late&status=in.(unpaid,paid,link_failed)&select=id,amount,status,detail,created_at&order=created_at.desc`);
  // 店舗の承認（帰りの「少し遅れます」への返事）
  const nudges = await sbGet(`mypage_nudges?store=eq.nha&reservation_id=eq.${enc(rid)}&kind=eq.late&leg=eq.back&select=id,note,reply,reply_time,reply_at,reply_by,created_at&order=created_at.desc&limit=20`);
  const ok = nudges.find((n) => n.reply === "late_wait");
  const contact = ok ? "approved" : nudges.some((n) => n.reply === "late_ng") ? "ng" : nudges.length ? "pending" : "none";
  const approval = { contact, approved_until: ok ? (ok.reply_time || "") : "", nudges: nudges.slice(0, 5).map((n) => ({ note: n.note, reply: n.reply, reply_time: n.reply_time, created_at: n.created_at })) };
  const myUrl = r0.mypage_token ? `https://nosh2318.github.io/naha-project/my-nha.html?t=${r0.mypage_token}` : "";

  const lim = ok ? String(ok.reply_time || "") : "";
  if (action === "notice") {
    if (contact === "approved" && (!lim || toMin(jstHm()) <= toMin(lim))) return json({ error: `店舗が「${lim ? lim + "まで" : ""}お待ちします」と承認済みです（その時刻までは返却遅延の違約金はかかりません）` }, 409, origin);
    if (!myUrl) return json({ error: "マイページのURLがありません（予約にマイページが無い）" }, 400, origin);
    const sent = await notifyCustomer(rid, noticeMsg(myUrl, contact === "approved" ? lim : ""));
    await slack(`【那覇｜お金／未払い・入金】遅延に関するご請求のご案内を${sent ? "送りました" : "送れませんでした"}（${who.email.replace(/@.*/, "")}・連絡${contact === "none" ? "なし" : contact === "ng" ? "あり／お受けできないと返答" : contact === "approved" ? `あり／${lim}まで承認・その時刻を過ぎた` : "あり／店の返事なし"}）\n返却予定 ${r0.return_date || ""} ${String(r0.return_time || "").slice(0, 5)}\n${adminUrl(rid)}`);
    return sent ? json({ ok: true, sent }, 200, origin) : json({ error: "送れませんでした（LINE・メールとも届け先なし）" }, 502, origin);
  }

  const hm = String(p.hm || "").trim();
  let q: any; try { q = await sbRpc("nha_late_fee_quote", { p_res: rid, p_hm: hm, p_mode: String(p.mode || "") || null }); } catch (e) { return json({ error: String((e as Error).message || e) }, 400, origin); }
  if (action === "quote") return json({ ok: true, quote: q, return_date: r0.return_date, return_time: r0.return_time, return_type: r0.return_type, existing, approval }, 200, origin);

  if (action === "charge") {
    if (contact === "approved" && (!lim || !(toMin(hm) > toMin(lim)))) return json({ error: `店舗が「${lim ? lim + "まで" : ""}お待ちします」と承認しているため、${lim ? "その時刻までの返却には" : ""}返却遅延の違約金はかかりません` }, 409, origin);
    if (contact === "pending" && !p.no_approval) return json({ error: "お客様から遅れの連絡があります。店舗が承認していないことを確かめて、チェックを入れてください" }, 409, origin);
    if (existing.some((x) => x.status === "unpaid" || x.status === "link_failed")) return json({ error: "この予約には、まだ支払われていない返却遅延の違約金があります（先に取り消してください）" }, 409, origin);
    const parking = Math.max(0, Math.min(50000, Math.round(Number(p.parking || 0)) || 0));
    const base = p.amount != null && p.amount !== "" ? Math.max(0, Math.min(200000, Math.round(Number(p.amount)) || 0)) : Number(q.amount || 0);
    if (!q.priced && (p.amount == null || p.amount === "")) return json({ error: "1日分の料金を自動で出せませんでした。金額を入れてください" }, 400, origin);
    const total = base + parking;
    if (total <= 0) return json({ error: "請求する金額がありません（締め切りまでの返却は0円です）" }, 400, origin);
    const det = `返却遅延の違約金（${q.mode === "BDB" ? "バス見送り" : "返却のみ・回収"}・返却 ${hm}・${q.band}）${yen(base)}${parking ? `＋駐車料金 ${yen(parking)}` : ""}`;
    const lk = await squareLink(String(r0.name || ""), total, rid);
    const ins = await fetch(`${SB_URL}/rest/v1/mypage_extra_payments`, { method: "POST", headers: { ...actorH(actor), Prefer: "return=representation" },
      body: JSON.stringify({ reservation_id: rid, store: "nha", change_id: null, kind: "late", detail: det, amount: total, direction: "charge", square_order_id: lk?.orderId || null, square_url: lk?.url || null, status: lk ? "unpaid" : "link_failed", received_by: who.email, received_via: String(p.note || "").slice(0, 200) || null }) });
    if (!ins.ok) return json({ error: "記録できませんでした：" + (await ins.text()).slice(0, 200) }, 500, origin);
    const row = (await ins.json())[0];
    if (!lk) { await slack(`【那覇｜お金／決済リンク】⚠️ 返却遅延の違約金の支払いリンクを作れませんでした ${yen(total)}\n${det}\n${adminUrl(rid)}`); return json({ error: "Squareの支払いリンクを作れませんでした（記録は残しました・Slackに通知）", row }, 502, origin); }
    const sent = myUrl ? await notifyCustomer(rid, custMsg(total, det, myUrl)) : false;
    await slack(`【那覇｜お金／未払い・入金】返却遅延の違約金を請求しました ${yen(total)}（${who.email.replace(/@.*/, "")}）（連絡${contact === "none" ? "なし" : contact === "ng" ? "あり／お受けできないと返答" : contact === "approved" ? `あり／${lim}まで承認・それを過ぎて返却` : "あり／店の承認なしとスタッフが確認"}）\n${det}${p.note ? "\nメモ：" + String(p.note).slice(0, 100) : ""}\nお客様への案内：${sent ? "送信済み（LINEまたはメール）" : "送れませんでした（マイページには表示中）"}\n${adminUrl(rid)}`);
    return json({ ok: true, row, url: lk.url, sent }, 200, origin);
  }
  return json({ error: "action不正" }, 400, origin);
});
