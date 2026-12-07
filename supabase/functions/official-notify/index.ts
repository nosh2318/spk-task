// ============================================================
// official-notify : HANDYMAN公式サイト(rent-handyman.com) 札幌/那覇 予約の 各種メール通知
// 2026-08-27 / omni  （KEYDROPと同じ通知セット・タイミングを ota=HANDYMAN(公式) の予約にメールで送る・HANDYMANブランド）
// 確定メールは official-pay が即時送信済 → ここは "その後" の通知：
//   場所リマインド(3日前10時/場所未設定)・前日(18時)・返却前日(17時)・傷チェック(出発当日8時)・返却日(9時〜)・御礼(返却翌日10時)
// 毎時cronで全トリガーを評価（JST時刻ゲート）。重複は {store}_line_sends(action=mail_*)で防止。
// 送信=Resend(FROM=HANDYMAN RENTCAR <reserve@rent-handyman.com>)。全メールにマイページURLを封入（傷チェックはマイページに出る）。
// verify_jwt OFF・x-cron-secret 認証。
// 2026-11-08 全店点検の修正：
//   ① LINEをつないだ人には、同じ時期にLINEで届く案内（前日・返却日・傷チェック・御礼・札幌の場所未設定）のメールを送らない（2通防止）
//   ② 初動/確定メール：マイページを先頭に出す。廃止済みの「受付フォーム」の記載を消す（LINEの案内は残す）
//   ③ 「ご不明点はお問い合わせください」「ご返信いただくと担当に届きます」を外し、マイページへ誘導
// 2026-11-09 楽天でLINEもメールもない人は、同じ通知を楽天の画面から送る（rax_outbox → Mac mini）。
// 2026-11-09 出発前は1日1通：3日前・2日前＝足りない物の一覧（足りない人だけ）、前日＝一覧か短い1通（全店統一 3/2/1・高松と同じ形）。
// 2026-11-09 開封の計測：全メールにHTML版（開封の印＋リンク計測 mail-track）を付ける。本文・送る条件は変えない。確定メールも送信記録(mail_confirm)を残す。
// ============================================================
// ★BTプロジェクトにデプロイ（RESEND_API_KEYがrent-handyman.comを送れるのはBT側だけ）。
//   那覇/札幌の予約(reservations/nha_reservations)はMAINにあるので MAIN_SERVICE でクロスDB読み書き。
const SB_URL = "https://ckrxttbnawkclshczsia.supabase.co"; // MAIN（予約・送信ログ）
const SB_KEY = Deno.env.get("MAIN_SERVICE")!;              // MAINのservice_role
const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") || "";   // BT側＝rent-handyman.com認可済
const MAIL_FROM = Deno.env.get("INQUIRY_FROM") || "HANDYMAN RENTCAR <reserve@rent-handyman.com>";
const MAIL_REPLY = "reserve@rent-handyman.com";
// 2026-10-28 新サイト(hdm-rentacar.jp)予約＝site=hdm2 は新ドメインから送る（ota=HANDYMANのまま区別）
const MAIL_FROM_HDM2 = "HANDYMAN RENTCAR <reserve@hdm-rentacar.jp>";
const MAIL_REPLY_HDM2 = "reserve@hdm-rentacar.jp";
const replyOf = (site?: string) => site === "hdm2" ? MAIL_REPLY_HDM2 : MAIL_REPLY;
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json" };

const STORES = [
  { store: "spk", resv: "reservations", sends: "spk_line_sends", shop: "札幌デリバリー専門店",
    dCol: "lend_date", rCol: "return_date", mypage: "https://nosh2318.github.io/spk-task/my.html?t=",
    lineForm: "https://line.me/R/ti/p/%40730kyhwl" },
  { store: "nha", resv: "nha_reservations", sends: "nha_line_sends", shop: "那覇空港店",
    dCol: "start_date", rCol: "end_date", mypage: "https://nosh2318.github.io/naha-project/my-nha.html?t=",
    lineForm: "https://line.me/R/ti/p/%40466dbckq" },
];

async function sbGet(t: string, q: string): Promise<any[]> {
  const r = await fetch(`${SB_URL}/rest/v1/${t}?${q}`, { headers: H });
  if (!r.ok) { console.error(`GET ${t}`, await r.text()); return []; }
  return await r.json();
}
async function sbPost(t: string, b: unknown): Promise<boolean> {
  const r = await fetch(`${SB_URL}/rest/v1/${t}`, { method: "POST", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify(b) });
  if (!r.ok) console.error(`POST ${t}`, await r.text());
  return r.ok;
}
async function sbPatch(t: string, q: string, b: unknown): Promise<void> {
  const r = await fetch(`${SB_URL}/rest/v1/${t}?${q}`, { method: "PATCH", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify(b) });
  if (!r.ok) console.error(`PATCH ${t}`, await r.text());
}
// ===== 出発前の「足りない物」（2026-11-09 nosh「全店統一 3/2/1」） =====
//   3日前・2日前＝足りない物がある人にだけ一覧を1通／前日＝一覧、なければ短い1通（高松 hdm-tkm-enqueue と同じ形）。
//   旧：免許証の催促(license-reminder-cron)・場所の催促(mypage_place/mail_place)・前日案内 → この1通にまとめた。
//   見方は新マイページの「必須」と同じ（免許証・時間・お届け場所/到着便・回収場所・人数・お支払い）。帰りの便は催促しない。
const arrOk = (v: any) => { const p = String(v || "").replace(/／/g, "/").split("/").map((x) => x.trim()); return p.length > 1 ? /[A-Za-z]{2,3}\s*\d{1,4}|\d[A-Za-z]\d{3,4}/.test(p[0]) : p[0].length > 1; };
async function prepMissing(store: string, r: any): Promise<string[]> {
  const id = encodeURIComponent(String(r.id));
  let e: any = {};
  try {
    const x = await fetch(`${SB_URL}/rest/v1/rpc/${store}_res_effective`, { method: "POST", headers: H, body: JSON.stringify({ p_res: String(r.id) }) });
    if (x.ok) e = (await x.json()) || {};
  } catch { /* 予約の値で見る */ }
  const [lic, info, pay] = await Promise.all([
    sbGet("license_uploads", `store=eq.${store}&reservation_id=eq.${id}&select=cnt`),
    sbGet("mypage_info", `store=eq.${store}&reservation_id=eq.${id}&select=people,flight_out`),
    sbGet(store === "nha" ? "nha_jalan_payments" : "jalan_payments", `reservation_id=eq.${id}&select=status${store === "nha" ? ",local_paid_at" : ""}`),
  ]);
  const I = info[0] || {};
  const vt = String(r.visit_type || ""), rt = String(r.return_type || "");
  const del = store !== "nha" || !/^(PUB|PU\(バス\)|airport|PU|来店)$/.test(vt);
  const col = store !== "nha" || !/^(BDB|BD\(バス\)|BD|返却)$/.test(rt);
  const has = (v: any) => String(v || "").trim().length > 1;
  const m: string[] = [];
  if (!lic.some((x: any) => Number(x.cnt) > 0)) m.push("運転する方の免許証");
  if (!/\d{1,2}:\d{2}/.test(String(e.lend_time || r.lend_time || r.start_time || ""))) m.push(del ? "お届けの時間" : /PUB/.test(vt) ? "お迎えの時間" : "受け取りの時間");
  if (del) { if (!has(e.del_place) && !has(r.del_place)) m.push("お届け場所"); }
  // 2026-11-09 便欄が「行き / 帰り」のとき、行きが便名でなければ（例「出発便: / ご確認の程を…」）到着便は未登録
  else if (vt !== "来店" && !arrOk(r.del_flight)) m.push("到着便");
  if (col && !has(e.col_place) && !has(r.col_place)) m.push("回収場所");
  if (!(Number(I.people || r.people || 0) > 0)) m.push("ご利用人数");
  // 帰りの便は催促しない（2026-11-09 nosh「帰りの便は予約に必須ではない。来る便がわからない時だけ確認」）
  if (pay.some((p: any) => ["link_created", "email_sent", "reminded"].includes(String(p.status)) && !p.local_paid_at)) m.push("事前決済のお支払い");
  return m;
}
// ===== 楽天の画面から送る（2026-11-09 nosh「楽天でLINEもメールもない人には、通知もその他の連絡も楽天経由で出す」） =====
//   楽天の予約はメール・電話がこちらに来ない。LINEもメール登録もない人への通知は main の rax_outbox に積み、
//   Mac mini（rax_line_mail.py）が楽天RAXの「予約者へメール送信」から送る。dkey が同じものは二度積まない。
const RAX_URL = "https://ckrxttbnawkclshczsia.supabase.co";
async function raxQueue(key: string, o: { store: string; resv_no: string; kind: string; subject: string; body: string; dkey?: string | null }): Promise<boolean> {
  if (!key) { console.log("[rax] no main key"); return false; }
  try {
    const r = await fetch(`${RAX_URL}/rest/v1/rax_outbox?on_conflict=dkey`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json", Prefer: "return=minimal,resolution=ignore-duplicates" },
      body: JSON.stringify({ store: o.store, resv_no: o.resv_no, kind: o.kind, subject: o.subject, body: o.body, dkey: o.dkey || null }),
    });
    if (!r.ok) console.error("[rax]", r.status, await r.text());
    return r.ok;
  } catch (e) { console.error("[rax]", String(e)); return false; }
}
const SQUARE_TOKEN = Deno.env.get("SQUARE_ACCESS_TOKEN") || "";
const SQUARE_LOCATION = Deno.env.get("SQUARE_LOCATION_ID") || "L8N7J9RKPN3WH";
// じゃらん事前決済のSquare決済リンク生成。★reference_idは付けない＝payment-webhookはsquare_order_idで突合しDB paid化(KEYDROP経路と衝突させない)。
async function createSquareLink(name: string, amountYen: number, note: string): Promise<{ url: string; orderId: string } | null> {
  if (!SQUARE_TOKEN || !(amountYen > 0)) return null;
  try {
    const r = await fetch("https://connect.squareup.com/v2/online-checkout/payment-links", {
      method: "POST",
      headers: { Authorization: `Bearer ${SQUARE_TOKEN}`, "Content-Type": "application/json", "Square-Version": "2024-01-18" },
      body: JSON.stringify({
        idempotency_key: crypto.randomUUID(),
        quick_pay: { name, price_money: { amount: Math.round(amountYen), currency: "JPY" }, location_id: SQUARE_LOCATION },
        payment_note: note,
      }),
    });
    const d = await r.json();
    if (!r.ok || !d.payment_link) { console.error("[square] link fail", r.status, JSON.stringify(d).slice(0, 300)); return null; }
    return { url: d.payment_link.url, orderId: d.payment_link.order_id };
  } catch (e) { console.error("[square]", e); return null; }
}
// ===== 2026-11-09 開封の計測（mail-track）：本文はそのまま、同じ内容のHTML版に「開封の印」と「リンクの計測」を付ける =====
const TRK = "https://ckrxttbnawkclshczsia.supabase.co/functions/v1/mail-track";
const midOf = (store: string, kind: string, resv: string) => btoa(unescape(encodeURIComponent(`${store}|${kind}|${resv}`))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function htmlOf(text: string, mid: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const body = esc(text).replace(/https:\/\/[^\s<>"）」、。]+/g, (u) => {
    const raw = u.replace(/&amp;/g, "&");
    return `<a href="${TRK}?c=${mid}&amp;u=${encodeURIComponent(raw)}" style="color:#0a58c2">${u}</a>`;
  }).replace(/\n/g, "<br>");
  return `<div style="font-family:-apple-system,'Hiragino Sans',sans-serif;font-size:15px;line-height:1.7;color:#111">${body}</div><img src="${TRK}?o=${mid}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">`;
}
async function sendMail(to: string, subject: string, body: string, site = "", mid = ""): Promise<boolean> {
  if (!RESEND_KEY || !to) return false;
  try {
    const r = await fetch("https://api.resend.com/emails", { method: "POST",
      headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: site === "hdm2" ? MAIL_FROM_HDM2 : MAIL_FROM, to: [to], reply_to: replyOf(site), subject, text: body, ...(mid ? { html: htmlOf(body, mid) } : {}) }) });
    return r.ok;
  } catch (_) { return false; }
}
const validMail = (m: string) => !!(m && m.indexOf("@") > 0 && !/^ota.*@rent-handyman/i.test(m) && !/^noreply/i.test(m));
// 2026-11-08 「ご返信いただくと担当に届きます」は外す（変更・確認はマイページだけ）
const foot0 = (shop: string, _site = "") => `\n\n※ご予約の確認・変更はマイページからお願いいたします。\nHANDYMAN RENTCAR ${shop}`;
// オプション表記（シート等は個数まで）・補償プラン名（顧客向け・必須セット）
const _optN = (v: any) => { if (v === true) return 1; const x = Number(v); return isNaN(x) ? 0 : x; };
function optLine(r: any): string {
  const p: string[] = [];
  if (_optN(r.opt_c) > 0) p.push(`チャイルドシート×${_optN(r.opt_c)}`);
  if (_optN(r.opt_j) > 0) p.push(`ジュニアシート×${_optN(r.opt_j)}`);
  if (_optN(r.opt_b) > 0) p.push(`ベビーシート×${_optN(r.opt_b)}`);
  if (_optN(r.opt_usb) > 0) p.push(`USB×${_optN(r.opt_usb)}`);
  return p.length ? p.join(" / ") : "なし";
}
function insName(v: any): string {
  const s = String(v || "");
  if (/フル|NOC|安心/.test(s)) return "安心ワイドパック（免責補償＋NOC補償）";
  if (/免責|CDW/.test(s)) return "免責補償つき";
  return "基本補償"; // INS_LABELS_1030 予約画面と同じ名前
}
// 2026-10-30 受け取り/返却方法（那覇は送迎バス・来店あり。札幌は全件お届け）。DEL/未設定は従来どおりお届け扱い。
function legOut(store: string, r: any): { del: boolean; label: string } {
  if (store !== "nha") return { del: true, label: "" };
  const v = String(r.visit_type || "");
  if (/^(PUB|PU\(バス\)|airport)$/.test(v)) return { del: false, label: "店舗でお受け渡し（那覇空港 11-B のりばから無料送迎バスで店舗へ・お車の受け渡しは空港ではなく店舗）" }; // HANDOVER_1031
  if (v === "PU") return { del: false, label: "店舗でお受け渡し（那覇空港・駅でお迎えし店舗へご案内・お車の受け渡しは店舗）" };
  if (v === "来店") return { del: false, label: "ご来店（送迎なし・お客様ご自身で店舗へお越しください／那覇空港店）" };
  return { del: true, label: "" };
}
function legIn(store: string, r: any): { del: boolean; label: string } {
  if (store !== "nha") return { del: true, label: "" };
  const v = String(r.return_type || "");
  if (/^(BDB|BD\(バス\))$/.test(v)) return { del: false, label: "店舗でご返却（ご返却後、無料送迎バスで那覇空港へ）" };
  if (v === "BD") return { del: false, label: "店舗でご返却（ご返却後、那覇空港・駅までお送り）" };
  if (v === "返却") return { del: false, label: "店舗へご返却（送迎なし・お客様ご自身で店舗へ／那覇空港店）" };
  return { del: true, label: "" };
}
// 初動メール(welcome)本文
// 2026-11-08 nosh：楽天と同じ形にそろえる（3店共通）＝「マイページとは」「まずお願いしたいこと」「大事なこと」＋LINEは連絡用に残す。
//   予約内容は予約サイトの完了メールに任せ、ここはマイページの訴求だけ（nosh「予約詳細とマイページ訴求」の2通）。
//   「公式LINEに必ず登録」はやめる（マイページが唯一の窓口・LINEは任意の連絡手段）。
const OTA_NAME: Record<string, string> = { J: "じゃらん", S: "スカイチケット", O: "エアトリ", RC: "レンタカードットコム", G: "GoGoOut" };
function buildWelcome(r: any, url: string, S: any, payUrl?: string, payAmt?: number): { s: string; b: string } {
  const ota = String(r.ota || "");
  const isHP = ota === "HP" || ota === "HANDYMAN";
  const site = OTA_NAME[ota] || "";
  const lo = legOut(S.store, r), li = legIn(S.store, r);
  const shuttle = !lo.del || !li.del; // 那覇の送迎・来店
  const pay = (payUrl && payUrl.indexOf("http") === 0)
    ? `■事前決済のお願い（じゃらん）\nお支払い金額：¥${Number(payAmt || 0).toLocaleString()}\nご出発3日前19:00までに、下記またはマイページからお支払いください。\n${payUrl}\n\n`
    : "";
  const b = `${r.name || "お客様"} 様（${site ? site + "でのご予約 " : "予約番号 "}${r.id}）\n\n` +
    `HANDYMAN ${S.shop}です。ご予約ありがとうございます。\n\n` +
    `■マイページとは\nお客様のご予約専用のページです。ご予約から返却まで、必要なことはすべてここに出ます。\n` +
    `・今の状態と、次にしていただくこと\n` +
    (shuttle ? `・空港送迎の乗り場・時間（当日は送迎車の出発・到着がここに出ます）\n` : "") +
    (lo.del || li.del ? `・デリバリーのお届け・回収の時間と場所\n` : "") +
    `・時間・場所・オプションの変更、キャンセル（締切もここに出ます）\n` +
    `・スタッフへのご連絡（チャット）\n` +
    (isHP ? `・お支払いの状況（ご予約時にお支払い済みです）\n` : `・お支払いの状況（お支払いが必要な場合は、ここからお支払いいただけます）\n`) +
    `\n▼マイページ\n${url}\n\n` +
    pay +
    `■まずお願いしたいこと\n1. 運転する方の免許証・ご利用人数などの登録\n　足りない項目はマイページの「必須」に出ます。\n2. ホーム画面に保存\n　返却まで、すぐに開けます。\n通知はこのメールアドレスに届きます。\n\n` +
    `■大事なこと\n・ご予約の変更は、${site ? site + "ではなく" : ""}マイページからだけ受け付けます。\n・当日は運転する方の免許証をお持ちください。\n\n` +
    `LINEでもご連絡いただけます\n${S.lineForm}\n\nHANDYMAN ${S.shop}`;
  return { s: `【HANDYMAN ${S.shop}】ご予約ありがとうございます／マイページのご案内`, b };
}
// 初動メール対象OTA（楽天=アドレス取得不可→スタッフが楽天管理画面から手動）。
//   HP=rent-handyman.jp直販(GAS取込・那覇/札幌)＝.com初動メールに移行するので対象に含める。
//   HANDYMAN=rent-handyman.com直販(HDMS/HDMN・official-pay確定メール.com済)＝除外(2重防止)。KEYDROPも各自confirm。高松は別ブランド網。
const WELCOME_OTA = new Set(["J", "S", "O", "RC", "G", "HP"]);
// 2026-11-08 LINEで同じ時期の案内が届く通知（LINEをつないだ人にはメールを送らない）
//   前日=mypage_daybefore / 返却日=mypage_returnday(札幌)・mypage_returnday(那覇) / 傷チェック=damage_check / 御礼=thanks / 場所未設定=mypage_place(札幌のみ)
const LINE_TWIN: Record<string, string[]> = {
  mail_daybefore: ["spk", "nha"], mail_prep_d3: ["spk", "nha"], mail_prep_d2: ["spk", "nha"], mail_returnday: ["spk", "nha"], mail_damage: ["spk", "nha"], mail_thanks: ["spk", "nha"], mail_place: ["spk"],
};

Deno.serve(async (req) => {
  const sec = req.headers.get("x-cron-secret") || "";
  let p: any = {}; try { p = await req.json(); } catch { /* */ }
  if (!CRON_SECRET || sec !== CRON_SECRET) {
    if (!p.test) return new Response("forbidden", { status: 403 });
    return new Response(JSON.stringify({ ok: true, test: true }), { headers: { "content-type": "application/json" } });
  }
  // ★確定メール中継：official-pay(MAIN・MAIN Resendはrent-handyman.com不可)から呼ばれ、BTキーで確定メールを送る
  if (p.confirm) {
    const st = p.store === "nha" ? STORES[1] : STORES[0];
    const rid = String(p.reservationId || "");
    const sel = st.store === "nha"
      ? "id,name,mail,vehicle:vehicle_class,lend_date:start_date,lend_time:start_time,return_date:end_date,return_time:end_time,del_place,col_place,insurance,opt_c,opt_j,opt_b,opt_usb,mypage_token,price,site,visit_type,return_type"
      : "id,name,mail,vehicle,lend_date,lend_time,return_date,return_time,del_place,col_place,insurance,opt_c,opt_j,opt_b,opt_usb,mypage_token,price,site";
    const rv = (await sbGet(st.resv, `id=eq.${encodeURIComponent(rid)}&select=${sel}`))[0];
    if (!rv || !validMail(rv.mail)) return new Response(JSON.stringify({ ok: false, error: "no reservation/mail" }), { headers: { "content-type": "application/json" } });
    const csite = (p.site === "hdm2" || rv.site === "hdm2") ? "hdm2" : "";
    const url = st.mypage + encodeURIComponent(rv.mypage_token || "");
    const lo = legOut(st.store, rv), li = legIn(st.store, rv);
    const placeLines = (lo.del ? `【お届け場所】${rv.del_place || "（マイページでご登録ください）"}\n` : `【お受け取り】${lo.label}\n`) +
      (li.del ? `【回収場所】${rv.col_place ? rv.col_place : (rv.del_place ? "お届け場所と同じ" : "（マイページでご登録ください）")}\n` : `【ご返却方法】${li.label}\n`);
    const mpNote = (lo.del || li.del) ? "ご予約内容の確認・お届け場所/時間のご連絡・免許証のご登録・変更/キャンセルのご依頼など" : "ご予約内容の確認・お時間のご連絡・免許証のご登録・変更/キャンセルのご依頼など";
    // 2026-11-08 マイページを先頭に。受付フォームの記載を削除（LINEの案内は残す）
    // 2026-11-09 新マイページ切替：LINEは「おすすめ」でなく任意の受け取り手段に（主役はマイページ）
    const body = `${rv.name || "お客様"} 様\n\nこの度はHANDYMAN RENTCAR ${st.shop}をご利用いただきありがとうございます。\nご予約・お支払いが確定いたしましたのでお知らせします。\n\n` +
      `━━━━━━━━━━━━━━━━━━\n■ マイページ（${mpNote}）\n${url}\n━━━━━━━━━━━━━━━━━━\n\n` +
      `──────────\n【予約番号】${rv.id}\n【車両クラス】${rv.vehicle || ""}\n【ご出発】${rv.lend_date || ""} ${rv.lend_time || ""}\n【ご返却】${rv.return_date || ""} ${rv.return_time || ""}\n` +
      placeLines + `【オプション】${optLine(rv)}\n【補償プラン】${insName(rv.insurance)}\n【お支払い金額】¥${Number(rv.price || 0).toLocaleString()}（決済済み）\n──────────\n\n` +
      `お知らせはこのメールアドレスに届きます。LINEでも受け取れます（任意）\n${st.lineForm}${foot0(st.shop, csite)}`;
    const ok = await sendMail(rv.mail, `【HANDYMAN RENTCAR ${st.shop}】ご予約が確定しました`, body, csite, midOf(st.store, "mail_confirm", String(rv.id)));
    if (ok) await sbPost(st.sends, { resv_no: rv.id, action: "mail_confirm", status: "mailed", message: "official-pay confirm" }); // 2026-11-09 開封率の分母
    return new Response(JSON.stringify({ ok }), { headers: { "content-type": "application/json" } });
  }

  const DRY = p.dry === true;             // 検証：送信・記録せず候補だけ返す
  const FORCE_HH = (typeof p.hh === "number") ? p.hh : null; // 検証：時刻ゲートを任意時刻で
  const jst = new Date(Date.now() + 9 * 3600 * 1000);
  const today = jst.toISOString().slice(0, 10);
  const hh = FORCE_HH != null ? FORCE_HH : jst.getUTCHours();
  const dstr = (offDays: number) => new Date(jst.getTime() + offDays * 86400000).toISOString().slice(0, 10);
  const foot = (shop: string, site = "") => foot0(shop, site);

  // 各トリガー：条件が満たされる日付だけ対象を引く（毎時cron・時刻ゲート）
  // {action, dateField目標(相対), hourGate, subject/body生成}
  type Trig = { action: string; targetDate: string; hourGate: (h: number) => boolean; needPlaceEmpty?: boolean; prep?: number; onReturn?: boolean; otaIn?: string[]; build: (r: any, url: string, shop: string) => { s: string; b: string } };
  const trigs: Trig[] = [
    // ★2026-11-09 出発前は1日1通（3日前・2日前＝足りない人だけ／前日＝全員）。旧 mail_place(3日前・場所)と前日案内をまとめた（action名 mail_daybefore は前日のまま）。
    ...[3, 2, 1].map((n): Trig => ({ action: n === 1 ? "mail_daybefore" : `mail_prep_d${n}`, targetDate: dstr(n), hourGate: (h) => h === (n === 1 ? 18 : 10), prep: n, /* 前日は今までどおり18時、3日前・2日前は10時 */ otaIn: ["HANDYMAN", "J", "S", "O", "RC", "G", "HP", "R"],
      build: (r, url, shop) => {
        const miss: string[] = r.__miss || [];
        const when = n === 1 ? "明日" : `あと${n}日`;
        if (!miss.length) return { s: `【HANDYMAN ${shop}】明日はご出発日です（予約番号 ${r.id}）`,
          b: `${r.name || "お客様"} 様\n\n明日 ${r.__d} はご出発日です。ご準備はすべて整っています。${r.__del ? "" : `\nお受け取り：${r.__olabel}`}\n当日の流れはマイページでご確認ください。\n\n▼ マイページ\n${url}${foot(shop, r.site)}` };
        return { s: `【HANDYMAN ${shop}】ご出発まで${when}：ご登録をお願いします（予約番号 ${r.id}）`,
          b: `${r.name || "お客様"} 様\n\nご出発は ${r.__d}（${when}）です。\nまだ登録されていないものがあります。マイページからご登録ください。\n\n${miss.map((x) => "・" + x).join("\n")}\n\n▼ マイページ\n${url}${foot(shop, r.site)}` };
      } })),
    { action: "mail_returnbefore", targetDate: dstr(1), hourGate: (h) => h === 17, onReturn: true, otaIn: ["HANDYMAN", "J", "S", "O", "RC", "G", "HP", "R"],
      build: (r, url, shop) => ({ s: `【HANDYMAN ${shop}】明日はご返却日です（予約番号 ${r.id}）`,
        b: `${r.name || "お客様"} 様\n\n明日 ${r.__r} はご返却日です。ご返却場所・お時間をご確認ください。\n\n▼ マイページ\n${url}${foot(shop, r.site)}` }) },
    { action: "mail_damage", targetDate: today, hourGate: (h) => h >= 8, otaIn: ["HANDYMAN", "J", "S", "O", "RC", "G", "HP", "R"], // 出発当日8時以降
      build: (r, url, shop) => ({ s: `【HANDYMAN ${shop}】ご出発前 車両の状態チェックのお願い（予約番号 ${r.id}）`,
        b: `${r.name || "お客様"} 様\n\n本日はご出発日です。トラブル防止のため、ご出発前に車両の状態チェック（傷の確認）をお願いいたします。マイページよりご確認いただけます。\n\n▼ マイページ（車両の状態チェック）\n${url}${foot(shop, r.site)}` }) },
    { action: "mail_returnday", targetDate: today, hourGate: (h) => h >= 9, onReturn: true, otaIn: ["HANDYMAN", "J", "S", "O", "RC", "G", "HP", "R"],
      build: (r, url, shop) => ({ s: `【HANDYMAN ${shop}】本日はご返却日です（予約番号 ${r.id}）`,
        b: `${r.name || "お客様"} 様\n\n本日 ${r.__r} はご返却日です。ご返却場所・お時間はマイページでご確認ください。\n\n▼ マイページ\n${url}${foot(shop, r.site)}` }) },
    { action: "mail_thanks", targetDate: dstr(-1), hourGate: (h) => h === 10, onReturn: true, otaIn: ["HANDYMAN", "J", "S", "O", "RC", "G", "HP", "R"],
      build: (r, url, shop) => ({ s: `【HANDYMAN ${shop}】ご利用ありがとうございました（予約番号 ${r.id}）`,
        b: `${r.name || "お客様"} 様\n\nこの度はHANDYMAN RENTCAR ${shop}をご利用いただき誠にありがとうございました。またのご利用を心よりお待ちしております。\n\nHANDYMAN RENTCAR ${shop}` }) },
  ];

  let enq = 0, cand = 0, lineSkip = 0;
  for (const S of STORES) {
    // ★2026-10-07: キャンセル申請中(mypage_changes field=cancel status=requested)はリマインド対象外。
    //   予約statusは担当承認まで confirmed のままなので、status除外だけでは申請中に飛ぶ穴があった。
    const pcRows = await sbGet("mypage_changes", `store=eq.${S.store}&field=eq.cancel&status=eq.requested&select=reservation_id`);
    const pendingCancel = new Set((pcRows || []).map((x: any) => String(x.reservation_id)));
    for (const t of trigs) {
      if (!t.hourGate(hh)) continue;
      const col = t.onReturn ? S.rCol : S.dCol;
      const otaClause = t.otaIn ? `ota=in.(${t.otaIn.join(",")})` : "ota=eq.HANDYMAN";
      const rows = await sbGet(S.resv, `${otaClause}&${col}=eq.${t.targetDate}&status=not.in.(%22キャンセル%22,cancelled,cancel)&select=id,name,mail,ota,${S.dCol},${S.rCol},del_place,col_place,people,${S.store === "nha" ? "start_time,del_flight" : "lend_time"},mypage_token,site,visit_type,return_type`);
      for (const r of rows) {
        // 2026-11-09 楽天でメールがない人は、LINEをつないでいなければ楽天の画面から送る（rax_outbox）
        r.__rax = false;
        if (!validMail(r.mail)) {
          if (String(r.ota || "") !== "R") continue;
          const lk0 = await sbGet(`${S.store}_line_links`, `resv_no=eq.${encodeURIComponent(r.id)}&line_user_id=not.is.null&select=resv_no&limit=1`);
          if (lk0[0]) continue; // LINEで届く
          r.__rax = true;
        }
        if (pendingCancel.has(String(r.id))) continue; // ★キャンセル申請中→リマインド送らない
        if (t.needPlaceEmpty && String(r.del_place || "").trim()) continue; // 場所登録済みは場所リマインド不要
        const _lo = legOut(S.store, r);
        if (t.needPlaceEmpty && !_lo.del) continue; // 2026-10-30 送迎バス・来店などお届けでない予約には「お届け場所のご登録」を送らない
        r.__del = _lo.del; r.__olabel = _lo.label;
        cand++;
        // 重複防止：{store}_line_sends に同action+予約が無いか
        const done = await sbGet(S.sends, `resv_no=eq.${encodeURIComponent(r.id)}&action=eq.${t.action}&select=resv_no&limit=1`);
        if (done[0]) continue;
        // ★2026-12-07 nosh「御礼ボタンで送った方には翌日の御礼を送らない」：口コミのお願い（review_req）を送った予約には翌日の御礼メールを送らない。
        //   確かめられなかった時も送らない（誤送信防止＝1通欠けても2通届くよりよい）
        if (t.action === "mail_thanks") {
          const rq = await fetch(`${SB_URL}/rest/v1/${S.sends}?resv_no=eq.${encodeURIComponent(r.id)}&action=eq.review_req&status=in.(sent,mailed,rax)&select=resv_no&limit=1`, { headers: H });
          if (!rq.ok) { console.error("review_req check failed", r.id, rq.status); continue; }
          if (((await rq.json()) as any[])[0]) continue;
        }
        // 2026-11-08 LINEをつないだ人には、LINEで同じ時期に届く案内のメールを送らない（2通防止）
        if ((LINE_TWIN[t.action] || []).includes(S.store)) {
          const lk = await sbGet(`${S.store}_line_links`, `resv_no=eq.${encodeURIComponent(r.id)}&line_user_id=not.is.null&select=resv_no&limit=1`);
          if (lk[0]) { lineSkip++; continue; }
        }
        r.__d = r[S.dCol]; r.__r = r[S.rCol];
        if (t.prep) { r.__miss = await prepMissing(S.store, r); if (t.prep > 1 && !r.__miss.length) continue; } // 3日前・2日前は足りない人だけ
        const url = S.mypage + encodeURIComponent(r.mypage_token || "");
        const m = t.build(r, url, S.shop);
        if (DRY) { enq++; console.log(`[dry] ${S.store} ${t.action} ${r.id} → ${r.__rax ? "楽天の画面" : r.mail}`); continue; }
        if (r.__rax) {
          const qok = await raxQueue(SB_KEY, { store: S.store, resv_no: String(r.id), kind: t.action, subject: m.s, body: m.b, dkey: `${S.store}|${r.id}|${t.action}` });
          if (qok) { await sbPost(S.sends, { resv_no: r.id, action: t.action, status: "rax", message: "official-notify→楽天" }); enq++; }
          continue;
        }
        const ok = await sendMail(r.mail, m.s, m.b, r.site, midOf(S.store, t.action, String(r.id)));
        if (ok) { await sbPost(S.sends, { resv_no: r.id, action: t.action, status: "mailed", message: "official-notify" }); enq++; }
      }
    }
  }
  // ===== 初動メール(welcome) =====
  // 那覇/札幌のOTA予約(J/S/O/RC/G)で「当社の初動メール未送信」の穴を埋める。楽天=対象外(スタッフ手動)。
  // 安全: welcome:true 明示時のみ動作(cron本体は無指定=無動作)。新規のみ=既定95分窓、backfillは welcomeSinceDate 指定。
  let wcand = 0, wsent = 0;
  const previews: any[] = [];
  if (p.welcome === true) {
    const sinceIso = p.welcomeSinceDate
      ? new Date(String(p.welcomeSinceDate) + "T00:00:00Z").toISOString()
      : new Date(Date.now() - 7 * 86400 * 1000).toISOString(); // 7日ルックバック＝1回逃しても次cronで再送(dedupで1通保証)
    for (const S of STORES) {
      if (Array.isArray(p.welcomeStores) && !p.welcomeStores.includes(S.store)) continue; // 段階投入(札幌先行/那覇最後)
      const sel = S.store === "nha"
        ? "id,name,mail,vehicle:vehicle_class,lend_date:start_date,lend_time:start_time,return_date:end_date,return_time:end_time,mypage_token,ota,price,opt_c,opt_j,opt_b,opt_usb,insurance,created_at,visit_type,return_type"
        : "id,name,mail,vehicle,lend_date,lend_time,return_date,return_time,mypage_token,ota,price,opt_c,opt_j,opt_b,opt_usb,insurance,created_at";
      const rows = await sbGet(S.resv, `created_at=gte.${sinceIso}&${S.dCol}=gte.${today}&status=not.in.(%22キャンセル%22,cancelled,cancel)&select=${sel}&limit=3000`);
      for (const r of rows) {
        if (p.welcomeOnlyId && r.id !== p.welcomeOnlyId) continue; // 単発テスト用
        if (!WELCOME_OTA.has(String(r.ota || ""))) continue;
        if (!validMail(r.mail)) continue;
        wcand++;
        if (!p.welcomePreview) {
          const done = await sbGet(S.sends, `resv_no=eq.${encodeURIComponent(r.id)}&action=eq.mail_welcome&select=resv_no&limit=1`);
          if (done[0]) continue;
        }
        // じゃらん(事前決済)は決済リンクを本文に追加。正本=DB1本(jalan_payments札幌 / nha_jalan_payments那覇)。那覇はリンク未発行なら.comで生成(=.jp GAS停止の代替)。
        let payUrl = "", payAmt = 0;
        if (String(r.ota) === "J" && (S.store === "spk" || S.store === "nha")) {
          const jt = S.store === "spk" ? "jalan_payments" : "nha_jalan_payments";
          const jp = await sbGet(jt, `reservation_id=eq.${encodeURIComponent(r.id)}&select=square_payment_url,amount&limit=1`);
          if (jp[0] && jp[0].square_payment_url) { payUrl = jp[0].square_payment_url; payAmt = Number(jp[0].amount || 0); }
          else if (Number(r.price || 0) > 0) {
            // 那覇/札幌とも：リンク未発行なら.comが生成(GAS障害に非依存・DB1本)。札幌は札幌GASが先に生成するので2h待って重複回避、那覇は即。
            const graceMs = S.store === "spk" ? 20 * 60 * 1000 : 0; // 札幌20分(GASのcheckSquareLinks5分周期で生成される猶予)・GAS障害時も20分後に.comが代替生成
            const ageMs = Date.now() - new Date(r.created_at).getTime();
            if (ageMs < graceMs) continue; // 猶予内はGAS生成を待つ(重複回避・handleJalanPayment_のexistingチェックで二重にならない)
            if (!DRY && !p.welcomePreview) {
              const amt = Number(r.price || 0);
              const shop = S.store === "spk" ? "札幌デリバリー専門店" : "那覇空港店";
              const note = (S.store === "spk" ? "札幌" : "那覇") + ` / ${r.name || ""} / ${r.id}`;
              const link = await createSquareLink(`【HANDYMAN ${shop}】じゃらん事前決済（予約番号 ${r.id}）`, amt, note);
              if (link) {
                await sbPost(jt, { reservation_id: r.id, customer_name: r.name || "", customer_email: r.mail || "", amount: amt, status: "link_created", square_payment_url: link.url, square_order_id: link.orderId, lend_date: r.lend_date, return_date: r.return_date, link_created_at: new Date().toISOString(), memo: "official-notify" });
                payUrl = link.url; payAmt = amt;
              } else continue; // 生成失敗→次cronで再試行(dedup記録しない)
            } else { payAmt = Number(r.price || 0); } // preview/dry：金額だけ・リンク生成しない
          }
        }
        const url = S.mypage + encodeURIComponent(r.mypage_token || "");
        const m = buildWelcome(r, url, S, payUrl, payAmt);
        if (p.welcomePreview) { previews.push({ store: S.store, ota: r.ota, id: r.id, subject: m.s, body: m.b }); continue; }
        if (DRY) { wsent++; console.log(`[dry-welcome] ${S.store} ${r.ota} ${r.id} → ${r.mail}`); continue; }
        const ok = await sendMail(r.mail, m.s, m.b, "", midOf(S.store, "mail_welcome", String(r.id)));
        if (ok) {
          await sbPost(S.sends, { resv_no: r.id, action: "mail_welcome", status: "mailed", message: "welcome" }); wsent++;
          // じゃらん：決済リンクを客に送ったので link_created→email_sent(未送信→未払い)。決済タブの3状態を正確に。
          if (String(r.ota) === "J" && payUrl) { await sbPatch(S.store === "spk" ? "jalan_payments" : "nha_jalan_payments", `reservation_id=eq.${encodeURIComponent(r.id)}&status=eq.link_created`, { status: "email_sent", email_sent_at: new Date().toISOString() }); }
        }
      }
    }
    // じゃらん未払い催促(.com・全店共有)：未払い＆出発3日以内にSquareリンクを再送(1日1回)。
    // ★DB(status=link_created/email_sent)を読む＝webhookでpaid化済みは対象外＝「払ったのに催促」が構造的に起きない(paid除外)。dedupで同日重複なし。
    if (hh === 10) {
      const dayTag = today.replace(/-/g, "");
      const REMIND = [
        { store: "spk", jt: "jalan_payments", sends: "spk_line_sends", shop: "札幌デリバリー専門店", S: STORES[0] },
        { store: "nha", jt: "nha_jalan_payments", sends: "nha_line_sends", shop: "那覇空港店", S: STORES[1] },
      ];
      for (const R of REMIND) {
        if (Array.isArray(p.welcomeStores) && !p.welcomeStores.includes(R.store)) continue;
        const jrows = await sbGet(R.jt, `status=in.(link_created,email_sent)&square_payment_url=not.is.null&select=reservation_id,customer_name,customer_email,amount,square_payment_url,lend_date&limit=1000`);
        for (const pay of jrows) {
          const ld = String(pay.lend_date || "");
          if (!/^\d{4}-\d{2}-\d{2}$/.test(ld) || ld < today || ld > dstr(3)) continue;
          if (!validMail(pay.customer_email)) continue;
          const act = `mail_jalan_remind_${dayTag}`;
          const done = await sbGet(R.sends, `resv_no=eq.${encodeURIComponent(pay.reservation_id)}&action=eq.${act}&select=resv_no&limit=1`);
          if (done[0]) continue;
          // マイページの「お支払い」からも払えるので、リンクを添える（トークンが無い予約は載せない）
          const rv = await sbGet(R.S.resv, `id=eq.${encodeURIComponent(pay.reservation_id)}&select=mypage_token&limit=1`);
          const myLine = rv[0] && rv[0].mypage_token ? `\n\nマイページの「お支払い」からもお支払いいただけます。\n▼ マイページ\n${R.S.mypage}${encodeURIComponent(rv[0].mypage_token)}` : "";
          const b = `${pay.customer_name || "お客様"} 様\n\n【リマインド】HANDYMAN RENTCAR ${R.shop}です。\nご予約 ${pay.reservation_id} の事前決済がまだお済みでないようです。\n当店ではお待ち時間・待機時間の解消のため事前決済をお願いしております。\n\nお支払い金額：¥${Number(pay.amount || 0).toLocaleString()}\n下記より ご出発3日前19:00まで にお支払いをお願いいたします。\n${pay.square_payment_url}${myLine}\n※現金決済をご希望の場合は、マイページの「聞く」からお知らせください。${foot(R.shop)}`;
          if (DRY) { wsent++; continue; }
          const ok = await sendMail(pay.customer_email, `【リマインド】【HANDYMAN RENTCAR ${R.shop}】事前決済のお願い（予約番号: ${pay.reservation_id}）`, b, "", midOf(R.store, "mail_jalan_remind", String(pay.reservation_id)));
          if (ok) {
            await sbPost(R.sends, { resv_no: pay.reservation_id, action: act, status: "mailed", message: "jalan-remind" }); wsent++;
            // 催促でリンクを送ったので link_created→email_sent(未送信→未払い)
            await sbPatch(R.jt, `reservation_id=eq.${encodeURIComponent(pay.reservation_id)}&status=eq.link_created`, { status: "email_sent", email_sent_at: new Date().toISOString() });
          }
        }
      }
    }
  }
  console.log(`[official-notify] candidates=${cand} sent=${enq} lineSkip=${lineSkip} welcome(cand=${wcand} sent=${wsent}) hh=${hh}JST`);
  return new Response(JSON.stringify({ ok: true, candidates: cand, sent: enq, lineSkip, welcomeCand: wcand, welcomeSent: wsent, previews, hourJST: hh }), { headers: { "content-type": "application/json" } });
});
