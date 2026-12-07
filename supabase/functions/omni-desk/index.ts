// オムニの机（マイページ管理の中でオムニの案を1回押しで決める）— 2026-11-14 nosh「一歩手前まで」段階1
// POST {admin_pin, action:"chat_list"}  → {ok, rows:[...]}   返事待ちのチャットとオムニの案（店・自信・見た材料・会話）
// POST {admin_pin, action:"chat_decide", id, outcome:"same"|"edited"|"rejected", text?} → {ok}
//      same/edited＝お客様に送る（cs_chat_messages に staff として入れる → 既存トリガーでお客様に「お返事が届きました」）
//      rejected＝送らない（チャットは未対応のまま、人がチャット管理で返す）
// POST {admin_pin, action:"chg_list", ids?} → {ok, map:{change_id（高松は "tkm:<id>"）:{verdict:"ok"|"alt"|"human", ask, why[], alt?, reason?}}}  変更依頼へのオムニの提案
// POST {token, store, action:"chg_for_staff", ids} → {ok, map}  スタッフ画面用（個別URLの share_token）
// POST {action:"chat_apply", store, rid, changes:[{field,value}], actor_name}（Authorization: Bearer サービスキー か admin_pin）→ 予約・タスク・マイページへ反映し、店の部屋へ「変更しました」＋関係する担当
// POST {admin_pin, action:"chg_swap", id, actor_name} → {ok}  担当替えつきの案を承認した後、タスクの担当を替える
// POST {admin_pin, action:"prep_ask", items:[{store,rid,need[]}]} → {ok, map:{"store|rid":{verdict, ask, why[], via, text}}}  準備が足りないカードへの提案
// POST {admin_pin, action:"prep_decide", store, rid, need[], outcome:"same"|"rejected", actor_name} → はい＝お客様へお願いを送る
// POST {action:"thread"}（cron 1分ごと）→ 店の部屋のオムニのカードへの社員のスレッド返信を読み、承認・お断り・別の案まで決める（2026-11-15）
// POST {admin_pin, action:"stats", days?} → {ok, rows:[{kind, store, same, edited, rejected}]}  種類ごとの「そのまま採用率」
// 自動送信・自動承認はしない（nosh の言葉まで）。記録は cs_chat_drafts のトリガー → omni_decisions（Slack の OK も同じく記録）。
function __newKey(env: string, name: string): string { try { return (JSON.parse(Deno.env.get(env) || "{}") as Record<string, string>)[name] || ""; } catch { return ""; } }
const SB = Deno.env.get("SUPABASE_URL")!;
const SR = (__newKey("SUPABASE_SECRET_KEYS", "edge") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!;
const SLACK = Deno.env.get("SLACK_BOT_TOKEN") || "";
const OMNI_CH = "C0B66BVCSPM"; // cs_autoreply.py の案の投稿先
const AUTO_ACK = "ご連絡ありがとうございます！AI・HANDYMANが対応させていただきますので暫しお待ちください！";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const H = { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" };
async function get(t: string, q: string): Promise<any[]> { const r = await fetch(`${SB}/rest/v1/${t}?${q}`, { headers: H }); if (!r.ok) throw new Error(`${t} ${r.status}`); return await r.json(); }
async function patch(t: string, q: string, b: unknown): Promise<any[]> { const r = await fetch(`${SB}/rest/v1/${t}?${q}`, { method: "PATCH", headers: { ...H, Prefer: "return=representation" }, body: JSON.stringify(b) }); if (!r.ok) throw new Error(`${t} ${r.status} ${await r.text()}`); return await r.json(); }
async function ins(t: string, b: unknown) { const r = await fetch(`${SB}/rest/v1/${t}`, { method: "POST", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify(b) }); if (!r.ok) throw new Error(`${t} ${r.status} ${await r.text()}`); }
const inList = (a: string[]) => "(" + a.map((x) => `"${String(x).replace(/"/g, "")}"`).join(",") + ")";

// ── 言語：お客様の文から（ハングル・かな・漢字だけ・英字） ──
function langOf(s: string): string {
  s = String(s || "");
  if (/[가-힯]/.test(s)) return "ko";
  if (/[぀-ヿ]/.test(s)) return "ja";
  if (/[一-鿿]/.test(s)) return "zh";
  if (/[a-z]{3,}/i.test(s)) return "en";
  return "ja";
}
const LANG_JP: Record<string, string> = { ja: "日本語", en: "英語", ko: "韓国語", zh: "中国語" };

// ── オムニの自信（いまは決まりで判断。Mac mini のオムニが自信を出すようになったらそれを優先） ──
//   go＝任せてよい／look＝人が見る／human＝人に回す（理由つき）。わからない・危ないものは必ず人へ（nosh 11/14）
const DANGER = /事故|ぶつけ|擦っ|こすっ|傷|故障|動かな|エンジン|バッテリー|パンク|警察|怪我|けが|救急|病院|鍵.*(なく|閉じ込|インロック)|クレーム|返金|キャンセル|払い戻|怒|ひど|最悪|訴/;
const MONEY = /料金|金額|円|支払|払い|決済|請求|延長|追加|オプション|チャイルド|ジュニア|保険|補償|NOC/;
const CHANGE = /変更|ずら|早め|遅れ|間に合|時間|場所|ホテル|空港|便|到着|お届け|回収|返却|ハリアー|アルファード|車種|クラス/;
const NOREPLY = /^(\s*(ありがとう|有難う|有り難う|了解|わかりました|分かりました|承知|解決しました|大丈夫です|よろしくお願いします|OK|ok|thank)[^?？]{0,30})$/i;
const PUNT = /担当より|担当者より|確認して(ご連絡|折り返)|改めて(ご連絡|お送り)|お問い合わせください|お電話/;
function confOf(q: string, d: string): { conf: string; why: string[] } {
  const why: string[] = [];
  const ql = langOf(q), dl = langOf(d);
  if (DANGER.test(q)) why.push("事故・故障・返金・キャンセルなどの話（人が判断）");
  if (PUNT.test(d)) why.push("案が「担当より確認」で終わっている（答えになっていない）");
  if (ql !== "ja" && dl === "ja") why.push(`お客様は${LANG_JP[ql]}、案は日本語`);
  if (why.length) return { conf: "human", why };
  if (NOREPLY.test(q.trim())) return { conf: "look", why: ["お礼・了解だけ。返事はいらないかも（却下でよい）"] };
  if (MONEY.test(q)) why.push("お金の話（料金・延長・オプション）");
  if (CHANGE.test(q)) why.push("時間・場所・車の話（予約と合っているか）");
  if (/\[画像/.test(q)) why.push("画像つき（中身は人が見る）");
  if (why.length) return { conf: "look", why };
  return { conf: "go", why: ["予約の記録で答えられる質問"] };
}

async function resvOf(store: string, rid: string, th: any) {
  try {
    if (store === "spk") { const r = (await get("reservations", `id=eq.${encodeURIComponent(rid)}&select=ota,lend_date,lend_time,return_date,return_time,vehicle,del_place,col_place,visit_type,return_type,status&limit=1`))[0]; if (r) return { ota: r.ota, from: `${r.lend_date || ""} ${r.lend_time || ""}`, to: `${r.return_date || ""} ${r.return_time || ""}`, car: r.vehicle, go: r.del_place || r.visit_type, back: r.col_place || r.return_type, status: r.status }; }
    if (store === "nha") { const r = (await get("nha_reservations", `id=eq.${encodeURIComponent(rid)}&select=ota,start_date,start_time,end_date,end_time,vehicle_class,vehicle_name,del_place,col_place,visit_type,return_type,status&limit=1`))[0]; if (r) return { ota: r.ota, from: `${r.start_date || ""} ${r.start_time || ""}`, to: `${r.end_date || ""} ${r.end_time || ""}`, car: [r.vehicle_class, r.vehicle_name].filter(Boolean).join(" "), go: r.del_place || r.visit_type, back: r.col_place || r.return_type, status: r.status }; }
    const s = th && th.resv_snapshot; // 高松はスレッドに予約の写しがある
    if (s) return { ota: s.ota, from: `${s.lend_date || ""} ${s.lend_time || ""}`, to: `${s.return_date || ""} ${s.return_time || ""}`, car: s.vehicle, go: s.del_place || s.visit_type, back: s.col_place || s.return_type };
  } catch (_) { /* 材料が取れなくても案は出す */ }
  return null;
}

// ★2026-11-14 Mac mini のオムニ（予約データ＋学習で判断）が conf・理由を cs_chat_drafts に書いたらそれを使う。
//   ただし決まり（事故・返金・「担当より確認」・言語ちがい）で「人に回す」になるものは、必ず人へ（安全の網）
function confPick(d: any): { conf: string; why: string[] } {
  const r = confOf(String(d.question || ""), String(d.draft || ""));
  if (!d.conf || !["go", "look", "human"].includes(String(d.conf))) return r;
  const why = String(d.conf_reason || "").split(/\s*\/\s*|\n/).map((x) => x.trim()).filter(Boolean);
  if (r.conf === "human" && d.conf !== "human") return { conf: "human", why: r.why.concat(why) };
  if (!String(d.draft || "").trim() && d.conf === "go") return { conf: "look", why: why.length ? why : ["返事はいらない（オムニの判断）"] };
  return { conf: String(d.conf), why: why.length ? why : r.why };
}

async function chatList() {
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const ds = await get("cs_chat_drafts", `status=eq.pending&created_at=gte.${since}&order=id.desc&select=id,store,thread_id,reservation_id,cust_name,question,draft,orig_draft,created_at,conf,conf_reason,omni_action`);
  const latest = new Map<string, any>(); for (const d of ds) if (!latest.has(d.thread_id)) latest.set(d.thread_id, d);
  const L = [...latest.values()]; if (!L.length) return [];
  const ths = await get("cs_chat_threads", `id=in.${inList(L.map((d) => d.thread_id))}&select=id,store,reservation_id,work_status,status,resv_snapshot`);
  const thm = new Map(ths.map((t: any) => [String(t.id), t]));
  const out: any[] = [];
  for (const d of L) {
    const th: any = thm.get(String(d.thread_id));
    if (!th || th.work_status === "完了" || th.status === "closed") continue; // もう終わったチャットは出さない
    const ms = await get("cs_chat_messages", `thread_id=eq.${d.thread_id}&order=id.desc&limit=8&select=sender,body,image_url,created_at`);
    if (ms.some((m: any) => m.sender === "staff" && m.body !== AUTO_ACK && m.created_at > d.created_at)) continue; // 人がもう返した
    const c = confPick(d);
    out.push({ action: d.omni_action || "", id: d.id, store: d.store, rid: d.reservation_id, name: d.cust_name, q: d.question, draft: d.draft, edited_in_slack: !!d.orig_draft && d.orig_draft !== d.draft, at: d.created_at, lang: langOf(d.question), conf: c.conf, why: c.why, resv: await resvOf(d.store, d.reservation_id, th), msgs: ms.reverse().filter((m: any) => m.body !== AUTO_ACK).map((m: any) => ({ s: m.sender, b: m.body, img: !!m.image_url, at: m.created_at })) });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : 1));
}

async function slackNote(ts: string, text: string) {
  if (!SLACK || !ts) return;
  try { await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${SLACK}`, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ channel: OMNI_CH, thread_ts: ts, text }) }); } catch (_) { /* 記録が主、Slack は添え */ }
}

async function chatDecide(p: any) {
  const id = Number(p.id), oc = String(p.outcome || "");
  if (!id || !["same", "edited", "rejected"].includes(oc)) return { ok: false, error: "id/outcome" };
  const d = (await get("cs_chat_drafts", `id=eq.${id}&select=*&limit=1`))[0];
  if (!d) return { ok: false, error: "見つかりません" };
  if (d.status !== "pending") return { ok: false, error: "もう決まっています（Slack などで）", status: d.status };
  const text = oc === "same" ? String(d.draft || "") : oc === "edited" ? String(p.text || "").trim() : "";
  if (oc !== "rejected" && !text) return { ok: false, error: "送る文が空です" };
  const c = confPick(d);
  const now = new Date().toISOString();
  // 先に案を「決まった」にする（status=pending の時だけ）→ Slack の OK と同時に押しても二重に送らない
  const up = await patch("cs_chat_drafts", `id=eq.${id}&status=eq.pending`, { status: oc === "rejected" ? "rejected" : "approved", final_answer: oc === "rejected" ? null : text, decided_by: "admin:" + (String(p.actor_name || "").replace(/[\s:]+/g, " ").trim().slice(0, 30) || "マイページ管理"), decided_at: now, conf: c.conf, conf_reason: c.why.join(" / "), ...(d.orig_draft ? {} : { orig_draft: d.draft }) });
  if (!up.length) return { ok: false, error: "もう決まっています（Slack などで）" };
  if (oc === "rejected") { await slackNote(d.slack_ts, `🚫 マイページ管理で「却下（送らない）」になりました（${String(p.actor_name || "").trim().slice(0, 30) || "本部"}）。返事はチャット管理から人が送ります。`); return { ok: true }; }
  await ins("cs_chat_messages", { thread_id: d.thread_id, sender: "staff", body: text, image_url: null });
  const th = (await get("cs_chat_threads", `id=eq.${d.thread_id}&select=unread_cust,work_status&limit=1`))[0] || {};
  await patch("cs_chat_threads", `id=eq.${d.thread_id}`, { unread_cust: (th.unread_cust || 0) + 1, last_msg: text.slice(0, 120), last_msg_at: now, ...(th.work_status === "完了" ? {} : { work_status: "対応中" }) });
  try { await ins("cs_chat_qa", { store: d.store, reservation_id: d.reservation_id, question: d.question, answer: text, source: oc === "same" ? "approved" : "corrected" }); } catch (_) { /* 学び */ }
  const who = String(p.actor_name || "").trim().slice(0, 30) || "本部";
  await slackNote(d.slack_ts, oc === "same" ? `✅ マイページ管理から「このまま」送りました（${who}）。` : `✏️ マイページ管理で直して送りました（${who}）：\n` + text);
  return { ok: true };
}

async function stats(days: number) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const rs = await get("omni_decisions", `decided_at=gte.${since}&select=kind,store,outcome,conf,via&limit=5000`);
  const m = new Map<string, any>();
  for (const r of rs) { const k = r.kind + "|" + (r.store || ""); const o = m.get(k) || { kind: r.kind, store: r.store, same: 0, edited: 0, rejected: 0, human: 0 }; o[r.outcome] = (o[r.outcome] || 0) + 1; m.set(k, o); }
  return [...m.values()];
}

// ════ ② 時間・場所の変更依頼：オムニの提案「〜で承認していいですか？」（nosh 11/14「聞くではなく 〜で承認していいか？で 確率をここで測ろう」）════
//   決まり：締切（行き＝出発24時間前／帰り＝返却2時間前）・担当の予定（同じ日の別のお届け・回収・送迎と前後30分で重ならない）・
//          車（帰りを遅らせる時、同じ車の次の貸出まで60分あるか）・札幌のエリア（札幌駅から20km、地図の位置がある時）。
//   締切を過ぎただけでは人へ回さない（理由を添えて言い切る）。重なる・車が間に合わない時は、前後2時間で決まりを全部満たす15分刻みの時刻を「代わりに〜を提案していいですか？」にする。本当に決められない時だけ人へ（理由つき）。
//   提案は omni_suggestions に残し、承認・代わりの案・お断りになった時にトリガーで omni_decisions へ（スタッフ画面・本部どちらで押しても）。
const CHG_F = ["lend_time", "return_time", "del_place", "col_place", "method", "ready"]; // ready＝早め回収（2026-11-14 nosh「承認提案事案」）
const NOT_PERSON = /無人|乗り?捨|洗車|^[（(]|^$/;
const hm = (v: unknown) => { const m = String(v || "").match(/(\d{1,2}):(\d{2})/); return m ? String(+m[1]).padStart(2, "0") + ":" + m[2] : ""; };
const mins = (t: string) => { const m = t.match(/^(\d{2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : NaN; };
const tOf = (n: number) => String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
const mdj = (d: string) => { const m = String(d || "").match(/^\d{4}-(\d{2})-(\d{2})/); return m ? `${+m[1]}/${+m[2]}` : ""; };
const atJst = (d: string, t: string) => Date.parse(`${d}T${t || "00:00"}:00+09:00`);
function kmFrom(lat: number, lng: number, la0: number, ln0: number) { const R = 6371, r = Math.PI / 180; const a = Math.sin((lat - la0) * r / 2) ** 2 + Math.cos(la0 * r) * Math.cos(lat * r) * Math.sin((lng - ln0) * r / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(a)); }

// その店のその日の担当のタスク（行き・帰り・送迎）と、時刻（タスクに無ければ予約の時刻）
async function dayTasks(store: string, date: string) {
  if (store === "spk") {
    const ts = await get("tasks", `date=eq.${date}&deleted=not.is.true&select=_id,type,time,assignee,reservation_id,assigned_vehicle,place,col_place`);
    const ids = [...new Set(ts.map((t: any) => t.reservation_id).filter(Boolean))];
    const rs = ids.length ? await get("reservations", `id=in.${inList(ids as string[])}&select=id,lend_time,return_time,del_time,col_time,lend_date,return_date`) : [];
    const rm = new Map(rs.map((r: any) => [r.id, r]));
    return ts.filter((t: any) => /^[dcs]-/.test(t._id)).map((t: any) => { const r: any = rm.get(t.reservation_id) || {}; const back = t._id.startsWith("c-"); return { id: t._id, rid: t.reservation_id, who: String(t.assignee || "").trim(), t: hm(t.time) || (back ? (hm(r.col_time) || hm(r.return_time)) : (hm(r.del_time) || hm(r.lend_time))), back, // ★2026-11-16 人が変えた回収/お届け時刻（col_time/del_time）を元の予約時刻より優先＝アプリの表示と同じ（R0****7W 12:00 を 10:00 と誤読した件）
    car: t.assigned_vehicle || "", kind: String(t.type || ""), place: String((back ? t.col_place || t.place : t.place) || "").trim() }; });
  }
  const ts = await get("nha_tasks", `date=eq.${date}&deleted=not.is.true&select=_id,${encodeURIComponent("内容")},${encodeURIComponent("時間")},${encodeURIComponent("担当")},${encodeURIComponent("予約番号")},assigned_vehicle,${encodeURIComponent("送迎場所")},${encodeURIComponent("人数")},${encodeURIComponent("変更")}`);
  const ids = [...new Set(ts.map((t: any) => t["予約番号"]).filter(Boolean))];
  const rs = ids.length ? await get("nha_reservations", `id=in.${inList(ids as string[])}&select=id,start_time,end_time`) : [];
  const rm = new Map(rs.map((r: any) => [r.id, r]));
  return ts.filter((t: any) => /^[dcs]-/.test(t._id)).map((t: any) => { const r: any = rm.get(t["予約番号"]) || {}; const back = t._id.startsWith("c-"); return { id: t._id, rid: t["予約番号"], who: String(t["担当"] || "").trim(), t: hm(t["時間"]) || hm(back ? r.end_time : r.start_time), back, car: t.assigned_vehicle || "", kind: String(t["内容"] || ""), place: String(t["送迎場所"] || "").trim(), pax: parseInt(t["人数"]) || 1, busT: hm(t["変更"]) || hm(t["時間"]) || hm(back ? r.end_time : r.start_time) }; });
}

// その日の出勤（時刻があって、公休・希望休・休み・有休でない人）。札幌は shifts、那覇は nha_shifts
async function shiftsOf(store: string, date: string): Promise<{ name: string; s: string; e: string }[]> {
  try {
    const rows = await get(store === "nha" ? "nha_shifts" : "shifts", `date=eq.${date}&select=staff_name,symbol,start_time,end_time`);
    return rows.filter((r: any) => hm(r.start_time) && hm(r.end_time) && !/公|希|休|有/.test(String(r.symbol || ""))).map((r: any) => ({ name: String(r.staff_name).trim(), s: hm(r.start_time), e: hm(r.end_time) }));
  } catch (_) { return []; }
}
// 那覇の送迎バス（時刻表・定員）：行き PUB＝空港11-B 毎時00分 9〜19時、帰り BDB＝店 毎時30分 9〜18時、定員20名。
// 便は「時刻の時台」で決まる（OPシートのバス運行表・bus.html と同じ決め方）。人数は nha_tasks の人数（無ければ1名）
const BUS = { go: { m: 0, first: 9, last: 19 }, back: { m: 30, first: 9, last: 18 } }, BUS_CAP = 20;
const NO_BUS = /^(来店|店舗|店頭|ヤード|営業所|PU発|BD発)$/;
function busPick(D: any[], rid: string, back: boolean, t: string, pax: number, date: string) {
  const B = back ? BUS.back : BUS.go, kind = back ? /BDB|^BD$/ : /PUB|^PU$/;
  const load = (h: number) => D.filter((x: any) => x.rid !== rid && kind.test(x.kind) && !NO_BUS.test(x.place || "") && x.busT && +x.busT.split(":")[0] === h).reduce((a: number, x: any) => a + (x.pax || 1), 0);
  const slot = (h: number) => tOf(h * 60 + B.m), want = Math.min(B.last, Math.max(B.first, back ? Math.ceil((mins(t) - B.m) / 60) : +t.split(":")[0])); // 行き＝その時台の便、帰り＝返却の後に出る一番早い便
  const order: number[] = [want]; for (let d = 1; d <= 10; d++) { const a = back ? want - d : want + d, b = back ? want + d : want - d; for (const h of [a, b]) if (h >= B.first && h <= B.last) order.push(h); }
  const tried: string[] = [], want0 = back ? Math.ceil((mins(t) - B.m) / 60) : +t.split(":")[0];
  for (const h of order) { if (atJst(date, slot(h)) < Date.now()) continue; const n = load(h); if (n + pax <= BUS_CAP) return { h, bus: slot(h), n, same: h === want0, tried }; tried.push(`${slot(h)} 発は満席（${n}名/定員${BUS_CAP}名）`); }
  return { h: -1, bus: "", n: 0, same: false, tried };
}
// 締切を過ぎただけの依頼：データで対応できれば言い切って提案し、理由を添える（nosh 11/14「ゴールに向かう前提で最適解」）
const lateNote = (why: string[], who: string) => why.some((w) => w.startsWith("締切（")) ? `（締切は過ぎていますが、${who ? who + "さんの予定と重ならない" : "担当の予定に重なりがない"}ので対応できます）` : "";
async function chgSuggest(c: any) {
  const store = String(c.store), rid = String(c.reservation_id), f = String(c.field), pl = c.payload || {}, tg = pl.target || {};
  if (!["spk", "nha"].includes(store) || !CHG_F.includes(f)) return null;
  const R = store === "spk"
    ? (await get("reservations", `id=eq.${encodeURIComponent(rid)}&select=lend_date,lend_time,return_date,return_time,del_place,col_place&limit=1`))[0]
    : (await get("nha_reservations", `id=eq.${encodeURIComponent(rid)}&select=start_date,start_time,end_date,end_time,del_place,col_place&limit=1`))[0];
  if (!R) return { verdict: "human", ask: "", why: ["予約が見つからない"] };
  // 受け取り方の変更：時刻・場所の値が無い（札幌の自由文）／受け取り方そのものを変える（料金が変わる）ものは人へ。時刻・場所だけの変更はふつうの時間・場所の依頼として判断
  if (f === "method") {
    const T0 = pl.target && typeof pl.target === "object" ? pl.target : {};
    if (!["lend_time", "return_time", "del_place", "col_place"].some((k) => String(T0[k] || "").trim())) return { verdict: "human", ask: "", why: [`受け取り方の変更（「${String(c.new_value || "").slice(0, 40)}」）は時刻・場所の値が無いので、中身を人が読んで決める`] };
    if ((T0.visit_type || T0.return_type) && store === "nha") { const R0 = (await get("nha_reservations", `id=eq.${encodeURIComponent(rid)}&select=visit_type,return_type&limit=1`))[0] || {}; if ((T0.visit_type && T0.visit_type !== R0.visit_type) || (T0.return_type && T0.return_type !== R0.return_type)) return { verdict: "human", ask: "", why: [`受け取り方そのものを変える依頼（${String(c.new_value || "").slice(0, 40)}）→ 料金・送迎の手配が変わるので人が決める`] }; }
  }
  const sd = String(R.lend_date || R.start_date || "").slice(0, 10), st = hm(R.lend_time || R.start_time), ed = String(R.return_date || R.end_date || "").slice(0, 10), et = hm(R.return_time || R.end_time);
  const isReady = f === "ready";
  const back = /^(return_time|col_place|ready)$/.test(f) || (f === "method" && ("return_time" in tg || "col_place" in tg || /^帰り/.test(String(c.new_value || ""))));
  const date = back ? ed : sd, oldT = back ? et : st;
  const newT = isReady ? hm(String(c.new_value || "") + " " + String(c.note || "")) : /_time$/.test(f) ? hm(c.new_value) : hm(back ? tg.return_time : tg.lend_time) || "";
  const newP = /_place$/.test(f) ? String(c.new_value || "") : String((back ? tg.col_place : tg.del_place) || "");
  const t = newT || oldT, leg = back ? (store === "spk" ? "回収" : "返却") : (store === "spk" ? "お届け" : "貸出");
  const what = isReady ? `「${mdj(date)} ${t}〜」の早め回収` : `「${mdj(date)} ${t}${newP ? "・" + newP.slice(0, 24) : ""}」の${leg}`;
  const why: string[] = [];
  if (isReady) { // 早め回収：お客様の希望時刻が無い・予定より遅い時は人へ
    if (!newT) return { verdict: "human", ask: "", why: ["お客様の希望時刻の指定なし（予定どおりか、何時に行けるかを人が決める）"], date, t };
    if (et && mins(newT) >= mins(et)) return { verdict: "human", ask: "", why: [`希望 ${newT} が予定 ${et} より早くない`], date, t };
    if (atJst(date, newT) < Date.now()) why.push(`⚠️ 希望 ${newT} はもう過ぎている`);
    else why.push(`予定 ${et || "?"} → 希望 ${newT}〜（${et ? mins(et) - mins(newT) : "?"}分早め）`);
  }
  // 締切
  const due = back ? atJst(ed, et) - 2 * 3600e3 : atJst(sd, st) - 24 * 3600e3;
  if (isReady) { /* 早め回収は締切なし（返却準備ができた知らせ） */ }
  else if (!isNaN(due) && Date.parse(c.created_at) > due) why.push(`締切（${back ? "返却2時間前" : "出発24時間前"}）は過ぎた依頼 → データで対応できるかで決める`);
  else why.push(`締切内（${back ? "返却2時間前" : "出発24時間前"}まで）`);
  if (!date || !t) return { verdict: "human", ask: "", why: why.concat(["日付か時刻が読めない"]), date, t };
  if (!isReady && atJst(date, t) < Date.now()) why.push(`⚠️ 希望の ${t} はもう過ぎている`);
  // 担当の予定：その日のタスク（時刻・場所）と出勤時間を見て、前後のあきを具体的に出す
  const [D, SH] = await Promise.all([dayTasks(store, date), shiftsOf(store, date)]);
  const mine = D.find((x: any) => x.rid === rid && x.back === back);
  const who = mine && !NOT_PERSON.test(mine.who) ? mine.who : "";
  const isBus = (k: string) => /PUB|BDB/i.test(k), meBus = store === "nha" && mine && isBus(mine.kind);
  const myPlace = newP || (mine && mine.place) || "";
  // 移動を見込んだあき：場所が分かっていて違う場所なら60分、同じ場所か分からなければ30分
  const gapOf = (x: any) => (myPlace && x.place && x.place !== myPlace && !isBus(x.kind)) ? 60 : 30;
  const shOf = (nm: string) => SH.find((h: any) => h.name === nm);
  const offAt = (nm: string, n: number) => { const h = shOf(nm); return !!h && (n < mins(h.s) || n > mins(h.e)); };
  // 那覇の送迎バス（PUB・BDB）はまとめてお送りするので、バス同士は重ならない扱い
  const busyOf = (nm: string, n: number) => nm && !meBus ? D.filter((x: any) => x.who === nm && x.rid !== rid && x.t && Math.abs(mins(x.t) - n) < gapOf(x)) : [];
  const busy = (n: number) => busyOf(who, n);
  const lbl = (x: any) => `${x.t} ${x.kind || (x.back ? "回収" : "お届け")}${x.place ? "（" + String(x.place).slice(0, 14) + "）" : ""}${x.car ? " " + x.car : ""}`;
  const dayLine = (nm: string, n: number) => {
    const L = D.filter((x: any) => x.who === nm && x.rid !== rid && x.t).sort((p: any, q: any) => mins(p.t) - mins(q.t));
    const pv = L.filter((x: any) => mins(x.t) <= n).slice(-1)[0], nx = L.find((x: any) => mins(x.t) > n), h = shOf(nm);
    return `${nm}さん${h ? `（出勤 ${h.s}〜${h.e}）` : ""}：前 ${pv ? lbl(pv) + `・${n - mins(pv.t)}分あく` : "なし"}／次 ${nx ? lbl(nx) + `・${mins(nx.t) - n}分あく` : "なし"}／この日ほかに ${L.length}件`;
  };
  const n0 = mins(t); let alt = "", swap = "";
  const hit = isNaN(n0) ? [] : busy(n0);
  const off = !!who && !isNaN(n0) && !meBus && offAt(who, n0);
  // 送迎バス：お客様の希望時刻そのままではなく、時刻表の便（空きのある、希望に一番近い便）で言い切る
  let bus: any = null;
  if (meBus && !isNaN(n0) && !isReady) {
    bus = busPick(D, rid, back, t, mine.pax || 1, date);
    const from = back ? "店" : "空港11-B";
    if (bus.bus) why.push(`送迎バス：${bus.bus} ${from}発の便（乗車 ${bus.n}名＋この予約${mine.pax || 1}名／定員${BUS_CAP}名）`);
    why.push(...bus.tried);
    if (!bus.bus) why.push(`⚠️ この日の送迎バスはどの便も満席か、もう出発済み`);
    else if (!bus.same) { const B0 = BUS[back ? "back" : "go"], w0 = back ? Math.ceil((mins(t) - B0.m) / 60) : +t.split(":")[0], outH = w0 < B0.first || w0 > B0.last; why.push(outH ? `⚠️ ${t} は送迎バスの運行時間外（${back ? "店発 9:30〜18:30" : "空港発 9:00〜19:00"}）` : `⚠️ ${t} の時台の便は満席`); }
  }
  // 送迎バスは「時刻表に沿う」「その便の人数」の2つが見られない時は提案を出さない（nosh 11/14 必須）
  if (meBus && !isReady && !bus) return { verdict: "human", ask: "", why: why.concat(["送迎バスの時刻表と便の人数を見られない → 人が決める"]), date, t, who };
  if (meBus) why.push("送迎バス（まとめてお送りするので担当の予定は重ならない）");
  else if (!who) { // ★2026-11-15 nosh「この意図は？」：中の状態ではなく、人が読んで分かる結論で書く
    const dd = Math.round((Date.parse(String(date) + "T00:00:00+09:00") - Date.now()) / 86400000);
    if (mine) why.push("担当はまだ決まっていない＝だれの予定とも重ならない");
    else if (isNaN(dd) || dd > 3) why.push(`担当を決めるのはまだ先（${isNaN(dd) ? "" : dd + "日後の"}予約）＝今はだれの予定とも重ならない`);
    else why.push("⚠️ 近い日なのにお届け・回収の作業がまだない（作り忘れかも）＝担当の予定は見られない");
  }
  else {
    if (!isNaN(n0)) why.push(dayLine(who, n0));
    if (hit.length) why.push(`⚠️ ${who}さんは ${hit.map(lbl).join("・")} と重なる（移動を見て${Math.max(...hit.map(gapOf))}分あかない）`);
    else if (off) why.push(`⚠️ ${who}さんは ${t} は勤務外`);
    else why.push(`${who}さんの予定と重ならない（移動を見たあきあり）`);
  }
  // 担当替え：重なる・勤務外なら、その時間に出勤していて空いている人（この日のタスクが少ない順）
  if ((hit.length || off) && !isNaN(n0) && !isReady) {
    const names = SH.length ? SH.map((h: any) => h.name) : [...new Set(D.map((x: any) => x.who).filter((w: string) => w && !NOT_PERSON.test(w)))] as string[];
    const cand = names.filter((nm) => nm !== who && !offAt(nm, n0) && !busyOf(nm, n0).length)
      .map((nm) => ({ nm, k: D.filter((x: any) => x.who === nm).length })).sort((p, q) => p.k - q.k);
    if (cand.length) { swap = cand[0].nm; why.push(`替われる人：${dayLine(swap, n0)}`); }
    else why.push("その時間に出勤していて空いている人がいない");
  }
  // 車：帰りを遅らせる時は同じ車の次の貸出、行きを早める時は同じ車の前の返却（準備60分）
  let carLim = Infinity, carMin = -Infinity, carBad = false;
  if (back && newT && et && mins(newT) > mins(et) && mine && mine.car) {
    const nx = D.filter((x: any) => !x.back && x.car === mine.car && x.rid !== rid && x.t && mins(x.t) >= mins(et) - 30).sort((p: any, q: any) => mins(p.t) - mins(q.t))[0];
    if (nx && mins(nx.t) < mins(newT) + 60) { carBad = true; carLim = mins(nx.t) - 60; why.push(`⚠️ 車 ${mine.car}：次の貸出 ${nx.t}（準備の60分がとれない）`); }
    else why.push(`車 ${mine.car}：${nx ? `次の貸出 ${nx.t} まで ${mins(nx.t) - mins(newT)}分あく` : "この日の次の貸出なし"}`);
  }
  if (!back && newT && st && mins(newT) < mins(st) && mine && mine.car) {
    const pv = D.filter((x: any) => x.back && x.car === mine.car && x.rid !== rid && x.t && mins(x.t) <= mins(st)).sort((p: any, q: any) => mins(q.t) - mins(p.t))[0];
    if (pv && mins(pv.t) + 60 > mins(newT)) { carBad = true; carMin = mins(pv.t) + 60; why.push(`⚠️ 車 ${mine.car}：前の返却 ${pv.t}（準備の60分がとれない）`); }
    else why.push(`車 ${mine.car}：${pv ? `前の返却 ${pv.t} から ${mins(newT) - mins(pv.t)}分あく` : "この日の前の返却なし"}`);
  }
  // 担当替えでも直らない時（車・替われる人なし）は、決まりを全部満たす一番近い時刻（15分刻み・前後2時間）を言い切る
  if ((hit.length || off || carBad) && !isNaN(n0) && !isReady && !(swap && !carBad)) {
    const base = Math.round(n0 / 15) * 15;
    for (const d of [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120]) { const n = base + d; if (n === n0 || (carBad && back && et && n <= mins(et)) || (carBad && !back && st && n >= mins(st)) || n < 7 * 60 || n > 21 * 60 || n > carLim || n < carMin || busy(n).length || (who && offAt(who, n)) || atJst(date, tOf(n)) < Date.now()) continue; alt = tOf(n); break; }
  }
  // 札幌のエリア（地図の位置がある時だけ）
  if (store === "spk" && newP) {
    const la = +(pl.del_lat ?? pl.col_lat ?? tg.del_lat ?? tg.col_lat), ln = +(pl.del_lng ?? pl.col_lng ?? tg.del_lng ?? tg.col_lng);
    if (la && ln) { const km = kmFrom(la, ln, 43.0687, 141.3508); why.push(km > 20 ? `⚠️ 札幌駅から ${km.toFixed(1)}km（エリア外）` : `エリア内（札幌駅から ${km.toFixed(1)}km）`); if (km > 20) return { verdict: "alt", ask: `${newP.slice(0, 24)} はエリア外です。「対象エリア内の別の場所」を代わりの案として送っていいですか？`, why, reason: "out_of_area", date, t, who }; }
    else why.push("場所の地図の位置なし（エリアは人が見る）");
  }
  const bad = why.filter((w) => w.startsWith("⚠️"));
  if (!bad.length && bus && bus.bus) return { verdict: "ok", ask: `${what}で承認していいですか？送迎バスは ${bus.bus} ${back ? "店" : "空港11-B"}発の便です（乗車 ${bus.n + (mine.pax || 1)}名／定員${BUS_CAP}名）${why.some((w) => w.startsWith("締切（")) ? "。締切は過ぎていますが対応できます" : ""}`, why, date, t, who };
  if (!bad.length) return { verdict: "ok", ask: `${what}で承認していいですか？${lateNote(why, who)}`, why, date, t, who };
  // 送迎バスの便が希望の時台と違う（満席・運行時間外）→ 空いている便の時刻を代わりに言い切る
  if (bus && bus.bus && !bus.same && bad.every((w) => /満席|運行時間外/.test(w))) {
    const btime = bus.bus; // 便の出発時刻で言い切る（行き＝空港 HH:00 発・帰り＝店 HH:30 発。OPシートの「変更」と同じ値）
    return { verdict: "alt", ask: `${t}の送迎バスは${bad.some((w) => /運行時間外/.test(w)) ? "運行時間外" : "満席"}のため、代わりに「${btime}」（${bus.bus} ${back ? "店" : "空港11-B"}発の便、乗車 ${bus.n}名／定員${BUS_CAP}名）を提案していいですか？`, why, reason: bad.some((w) => /運行時間外/.test(w)) ? "bus_hours" : "bus_full", alt: btime, date, t, who };
  }
  const fixable = bad.every((w) => / と重なる|勤務外|準備の60分/.test(w));
  const r0 = [hit.length ? `${who}さんは ${hit.map((x: any) => x.t).join("・")} の予定と重なる` : "", off ? `${who}さんは勤務外` : ""].filter(Boolean).join("・");
  // ① お客様の希望どおり＋担当替え（車の問題がない時）
  if (fixable && swap && !carBad) return { verdict: "ok", ask: `${what}で承認し、担当を${who}さんから${swap}さんに替えていいですか？（${r0}ため。${swap}さんはこの時間空いています${why.some((w) => w.startsWith("締切（")) ? "。締切は過ぎていますが対応できます" : ""}）`, why, reason: "swap", alt: `${who}→${swap}`, swap, swapFrom: who, date, t, who };
  // ② 別の時刻（同じ担当・車も間に合う）
  if (fixable && alt && !isReady) { const r = [r0, carBad ? "車の準備の60分がとれない" : ""].filter(Boolean).join("・"); return { verdict: "alt", ask: `${t}は${r}ため、代わりに「${alt}」を提案していいですか？（${alt}なら${who ? who + "さんも空いていて" : ""}${carBad ? "車の準備も間に合い" : ""}対応できます）`, why, reason: carBad && !hit.length && !off ? "no_vehicle" : "full_slot", alt, date, t, who }; }
  return { verdict: "human", ask: "", why: why.concat([fixable ? "担当替えも、前後2時間の別の時刻も、決まりを全部満たすものがない → 人が決める" : ""].filter(Boolean)), date, t, who };
}

// ════ ②' 高松（BT の bt_reservation_changes・送迎の時間 mp_pickup / mp_dropoff）════ 2026-11-14 nosh「高松も統一せよ」
//   同じ決まり（締切・担当の予定・重なる時は代わりの時刻）。時刻は予約の送迎時刻（pickup_time / dropoff_time）。
//   キーは "tkm:<id>"（札幌・那覇の依頼番号と重ならないように）。決めた結果は BT 側にトリガーがないので、ここで照らし合わせて omni_decisions に入れる
const TKM_F = ["mp_pickup", "mp_dropoff"];
async function getB(t: string, q: string): Promise<any[]> {
  const u = Deno.env.get("BT_URL"), k = Deno.env.get("BT_SERVICE_KEY"); if (!u || !k) return [];
  const hd: Record<string, string> = { apikey: k }; if (k.startsWith("eyJ")) hd.Authorization = `Bearer ${k}`;
  const r = await fetch(`${u}/rest/v1/${t}?${q}`, { headers: hd }); return r.ok ? await r.json() : [];
}
async function chgSuggestTkm(c: any) {
  const rid = String(c.reservation_id), back = c.change_type === "mp_dropoff";
  const R = (await getB("bt_reservations", `id=eq.${encodeURIComponent(rid)}&select=start_date,start_time,pickup_time,end_date,end_time,dropoff_time&limit=1`))[0];
  if (!R) return { verdict: "human", ask: "", why: ["予約が見つからない"] };
  const sd = String(R.start_date || "").slice(0, 10), ed = String(R.end_date || "").slice(0, 10);
  const date = back ? ed : sd, oldT = hm(back ? (R.dropoff_time || R.end_time) : (R.pickup_time || R.start_time));
  const t = hm(c.payload?.time) || hm(c.new_value);
  const leg = back ? "空港へお送り" : "空港お迎え";
  const why: string[] = [];
  const due = back ? atJst(ed, hm(R.end_time)) - 2 * 3600e3 : atJst(sd, hm(R.start_time)) - 24 * 3600e3;
  if (!isNaN(due) && Date.parse(c.changed_at) > due) why.push(`締切（${back ? "返却2時間前" : "出発24時間前"}）は過ぎた依頼 → データで対応できるかで決める`);
  else why.push(`締切内（${back ? "返却2時間前" : "出発24時間前"}まで）`);
  if (!date || !t) return { verdict: "human", ask: "", why: why.concat(["日付か時刻が読めない"]) };
  if (atJst(date, t) < Date.now()) why.push(`⚠️ 希望の ${t} はもう過ぎている`);
  // 担当の予定：その日の行き・帰りのタスク（時刻は各予約の送迎時刻）
  const ts = await getB("bt_tasks", `date=eq.${date}&deleted=not.is.true&select=_id,${encodeURIComponent("担当")},${encodeURIComponent("予約番号")}`);
  const L = ts.filter((x: any) => /^[dc]-/.test(x._id));
  const ids = [...new Set(L.map((x: any) => x["予約番号"]).filter(Boolean))] as string[];
  const rs = ids.length ? await getB("bt_reservations", `id=in.${inList(ids)}&select=id,start_time,pickup_time,end_time,dropoff_time`) : [];
  const rm = new Map(rs.map((r: any) => [r.id, r]));
  const D = L.map((x: any) => { const r: any = rm.get(x["予約番号"]) || {}; const b = x._id.startsWith("c-"); return { rid: x["予約番号"], who: String(x["担当"] || "").trim(), back: b, t: hm(b ? (r.dropoff_time || r.end_time) : (r.pickup_time || r.start_time)) }; });
  const mine = D.find((x: any) => x.rid === rid && x.back === back);
  const who = mine && !NOT_PERSON.test(mine.who) ? mine.who : "";
  const busy = (n: number) => who ? D.filter((x: any) => x.who === who && x.rid !== rid && x.t && Math.abs(mins(x.t) - n) < 30) : [];
  const n0 = mins(t), hit = isNaN(n0) ? [] : busy(n0); let alt = "";
  if (!who) { // ★2026-11-15 3店同じ言葉（人が読んで分かる結論で）
    const dd = Math.round((Date.parse(String(date) + "T00:00:00+09:00") - Date.now()) / 86400000);
    if (mine) why.push("担当はまだ決まっていない＝だれの予定とも重ならない");
    else if (isNaN(dd) || dd > 3) why.push(`担当を決めるのはまだ先（${isNaN(dd) ? "" : dd + "日後の"}予約）＝今はだれの予定とも重ならない`);
    else why.push("⚠️ 近い日なのにお届け・回収の作業がまだない（作り忘れかも）＝担当の予定は見られない");
  }
  else if (hit.length) { why.push(`⚠️ ${who}さんは ${hit.map((x: any) => x.t + " " + (x.back ? "お送り" : "お迎え")).join("・")} と重なる`); const base = Math.round(n0 / 15) * 15; for (const d of [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120]) { const n = base + d; if (n !== n0 && n >= 9 * 60 && n <= 18 * 60 + 50 && !busy(n).length && atJst(date, tOf(n)) >= Date.now()) { alt = tOf(n); break; } } }
  else why.push(`${who}さんの予定と重ならない（前後30分）`);
  if (oldT) why.push(`いまの予約は ${oldT}`);
  const what = `「${mdj(date)} ${t}」の${leg}`;
  const bad = why.filter((w) => w.startsWith("⚠️"));
  if (!bad.length) return { verdict: "ok", ask: `${what}で承認していいですか？${lateNote(why, who)}`, why, who };
  if (bad.length === 1 && hit.length && alt) return { verdict: "alt", ask: `${t}は${who}さんの予定と重なるため、代わりに「${alt}」を提案していいですか？（${alt}なら${who}さんも空いていて対応できます）`, why, reason: "full_slot", alt, who };
  return { verdict: "human", ask: "", why: why.concat(hit.length && !alt ? ["前後2時間で空いている時刻がない → 人が決める"] : []), who };
}
// 高松の提案のうち、まだ記録していないもの → BT の今の状態を見て決まっていれば omni_decisions へ（札幌・那覇のトリガーと同じ数え方）
async function tkmReconcile() {
  const S = await get("omni_suggestions", `kind=eq.chg&store=eq.tkm&select=ref_id,reservation_id,verdict,ask,why,alt,created_at&order=created_at.desc&limit=200`);
  if (!S.length) return;
  const done = new Set((await get("omni_decisions", `kind=eq.chg&store=eq.tkm&ref_id=in.${inList(S.map((s: any) => s.ref_id))}&select=ref_id`)).map((x: any) => x.ref_id));
  const todo = S.filter((s: any) => !done.has(s.ref_id)); if (!todo.length) return;
  const cs = await getB("bt_reservation_changes", `id=in.(${todo.map((s: any) => Number(String(s.ref_id).slice(4))).filter(Boolean).join(",")})&select=id,status,payload,decided_by,decided_at`);
  for (const c of cs) {
    if (!["approved", "proposed", "rejected"].includes(c.status)) continue;
    const s: any = todo.find((x: any) => x.ref_id === "tkm:" + c.id); if (!s) continue;
    const pv = String(c.payload?.proposal?.value || "");
    const oc = s.verdict === "ok" ? (c.status === "approved" ? "same" : "rejected")
      : s.verdict === "alt" ? (c.status === "proposed" ? (!s.alt || hm(pv) === s.alt ? "same" : "edited") : "rejected") : "human";
    try { await ins("omni_decisions", { kind: "chg", store: "tkm", ref_id: s.ref_id, reservation_id: s.reservation_id, proposal: s.ask, final: c.status + (pv ? " " + pv : ""), outcome: oc, conf: s.verdict === "human" ? "human" : "go", conf_reason: (s.why || []).join(" / "), via: "admin", decided_by: c.decided_by, proposed_at: s.created_at, decided_at: c.decided_at || new Date().toISOString() }); } catch (_) { /* 次の読み込みでもう一度 */ }
  }
}
async function saveSug(key: string, store: string, rid: string, s: any) {
  try { await fetch(`${SB}/rest/v1/omni_suggestions?on_conflict=kind,ref_id`, { method: "POST", headers: { ...H, Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ kind: "chg", ref_id: key, store, reservation_id: rid, verdict: s.verdict, ask: s.ask, why: s.why, alt: s.alt || null, reason: s.reason || null, updated_at: new Date().toISOString() }) }); } catch (_) { /* 提案は出す */ }
}

// 担当替えつきの承認：社員が「はい、承認する」を押した後に本部の画面から呼ぶ。承認済みで、オムニの案が担当替えの時だけ、
// タスクの担当を案の人に替える（今の担当が案の時と同じ時だけ・DB関数 omni_swap_assignee で記録つき）
async function chgSwap(p: any) {
  const id = Number(p.id), name = String(p.actor_name || "").trim().slice(0, 30);
  if (!id || !name) return { ok: false, error: "id か名前がない" };
  const S = (await get("omni_suggestions", `kind=eq.chg&ref_id=eq.${id}&select=reason,alt&limit=1`))[0];
  if (!S || S.reason !== "swap" || !/→/.test(String(S.alt || ""))) return { ok: false, error: "担当替えの案ではない" };
  if (p.expect && String(p.expect) !== String(S.alt)) return { ok: false, error: `案が変わりました（画面：${p.expect}／今：${S.alt}）。タスク画面で決めてください` };
  const [from, to] = String(S.alt).split("→");
  const c = (await get("mypage_changes", `id=eq.${id}&select=store,reservation_id,field,new_value,payload,status&limit=1`))[0];
  if (!c || c.status !== "approved") return { ok: false, error: "まだ承認されていない" };
  const f = String(c.field), tg = (c.payload || {}).target || {};
  const back = /^(return_time|col_place|ready)$/.test(f) || (f === "method" && ("return_time" in tg || "col_place" in tg || /^帰り/.test(String(c.new_value || ""))));
  const r = await fetch(`${SB}/rest/v1/rpc/omni_swap_assignee`, { method: "POST", headers: H, body: JSON.stringify({ p_store: c.store, p_task: (back ? "c-" : "d-") + c.reservation_id, p_from: from, p_to: to, p_actor: "admin:" + name }) });
  const out = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: "担当を替えられない：" + JSON.stringify(out).slice(0, 120) };
  return { ok: out === "ok", result: out, from, to };
}

// ★2026-11-14 nosh「タスク時間はあなたが変えるべき」「あなたが送信したならあなたが変える」「最後通知 変更しましたをSlackと関連担当に（送迎者も）」
// チャットの返事で時間・場所を約束した時：社員が 👍/OK を押してオムニが返事を送ったら、オムニがここを呼んで予約・タスク・マイページを同じ値に変え、
// 最後に店の部屋へ「変更しました」と、関係する担当（お届け・回収の担当＋送迎の担当）の名前を出す。反映は変更依頼の承認と同じ DB 関数。
const CA_F = ["lend_time", "return_time", "del_place", "col_place"];
async function rpcMain(fn: string, b: unknown) { const r = await fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(b) }); const tx = await r.text(); if (!r.ok) { let m = tx; try { m = JSON.parse(tx).message || tx; } catch (_) { /* */ } throw new Error(String(m).slice(0, 200)); } try { return JSON.parse(tx); } catch (_) { return tx; } }
async function rpcB(fn: string, b: unknown) { const u = Deno.env.get("BT_URL"), k = Deno.env.get("BT_SERVICE_KEY"); if (!u || !k) throw new Error("高松のDBに入れない"); const r = await fetch(`${u}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json" }, body: JSON.stringify(b) }); const tx = await r.text(); if (!r.ok) { let m = tx; try { m = JSON.parse(tx).message || tx; } catch (_) { /* */ } throw new Error(String(m).slice(0, 200)); } return tx; }
async function legPeople(store: string, rid: string, back: boolean): Promise<string[]> {
  const k = back ? "c-" : "d-", out: string[] = [];
  const add = (role: string, w: unknown) => { const n = String(w || "").trim(); if (n && !NOT_PERSON.test(n) && !out.some((x) => x.endsWith(" " + n + "さん"))) out.push(`${role} ${n}さん`); };
  if (store === "spk") { for (const t of await get("tasks", `reservation_id=eq.${encodeURIComponent(rid)}&deleted=not.is.true&select=_id,type,assignee`)) if (String(t._id).startsWith(k) || String(t._id).startsWith("s-" + k)) add(String(t._id).startsWith("s-") ? "送迎" : back ? "回収" : "お届け", t.assignee); }
  else if (store === "nha") { for (const t of await get("nha_tasks", `_id=in.${inList([k + rid, "s-" + k + rid])}&deleted=not.is.true&select=_id,${encodeURIComponent("担当")}`)) add(String(t._id).startsWith("s-") ? "送迎" : back ? "回収" : "お届け", t["担当"]); }
  else { for (const t of await getB("bt_tasks", `_id=in.${inList([k + rid, "s-" + k + rid])}&deleted=not.is.true&select=_id,${encodeURIComponent("担当")}`)) add(String(t._id).startsWith("s-") ? "送迎" : back ? "お送り" : "お迎え", t["担当"]); }
  return out;
}
// サービスキー（古い形の service_role も新しい形の secret も）かどうかを、管理だけが通る入口に聞いて確かめる（鍵の文字は比べない＝形が違っても通る）
async function isServiceKey(au: string): Promise<boolean> {
  const k = au.replace(/^Bearer\s+/i, "").trim(); if (!k || k.length < 30) return false;
  if (k === SR || k === (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "")) return true;
  try { const r = await fetch(`${SB}/auth/v1/admin/users?per_page=1`, { headers: { apikey: k, Authorization: `Bearer ${k}` } }); return r.ok; } catch (_) { return false; }
}
async function chatApply(p: any) {
  const store = String(p.store || ""), rid = String(p.rid || "").trim(), by = String(p.actor_name || "").trim().slice(0, 30);
  const ch = (Array.isArray(p.changes) ? p.changes : []).filter((c: any) => CA_F.includes(String(c && c.field)) && String(c.value || "").trim()).slice(0, 4);
  if (!["spk", "nha", "tkm"].includes(store) || !rid || !ch.length) return { ok: false, error: "店・予約・変える値がない" };
  if (store === "tkm" && ch.some((c: any) => /_place$/.test(c.field))) return { ok: false, error: "高松の場所はチャットからは変えない（送迎の行き先はマイページで）" };
  const actor = "omni:chat" + (by ? "/" + by : ""), done: string[] = [], err: string[] = [];
  const R = store === "spk" ? (await get("reservations", `id=eq.${encodeURIComponent(rid)}&select=name,lend_time,return_time,del_time,col_time,del_place,col_place&limit=1`))[0]
    : store === "nha" ? (await get("nha_reservations", `id=eq.${encodeURIComponent(rid)}&select=name,start_time,end_time,del_place,col_place&limit=1`))[0]
    : (await getB("bt_reservations", `id=eq.${encodeURIComponent(rid)}&select=name,start_time,end_time,pickup_time,dropoff_time,visit_type,return_type&limit=1`))[0];
  if (!R) return { ok: false, error: "予約が見つからない" };
  const JP: Record<string, string> = store === "spk" ? { lend_time: "お届けの時間", return_time: "回収の時間", del_place: "お届けの場所", col_place: "回収の場所" } : store === "nha" ? { lend_time: "貸出の時間", return_time: "返却の時間", del_place: "お届けの場所", col_place: "回収の場所" } : { lend_time: "空港お迎えの時刻", return_time: "空港へお送りの時刻" };
  const oldOf = (f: string) => String(f === "lend_time" ? ((R.del_time || null) ?? R.lend_time ?? R.pickup_time ?? R.start_time) : f === "return_time" ? ((R.col_time || null) ?? R.return_time ?? R.dropoff_time ?? R.end_time) : R[f] ?? "").trim();
  let back = false;
  for (const c of ch) {
    const f = String(c.field), v = /_time$/.test(f) ? hm(c.value) : String(c.value).trim().slice(0, 120);
    if (!v) { err.push(`${JP[f]}：値が読めない（${String(c.value).slice(0, 20)}）`); continue; }
    if (/^(return_time|col_place)$/.test(f)) back = true;
    try {
      if (store === "spk") {
        // 地図の位置：同じ名前の場所が過去の予約に位置つきで残っていればそれを使う。無ければ古いピンを消す（場所未登録→お客様にピンのお願い）
        let la: number | null = null, ln: number | null = null;
        if (/_place$/.test(f)) { const k = f === "del_place" ? "del" : "col"; try {
          // 間違いを出さない：同じ名前の場所の過去の位置が2件以上あり、全部が200m以内に集まっている時だけ使う（1件だけ・ばらつく時は使わない）
          const H2 = (await get("reservations", `${k}_place=eq.${encodeURIComponent(v)}&${k}_lat=not.is.null&id=neq.${encodeURIComponent(rid)}&select=${k}_lat,${k}_lng&order=lend_date.desc&limit=10`)).map((h: any) => [+h[k + "_lat"], +h[k + "_lng"]]).filter((x: number[]) => x[0] && x[1]);
          if (H2.length >= 2 && H2.every((x: number[]) => kmFrom(x[0], x[1], H2[0][0], H2[0][1]) <= 0.2)) { la = H2[0][0]; ln = H2[0][1]; }
        } catch (_) { /* 位置なし */ } }
        await rpcMain("spk_apply_mypage_change", { p_res: rid, p_field: f, p_val: v, p_actor: actor, p_change_id: null, p_lat: la, p_lng: ln });
        if (/_place$/.test(f)) { const k = f === "del_place" ? "del" : "col"; if (la == null) { const okPin = await patch("reservations", `id=eq.${encodeURIComponent(rid)}`, { [k + "_lat"]: null, [k + "_lng"]: null }).then(() => true).catch(() => false); if (!okPin) err.push(`地図：古いピンを消せなかった（場所は変わったのにピンが古いまま＝人がピンを直してください）`); else done.push(`地図：同じ場所の位置が見つからないので古いピンを消した（お客様にマイページでピンをお願い）`); } else done.push(`地図：過去の予約で同じ場所の位置が一致していたので、その位置にした`); }
      }
      else if (store === "nha") await rpcMain("nha_apply_mypage_change", { p_res: rid, p_field: f, p_val: v, p_actor: actor, p_change_id: null });
      else {
        // 高松：受け取り方で変える時刻を決める。空港送迎（行き PU・帰り BD）の時だけ、送迎の時刻（9:00〜18:50）を変える。来店・店舗返却は人へ
        const go = f === "lend_time", pu = go ? String(R.visit_type || "") === "PU" : String(R.return_type || "") === "BD"; // 受け取り方がはっきり「空港送迎」の時だけ（時刻だけ入っていて種類が空のものは人へ）
        if (!pu) throw new Error(`${go ? "行き" : "帰り"}の受け取り方が「空港送迎」になっていない予約（${String((go ? R.visit_type : R.return_type) || "未登録")}）なので、チャットからは時刻を変えない（人が変える）`);
        if (mins(v) < 9 * 60 || mins(v) > 18 * 60 + 50) throw new Error(`${v} は送迎の時間外（9:00〜18:50）`);
        await rpcB("bt_apply_mypage_change", { p_res: rid, p_field: go ? "pickup" : "dropoff", p_val: v, p_actor: actor, p_change_id: null, p_flight: null });
      }
      done.push(`${JP[f]}：${oldOf(f) || "—"} → ${v}`);
    } catch (e) { err.push(`${JP[f]}：${String((e as Error).message || e)}`); }
  }
  // ════ ずれの確かめ（2026-11-14 nosh「情報乖離の防止は必須」）════
  //   ① 札幌：送迎タスク（s-d-／s-c-）は予約番号を持たない写しなので、ここで同じ時間・場所にそろえる（変更前と同じ値の時だけ）
  //   ② 3店：変えた後に読み直し、予約の値＝変えた値、タスクの実際の値＝予約の値（hdm_one_value_check）を確かめる。1つでも違えば ✅ を出さず人へ
  const chk: string[] = [];
  if (store === "spk") for (const c of ch) {
    const f = String(c.field); if (!done.some((d) => d.startsWith(JP[f] + "："))) continue;
    const kind = /^(lend_time|del_place)$/.test(f) ? "d" : "c", fld = /_time$/.test(f) ? "time" : "place";
    try {
      const r = String(await rpcMain("omni_shuttle_sync", { p_rid: rid, p_kind: kind, p_field: fld, p_old: oldOf(f), p_actor: actor })).replace(/"/g, "");
      if (r === "ok") done.push(`送迎タスク：${JP[f]}を同じ値にそろえた`);
      else if (r === "custom") chk.push(`送迎タスクの${fld === "time" ? "時間" : "場所"}が元から別の値（人が決めた値）なので変えていない＝送迎の担当と確認してください`);
      else if (r !== "none") chk.push(`送迎タスクの${fld === "time" ? "時間" : "場所"}をそろえられなかった（${r}）`);
    } catch (e) { chk.push(`送迎タスクをそろえられなかった：${String((e as Error).message || e).slice(0, 80)}`); }
  }
  if (done.length) try {
    const want = (f: string) => { const c = ch.find((x: any) => String(x.field) === f); return c ? (/_time$/.test(f) ? hm(c.value) : String(c.value).trim().slice(0, 120)) : null; };
    const R2 = store === "spk" ? (await get("reservations", `id=eq.${encodeURIComponent(rid)}&select=lend_time,return_time,del_time,col_time,del_place,col_place&limit=1`))[0]
      : store === "nha" ? (await get("nha_reservations", `id=eq.${encodeURIComponent(rid)}&select=start_time,end_time,del_time,col_time,del_place,col_place&limit=1`))[0]
      : (await getB("bt_reservations", `id=eq.${encodeURIComponent(rid)}&select=pickup_time,dropoff_time&limit=1`))[0];
    // 予約の置き場所を全部見る（札幌 del_time と lend_time、那覇 del_time と start_time … のどれか1つでも違えばずれ）
    const cols = (f: string) => store === "tkm" ? [f === "lend_time" ? "pickup_time" : "dropoff_time"] : f === "lend_time" ? ["del_time", store === "spk" ? "lend_time" : "start_time"] : f === "return_time" ? ["col_time", store === "spk" ? "return_time" : "end_time"] : [f];
    for (const c of ch) {
      const f = String(c.field), w = want(f); if (w == null || !done.some((d) => d.startsWith(JP[f] + "："))) continue;
      for (const k of cols(f)) { const got = /_time$/.test(f) ? hm(R2[k]) : String(R2[k] ?? "").trim(); if (got !== w) chk.push(`予約の${JP[f]}（${k}）が ${got || "空"}（${w} になっていない）`); }
    }
    const V = store === "tkm" ? JSON.parse(await rpcB("hdm_one_value_check", {}) || "[]") : await rpcMain("hdm_one_value_check", {});
    for (const x of (Array.isArray(V) ? V : []).filter((x: any) => String(x.res_id) === rid)) chk.push(`タスク ${x.task_id} の${x.field === "time" ? "時間" : "場所"}が ${x.task_v || "空"}（予約は ${x.res_v || "空"}）`);
  } catch (e) { chk.push(`変えた後の確かめができなかった：${String((e as Error).message || e).slice(0, 80)}`); }
  for (const x of chk) err.push("ずれ：" + x);
  const people = await legPeople(store, rid, back).catch(() => [] as string[]);
  const head = !err.length ? `【${ST_JP[store]}｜変更しました】✅ チャットの返事どおり、予約・タスク・マイページを変え、全部同じ値になっているのを確かめました` : `【${ST_JP[store]}｜変更しました・要確認】⚠️ 変えましたが、下の「⚠️」が残っています。人が確かめて直してください`;
  const lines = [err.length && !done.length ? `【${ST_JP[store]}｜変更できません】⚠️ チャットで約束した変更を予約に反映できませんでした（人が直してください）` : head,
    `📄 予約 ${rid}（${String(R.name || "お客様")}様）`, ...done.map((d) => "🔁 " + d), ...err.map((d) => "⚠️ " + d),
    `👷 知らせる人：${people.length ? people.join("／") : "担当なし（割り当てる人に確認）"}`, `🙋 承認：${by || "—"}（オムニが返事を送り、反映しました）`];
  await post(OPS_CH[store], lines.join("\n"));
  return { ok: !err.length, done, err, people };
}

async function chgList(ids?: number[]) {
  const q = ids && ids.length ? `id=in.(${ids.map(Number).filter(Boolean).join(",")})` : `status=eq.requested&store=in.(spk,nha)&field=in.(${CHG_F.join(",")})`;
  const rows = await get("mypage_changes", `${q}&select=id,store,reservation_id,field,old_value,new_value,payload,status,created_at&order=id.asc&limit=60`);
  const out: Record<string, any> = {};
  for (const c of rows) {
    if (c.status !== "requested") continue;
    let s: any = null; try { s = await chgSuggest(c); } catch (e) { s = { verdict: "human", ask: "", why: ["オムニが判断できなかった：" + String((e as Error).message || e).slice(0, 80)] }; }
    if (!s) continue;
    out[c.id] = s;
    await saveSug(String(c.id), c.store, c.reservation_id, s);
  }
  if (!ids) { // 本部の一覧だけ：高松も
    try { await tkmReconcile(); } catch (_) { /* 記録は次の読み込みで */ }
    const T = await getB("bt_reservation_changes", `status=eq.requested&change_type=in.(${TKM_F.join(",")})&select=id,reservation_id,change_type,new_value,old_value,payload,status,changed_at&order=id.asc&limit=60`);
    for (const c of T) {
      let s: any = null; try { s = await chgSuggestTkm(c); } catch (e) { s = { verdict: "human", ask: "", why: ["オムニが判断できなかった：" + String((e as Error).message || e).slice(0, 80)] }; }
      out["tkm:" + c.id] = s; await saveSug("tkm:" + c.id, "tkm", String(c.reservation_id), s);
    }
  }
  return out;
}

// ════ 見張り（2026-11-14 nosh「２重３重で対策を　OMNI止まったらスタッフは動きを把握できなくなる」）════
//   ① 依頼を受けた関数：オムニが8秒で答えなければ、元の文（⚠️オムニ未判断）で社員の部屋へ必ず出す
//   ② ここ（5分ごと・Supabase の cron から。Mac mini が止まっても動く）：オムニの案が付かないまま5分たった時間・場所の依頼を社員の部屋へ
//   ③ ここ：Mac mini のオムニ（チャットの案）の心拍が15分止まったら、開発と店の部屋へ「オムニが止まっている・チャットは人が返事を」
//   同じものは1回だけ（omni_watch_sent）。お客様には何も送らない
const OPS_CH: Record<string, string> = { spk: "C0AS5K1JZNJ", nha: "C06L91W6T08", tkm: "C0BFMBLEJGZ" }; // 高松＝BUDDICA の #operation-高松空港店（DB関数 mpremind_slack_post_buddica で送る）
const DEV_CH = "C07B5G3PV7C";
const ST_JP: Record<string, string> = { spk: "札幌", nha: "那覇", tkm: "高松" };
async function post(ch: string, text: string) {
  if (ch === OPS_CH.tkm) { // 高松は別のSlack（BUDDICA）。届かなければ開発の部屋へ
    try { const r = await fetch(`${SB}/rest/v1/rpc/mpremind_slack_post_buddica`, { method: "POST", headers: H, body: JSON.stringify({ p_channel: ch, p_text: text }) }); if (r.ok) return true; } catch (_) { /* 下へ */ }
    ch = DEV_CH;
  }
  if (!SLACK) return false;
  try { const r = await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${SLACK}`, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ channel: ch, text }) }); return (await r.json()).ok === true; } catch (_) { return false; }
}
async function markSent(refs: string[]): Promise<string[]> { // まだ送っていないものだけ返す（入れられたもの＝新しいもの）
  if (!refs.length) return [];
  const r = await fetch(`${SB}/rest/v1/omni_watch_sent?on_conflict=ref`, { method: "POST", headers: { ...H, Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(refs.map((ref) => ({ ref }))) });
  if (!r.ok) return [];
  return (await r.json()).map((x: any) => String(x.ref));
}
async function watch() {
  const now = Date.now(), t5 = new Date(now - 5 * 60e3).toISOString(), t24 = new Date(now - 24 * 3600e3).toISOString();
  const out: Record<string, number> = { chg: 0, tkm: 0, bot: 0 };
  // ② 時間・場所の依頼（札幌・那覇）
  const C = await get("mypage_changes", `status=eq.requested&field=in.(${CHG_F.join(",")})&created_at=lt.${t5}&created_at=gt.${t24}&select=id,store,reservation_id,field,old_value,new_value&order=id.asc&limit=100`);
  const T = await getB("bt_reservation_changes", `status=eq.requested&change_type=in.(${TKM_F.join(",")})&changed_at=lt.${t5}&changed_at=gt.${t24}&select=id,reservation_id,change_type,old_value,new_value&order=id.asc&limit=100`);
  // 札幌の「受け取り方」は自由文で、受けた時に元の知らせが出ている（オムニに回さない種類）→ 見張りの対象外（二重に出さない）
  for (let i = C.length - 1; i >= 0; i--) if (C[i].store === "spk" && C[i].field === "method") C.splice(i, 1);
  const keys = [...C.map((c: any) => String(c.id)), ...T.map((c: any) => "tkm:" + c.id)];
  const has = new Set(keys.length ? (await get("omni_suggestions", `kind=eq.chg&ref_id=in.${inList(keys)}&select=ref_id`)).map((x: any) => String(x.ref_id)) : []);
  const miss = [...C.filter((c: any) => !has.has(String(c.id))).map((c: any) => ({ key: String(c.id), store: c.store, rid: c.reservation_id })), ...T.filter((c: any) => !has.has("tkm:" + c.id)).map((c: any) => ({ key: "tkm:" + c.id, store: "tkm", rid: c.reservation_id }))];
  const fresh = new Set(await markSent(miss.map((m) => "chg:" + m.key)));
  // ★2026-11-15 nosh「意味不明」：まとめて「判断していない依頼 N件」ではなく、1件ずつ「だれの・何の依頼か／案が遅れた理由／見張りが代わりに出した案／人がやること」を出す
  for (const m of miss) {
    if (!fresh.has("chg:" + m.key)) continue;
    const st = m.store, bk = st === "tkm" ? "hdm_tkm" : "hdm_" + st;
    const c = st === "tkm" ? T.find((x: any) => "tkm:" + x.id === m.key) : C.find((x: any) => String(x.id) === m.key);
    let S: any = null, err = "";
    try {
      const full = st === "tkm" ? (await getB("bt_reservation_changes", `id=eq.${c.id}&select=id,reservation_id,change_type,new_value,old_value,payload,status,changed_at&limit=1`))[0] : (await get("mypage_changes", `id=eq.${c.id}&select=id,store,reservation_id,field,old_value,new_value,payload,status,note,created_at&limit=1`))[0];
      S = st === "tkm" ? await chgSuggestTkm(full) : await chgSuggest(full);
      if (S) await saveSug(m.key, st, String(m.rid), S);
    } catch (e) { err = String((e as Error).message || e).slice(0, 80); }
    const R = st === "spk" ? (await get("reservations", `id=eq.${encodeURIComponent(m.rid)}&select=name&limit=1`).catch(() => []))[0] : st === "nha" ? (await get("nha_reservations", `id=eq.${encodeURIComponent(m.rid)}&select=name&limit=1`).catch(() => []))[0] : (await getB("bt_reservations", `id=eq.${encodeURIComponent(m.rid)}&select=name&limit=1`).catch(() => []))[0];
    const FJ: Record<string, string> = { lend_time: st === "spk" ? "お届けの時間" : "貸出の時間", return_time: st === "spk" ? "回収の時間" : "返却の時間", del_place: "お届けの場所", col_place: "回収の場所", method: "受け取り方", ready: "早め回収", mp_pickup: "空港お迎えの時刻", mp_dropoff: "空港へお送りの時刻" };
    const fld = String(c.field || c.change_type || "");
    const same = st !== "tkm" ? C.filter((x: any) => x.reservation_id === m.rid && String(x.id) !== m.key) : [];
    const ok = S && S.verdict !== "human" && S.ask;
    // ★2026-11-15 nosh「シンプルに必要情報だけ」「判断理由は必要」：依頼カードと同じ短い形
    const nm0 = String((R || {}).name || "お客様").trim();
    await post(OPS_CH[st] || DEV_CH, [
      `【${ST_JP[st] || st}｜${FJ[fld] || fld}】${/様$/.test(nm0) ? nm0 : nm0 + " 様"} ${m.rid}`,
      `${String(c.old_value || "").slice(0, 40) ? String(c.old_value).slice(0, 40) + " → " : ""}${String(c.new_value || "").slice(0, 60)}`,
      "", // ★2026-11-15 nosh「カテゴリごとに空白=段落をつけて」
      ok ? `🤖 ${String(S.ask).slice(0, 200)}` : `🙋 オムニは決められません。社員が決めてください`,
      "",
      "🔎 判断理由",
      ...((S && Array.isArray(S.why) ? S.why.slice(0, 4).map((w: unknown) => "・" + String(w)) : []) as string[]),
      ...(err ? [`・判断の途中で止まった：${err}`] : []),
      "・受けた時に案が付かず、見張りが代わりに判断",
      ...(same.length ? [`・同じお客様の依頼がほかに${same.length}件（${same.map((x: any) => FJ[x.field] || x.field).join("・")}）`] : []),
      "",
      TH_RULE,
      `🔗 <https://nosh2318.github.io/spk-task/mypage-active.html?tab=action&bucket=${bk}&rid=${encodeURIComponent(m.rid)}|承認画面>`,
    ].join("\n"));
    out[st === "tkm" ? "tkm" : "chg"] += 1;
  }
  // ③ Mac mini のオムニ（チャットの案）の心拍
  const hb = (await get("cli_heartbeat", `id=eq.omni_bot&select=beat_at&limit=1`))[0];
  if (hb && now - Date.parse(hb.beat_at) > 15 * 60e3) {
    const hour = new Date(now + 9 * 3600e3).toISOString().slice(0, 13);
    if ((await markSent(["bot:" + hour])).length) {
      const mins = Math.round((now - Date.parse(hb.beat_at)) / 60e3);
      const txt = [`【本部｜システム／ボット・サーバー】⚠️ オムニ（チャットの案）が${mins}分止まっています`, "お客様のチャットにオムニの案が付きません。チャットは人が本部のチャット管理から返事してください。Mac mini のボットを確かめてください", "👷 本部", "🔗 https://nosh2318.github.io/spk-task/hq.html#mypage"].join("\n");
      await post(DEV_CH, txt); await post(OPS_CH.spk, txt); await post(OPS_CH.nha, txt); await post(OPS_CH.tkm, txt);
      out.bot = mins;
    }
  }
  return out;
}

// ════ ⑤ 準備が足りない：オムニの提案「〇〇様に〜のお願いを送っていいですか？」（2026-11-14 nosh「オムニの案を残りのカードへ広げる」）════
//   本部の「やること」の準備が足りないカード（期限を過ぎても免許証・場所・便名・決済が足りない等）に、オムニが送る文と送り先まで決めて聞く。
//   社員が「はい」→ その場でお客様へ送る（那覇・札幌＝LINE→なければメール→楽天は楽天の画面／高松＝メール→楽天は楽天の画面）。
//   今の通知・カードはそのまま（並べて出し、採用率が上がってから元を止める）。記録は omni_decisions（kind=prep）
const FUNC_SECRET = Deno.env.get("FUNC_SECRET") || "";
const RESEND_KEY = Deno.env.get("HDM_RESEND_API_KEY") || Deno.env.get("RESEND_API_KEY") || "";
const MY_URL: Record<string, string> = { spk: "https://nosh2318.github.io/spk-task/my.html?t=", nha: "https://nosh2318.github.io/naha-project/my-nha.html?t=", tkm: "https://nosh2318.github.io/spk-task/my-tkm.html?t=" };
const BRAND: Record<string, string> = { spk: "HANDYMAN札幌", nha: "HANDYMAN那覇", tkm: "HANDYMAN高松空港店" };
const MAIL_OK = (m: string) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(m) && !/@(.*\.)?(rakuten\.co\.jp|rakuten\.com)$/i.test(m);
const PREP_NEED = new Set(["免許証", "じゃらん決済", "到着便名", "お届け場所", "マイページを開く"]);
const jmd = (d: string) => { const m = String(d || "").match(/^\d{4}-(\d{2})-(\d{2})/); if (!m) return ""; const t = new Date(d.slice(0, 10) + "T00:00:00Z"); return `${+m[1]}/${+m[2]}(${"日月火水木金土"[t.getUTCDay()]})`; };
async function prepResv(store: string, rid: string): Promise<any> {
  const sel = "id,name,status,tel,mail,ota,mypage_token";
  if (store === "tkm") return (await getB("bt_reservations", `id=eq.${encodeURIComponent(rid)}&select=${sel},start_date,brand&limit=1`))[0] || null;
  const r = (await get(store === "nha" ? "nha_reservations" : "reservations", `id=eq.${encodeURIComponent(rid)}&select=${sel},${store === "nha" ? "start_date" : "lend_date"}&limit=1`))[0];
  return r ? { ...r, start_date: r.start_date || r.lend_date } : null;
}
function prepText(store: string, R: any, need: string[], url: string): string {
  const open = need.includes("マイページを開く"), items = need.filter((n) => n !== "マイページを開く");
  const nm = String(R.name || "").trim() ? `${String(R.name).trim()}様` : "お客様";
  const body = open && !items.length
    ? `ご出発（${jmd(R.start_date)}）の前に、マイページでご準備のご確認をお願いいたします。まだ一度も開かれていないようです。`
    : `ご出発（${jmd(R.start_date)}）のご準備で、まだ「${items.join("・")}」をいただいておりません。お手数ですが、下記のマイページからご対応をお願いいたします。`;
  return `【${BRAND[store]}】${nm}\n${body}\n${url}`;
}
async function prepSuggest(store: string, rid: string, need0: string[]) {
  const need = [...new Set(need0.map(String).filter((n) => PREP_NEED.has(n)))];
  const R = await prepResv(store, rid);
  if (!R) return { verdict: "human", ask: "", why: ["予約が見つからない"] };
  if (/cancel|キャンセル/i.test(String(R.status || ""))) return { verdict: "human", ask: "", why: ["キャンセル済みの予約"] };
  if (store === "tkm" && R.brand !== "HDM") return { verdict: "human", ask: "", why: ["BUDDICA の予約（HANDYMAN 名では送らない）"] };
  if (!need.length) return { verdict: "human", ask: "", why: ["足りない物が読めない"] };
  const why: string[] = [`足りない：${need.join("・")}`, `出発 ${jmd(R.start_date)}`];
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const days = Math.round((Date.parse(String(R.start_date).slice(0, 10)) - Date.parse(today)) / 864e5);
  if (days < 0) return { verdict: "human", ask: "", why: why.concat(["出発日を過ぎている"]) };
  // 24時間以内にオムニから送った催促があれば、重ねて送らない
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  const prev = await get("omni_decisions", `kind=eq.prep&store=eq.${store}&reservation_id=eq.${encodeURIComponent(rid)}&outcome=eq.same&decided_at=gte.${since}&select=decided_at&limit=1`).catch(() => []);
  if (prev.length) return { verdict: "human", ask: "", why: why.concat(["24時間以内にお願いを送ったばかり → 電話か受け渡しで確認"]) };
  if (!R.mypage_token) return { verdict: "human", ask: "", why: why.concat(["マイページのURLが無い"]) };
  const mail = String(R.mail || "").trim().toLowerCase(), rak = /楽天/.test(String(R.ota || ""));
  let via = "";
  if (store !== "tkm") via = "LINE（つないでいなければメール）";
  else if (MAIL_OK(mail)) via = "メール";
  else if (rak) via = "楽天の画面からのメール";
  if (!via) return { verdict: "human", ask: "", why: why.concat([R.tel ? "メールもLINEも無い → 電話で聞いてカルテに入力" : "連絡先が無い → 受け渡しで確認"]) };
  if (days <= 1 && R.tel) why.push("出発が明日以内：送っても見ない時は電話");
  const text = prepText(store, R, need, MY_URL[store] + R.mypage_token);
  const nm = String(R.name || "").trim() || "お客様";
  return { verdict: "ok", ask: `${nm}様に、${via}で「${need.join("・")}」のお願いを送っていいですか？`, why, via, text };
}
async function sendGuest(store: string, rid: string, action: string, text: string, subj?: string): Promise<string> {
  if (store === "spk" || store === "nha") {
    const x = await fetch(`${SB}/functions/v1/line-push`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret: FUNC_SECRET, store, resv_no: rid, action, message: text }) });
    const j: any = await x.json().catch(() => null);
    if (j && j.ok) return String(j.channel || "line");
    throw new Error("送れませんでした（" + (j ? (j.reason || j.error || "ng") : "http" + x.status) + "）");
  }
  const b = (await getB("bt_reservations", `id=eq.${encodeURIComponent(rid)}&select=id,mail,ota&limit=1`))[0];
  if (!b) throw new Error("予約が見つからない");
  const subject = subj || "【HANDYMAN】ご出発前のご準備のお願い", to = String(b.mail || "").trim().toLowerCase();
  const body = text + "\n\n――――――――\nHANDYMAN 高松空港店\n※このメールは送信専用です。ご質問はマイページの「聞く」からどうぞ。";
  if (MAIL_OK(to)) {
    if (!RESEND_KEY) throw new Error("メールの鍵が無い");
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ from: "HANDYMAN 高松空港店 <reserve@rent-handyman.com>", to: [to], reply_to: "reserve@rent-handyman.com", subject, text: body }) });
    const ok = r.ok, err = ok ? null : (await r.text()).slice(0, 300);
    await ins("hdm_notifications", { store: "tkm", resv_no: rid, action, to_email: to, subject, body, is_test: false, sent: ok, sent_at: ok ? new Date().toISOString() : null, error: err }).catch(() => {});
    if (!ok) throw new Error("メールが送れませんでした");
    return "mail";
  }
  if (/楽天/.test(String(b.ota || ""))) { await ins("rax_outbox", { store: "tkm", resv_no: rid, kind: action, subject, body }); return "rakuten"; }
  throw new Error("連絡先が無い");
}
const prepKey = (store: string, rid: string) => `prep:${store}:${rid}:${new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)}`;
async function prepAsk(items: any[]) {
  const out: Record<string, any> = {};
  for (const it of items.slice(0, 40)) {
    const store = ["spk", "nha", "tkm"].includes(it.store) ? it.store : "", rid = String(it.rid || "");
    if (!store || !rid) continue;
    let s: any; try { s = await prepSuggest(store, rid, Array.isArray(it.need) ? it.need : []); } catch (e) { s = { verdict: "human", ask: "", why: ["オムニが判断できなかった：" + String((e as Error).message || e).slice(0, 80)] }; }
    out[store + "|" + rid] = s;
    try { await fetch(`${SB}/rest/v1/omni_suggestions?on_conflict=kind,ref_id`, { method: "POST", headers: { ...H, Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ kind: "prep", ref_id: prepKey(store, rid), store, reservation_id: rid, verdict: s.verdict, ask: s.ask, why: s.why, alt: s.text || null, reason: s.via || null, updated_at: new Date().toISOString() }) }); } catch (_) { /* 提案は出す */ }
  }
  return out;
}
// 社員の「はい／いいえ」。はい＝その場で作り直した文（画面に出したものと同じ決まり）を送る。押した人の名前を残す
async function prepDecide(p: any) {
  const store = ["spk", "nha", "tkm"].includes(p.store) ? p.store : "", rid = String(p.rid || "");
  const name = String(p.actor_name || "").replace(/[\s:]+/g, " ").trim().slice(0, 30);
  if (!store || !rid) return { ok: false, error: "予約が分かりません" };
  if (!name) return { ok: false, error: "承認する人の名前を入れてください" };
  const s: any = await prepSuggest(store, rid, Array.isArray(p.need) ? p.need : []);
  const yes = p.outcome === "same";
  if (yes && (s.verdict !== "ok" || !s.text)) return { ok: false, error: "いまは送れません：" + (s.why || []).slice(-1).join("") };
  let ch = "";
  if (yes) ch = await sendGuest(store, rid, "mypage_prep", s.text);
  const now = new Date().toISOString();
  await ins("omni_decisions", { kind: "prep", store, ref_id: prepKey(store, rid), reservation_id: rid, proposal: s.ask ? s.ask + "\n" + (s.text || "") : (s.why || []).join("／"), final: yes ? s.text : null, outcome: yes ? "same" : "rejected", conf: s.verdict === "ok" ? "go" : "human", conf_reason: (s.why || []).join("／").slice(0, 300), via: "admin", decided_by: "admin:" + name, proposed_at: now, decided_at: now });
  return { ok: true, sent: ch };
}

// ════ お金（未払い）カードへのオムニの案（2026-12-07 nosh）════
//   出発前＝事前決済の期限が近い案内／利用開始後（終了含む）＝決済が確認できていないのでお送りしたリンクの確認＋こちらから連絡することがある旨。
//   はい＝その場で作り直した文を送る（那覇・札幌＝LINE→メール／高松＝メール・HANDYMAN 名義のみ）。決済・金額・DB の支払い状態は触らない
// POST {admin_pin, action:"pay_ask", items:[{store,src,id}]} → {ok, map:{"store|src|id":{verdict, ask, why[], via, text}}}
// POST {admin_pin, action:"pay_decide", store, src, id, outcome:"same"|"rejected", actor_name} → はい＝お客様へ送る
const payKey = (store: string, src: string, id: string) => `pay:${store}:${src}:${id}`;
async function payRow(store: string, src: string, id: string): Promise<any> {
  const e = encodeURIComponent(id);
  if (src === "extra") {
    const r = store === "tkm"
      ? (await getB("bt_extra_payments", `id=eq.${e}&select=id,reservation_id,kind,detail,amount,status,square_url&limit=1`))[0]
      : (await get("mypage_extra_payments", `id=eq.${e}&store=eq.${store}&select=id,reservation_id,kind,detail,amount,status,square_url&limit=1`))[0];
    const KJ: Record<string, string> = { unpaid_delivery: "お届け", option: "シート", insurance: "補償", method: "受け取り方" };
    return r ? { rid: String(r.reservation_id), detail: (KJ[String(r.kind)] || "追加分") + "の追加料金", amount: +r.amount || 0, ok: r.status === "unpaid" || r.status === "link_failed", url: r.square_url || "" } : null;
  }
  if (src === "jalan") {
    if (store === "tkm") {
      const r = (await getB("bt_reservations", `id=eq.${e}&select=id,price,amount,paid,pay_url&limit=1`))[0];
      return r ? { rid: String(r.id), detail: "事前決済", amount: +(r.price || r.amount) || 0, ok: r.paid === false, url: r.pay_url || "" } : null;
    }
    const r = (await get(store === "nha" ? "nha_jalan_payments" : "jalan_payments", `id=eq.${e}&select=id,reservation_id,amount,status,square_payment_url&limit=1`))[0];
    return r ? { rid: String(r.reservation_id), detail: "事前決済", amount: +r.amount || 0, ok: r.status === "email_sent" || r.status === "link_created", url: r.square_payment_url || "" } : null;
  }
  return null;
}
async function payResv(store: string, rid: string): Promise<any> {
  const e = encodeURIComponent(rid);
  if (store === "tkm") return (await getB("bt_reservations", `id=eq.${e}&select=id,name,status,tel,mail,ota,brand,start_date,end_date&limit=1`))[0] || null;
  const r = (await get(store === "nha" ? "nha_reservations" : "reservations", `id=eq.${e}&select=id,name,status,tel,mail,ota,${store === "nha" ? "start_date,end_date" : "lend_date,return_date"}&limit=1`))[0];
  return r ? { ...r, start_date: r.start_date || r.lend_date, end_date: r.end_date || r.return_date } : null;
}
async function paySuggest(store: string, src: string, id: string) {
  const row = await payRow(store, src, id);
  if (!row) return { verdict: "human", ask: "", why: ["支払いの記録が見つからない"] };
  if (!row.ok) return { verdict: "human", ask: "", why: ["もう支払い済み（または取り消し済み）"] };
  const R = await payResv(store, row.rid);
  if (!R) return { verdict: "human", ask: "", why: ["予約が見つからない"] };
  if (/cancel|キャンセル/i.test(String(R.status || ""))) return { verdict: "human", ask: "", why: ["キャンセル済みの予約"] };
  if (store === "tkm" && R.brand !== "HDM") return { verdict: "human", ask: "", why: ["BUDDICA の予約（HANDYMAN 名では送らない）"] };
  if (!row.url) return { verdict: "human", ask: "", why: ["お支払いリンクが無い → リンクを作り直してから"] };
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const pre = String(R.start_date || "").slice(0, 10) > today;
  const why: string[] = [`¥${row.amount.toLocaleString()}（${row.detail || "お支払い"}）`, pre ? `出発前（${jmd(R.start_date)}）→ 事前決済のお願い` : "利用開始後 → 決済が確認できていない旨の確認"];
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  const prev = await get("omni_decisions", `kind=eq.pay&store=eq.${store}&ref_id=eq.${encodeURIComponent(payKey(store, src, id))}&outcome=eq.same&decided_at=gte.${since}&select=decided_at&limit=1`).catch(() => []);
  if (prev.length) return { verdict: "human", ask: "", why: why.concat(["24時間以内にお願いを送ったばかり → 電話か受け渡しで確認"]) };
  const mail = String(R.mail || "").trim().toLowerCase(), rak = /楽天/.test(String(R.ota || ""));
  let via = "";
  if (store !== "tkm") via = "LINE（つないでいなければメール）";
  else if (MAIL_OK(mail)) via = "メール";
  else if (rak) via = "楽天の画面からのメール";
  if (!via) return { verdict: "human", ask: "", why: why.concat([R.tel ? "メールもLINEも無い → 電話でご案内" : "連絡先が無い"]) };
  const nm = String(R.name || "").trim() ? `${String(R.name).trim()}様` : "お客様";
  const what = row.detail ? `${row.detail}（¥${row.amount.toLocaleString()}）` : `¥${row.amount.toLocaleString()}`;
  const text = pre
    ? `【${BRAND[store]}】${nm}\nご出発（${jmd(R.start_date)}）の事前決済のご期限が近くなっております。事前にお支払いいただきますと、当日スムーズにお車をお貸し出しできます。お手数ですが、下記のリンクよりお手続きをお願いいたします。\n${row.url}`
    : `【${BRAND[store]}】${nm}\nご利用ありがとうございます。${what}のお支払いが、まだ確認できておりません。先にお送りしたお支払いリンク（${row.url}）のご確認をお願いいたします。\nなお、こちらからお電話・チャット等でご連絡、ご確認をさせていただく場合がございます。`;
  const nm2 = String(R.name || "").trim() || "お客様";
  return { verdict: "ok", ask: `${nm2}様に、${via}で${pre ? "事前決済のお願い" : "お支払い確認のお願い"}を送っていいですか？`, why, via, text, rid: row.rid };
}
async function payAsk(items: any[]) {
  const out: Record<string, any> = {};
  for (const it of items.slice(0, 40)) {
    const store = ["spk", "nha", "tkm"].includes(it.store) ? it.store : "", src = ["extra", "jalan"].includes(it.src) ? it.src : "", id = String(it.id || "");
    if (!store || !src || !id) continue;
    let s: any; try { s = await paySuggest(store, src, id); } catch (e) { s = { verdict: "human", ask: "", why: ["オムニが判断できなかった：" + String((e as Error).message || e).slice(0, 80)] }; }
    out[store + "|" + src + "|" + id] = s;
  }
  return out;
}
async function payDecide(p: any) {
  const store = ["spk", "nha", "tkm"].includes(p.store) ? p.store : "", src = ["extra", "jalan"].includes(p.src) ? p.src : "", id = String(p.id || "");
  const name = String(p.actor_name || "").replace(/[\s:]+/g, " ").trim().slice(0, 30);
  if (!store || !src || !id) return { ok: false, error: "支払いが分かりません" };
  if (!name) return { ok: false, error: "承認する人の名前を入れてください" };
  const s: any = await paySuggest(store, src, id);
  const yes = p.outcome === "same";
  if (yes && (s.verdict !== "ok" || !s.text)) return { ok: false, error: "いまは送れません：" + (s.why || []).slice(-1).join("") };
  let ch = "";
  if (yes) ch = await sendGuest(store, s.rid, "mypage_pay", s.text, "【HANDYMAN】お支払いのご案内");
  const now = new Date().toISOString();
  await ins("omni_decisions", { kind: "pay", store, ref_id: payKey(store, src, id), reservation_id: s.rid || null, proposal: s.ask ? s.ask + "\n" + (s.text || "") : (s.why || []).join("／"), final: yes ? s.text : null, outcome: yes ? "same" : "rejected", conf: s.verdict === "ok" ? "go" : "human", conf_reason: (s.why || []).join("／").slice(0, 300), via: "admin", decided_by: "admin:" + name, proposed_at: now, decided_at: now });
  return { ok: true, sent: ch };
}

// ════ Slack のスレッド返信で決める（2026-11-15 nosh「スレッドにスタッフが返信し完結できる手段がほしい」）════
//   店の部屋のオムニのカード（【店｜依頼に返事…】＋「予約 ID」）に社員が返信 → ここ（1分ごと・cron）が読み、承認・お断り・別の案まで決める。
//   ・「はい／OK／👍」（返信でもリアクションでも）＝オムニの案どおり。カードが「〜で承認していいですか？」の確認なので、そのまま実行
//   ・「いいえ 理由・代わり」「13時なら」など＝オムニが読み取り「〜を送っていいですか？」と聞き返す → 「はい」で送る（ボタンと同じく必ず確認を挟む）
//   ・決められるのは omni_slack_staff の社員だけ。返信はすべて omni_slack_replies に残す。承認者は「名前（Slack）」で予約の変更の記録へ
//   ・実行は本部の承認画面と同じ decide（反映・お客様への知らせ・担当の画面は今のまま）。終わったら読み直して、ずれがないかをスレッドに返す
const BT_SLACK = Deno.env.get("BT_SLACK_TOKEN") || Deno.env.get("BT_SLACK_BOT_TOKEN") || "";
const TH_WS: Record<string, string> = { spk: "H", nha: "H", tkm: "B" };
const TH_LBL: Record<string, Record<string, string>> = {
  spk: { lend_time: "お届けの時間", return_time: "回収の時間", del_place: "お届けの場所", col_place: "回収の場所", method: "受け取り方", ready: "早め回収" },
  nha: { lend_time: "貸出の時間", return_time: "返却の時間", del_place: "お届けの場所", col_place: "回収の場所", method: "受け取り方", ready: "早め回収" },
  tkm: { mp_pickup: "空港のお迎えの時間", mp_dropoff: "空港へのお送りの時間" },
};
// 別の案の文（本部の承認画面の型と同じ）
const TH_TPL: Record<string, string> = { lend_time: "{x}でしたらお届けできます", return_time: "{x}でしたら回収に伺えます", ready: "{x}前後でしたら回収に伺えます", mp_pickup: "{x}でしたら空港へお迎えに伺えます", mp_dropoff: "{x}でしたら空港までお送りできます" };
const TH_TIME = new Set(Object.keys(TH_TPL));
const TH_PLACE = new Set(["del_place", "col_place"]);
// レビュー 11/15：「了解」「👍」は見た合図で日常に使うので、決めるのは はい／OK／承認／この案で／その案で だけ。リアクションでは決めない
const TH_YES = /^(はい|ok|ｏｋ|承認|その案で|この案で)[\s。．！!、]*(です|します|でお願いします)?[\s。．！!]*$/i;
const TH_NO = /^(いいえ|いや|ng|ＮＧ|だめ|ダメ|無理|むり|お断り|断る|断って|却下|やめ)[\s。．、,:：！!]*/i;
// 入れる前（11/15 本番反映の時刻）に出ていたカードは読まない（前からある返信を今の決定として扱わない）
const TH_FROM = 1794698375; // 2026-11-14T23:19:35Z
const TH_REACT = new Set<string>();

async function sapi(st: string, method: string, params: Record<string, string>): Promise<any> {
  const tok = st === "tkm" ? BT_SLACK : SLACK; if (!tok) return { ok: false, error: "no_token" };
  try { const r = await fetch(`https://slack.com/api/${method}?` + new URLSearchParams(params), { headers: { Authorization: `Bearer ${tok}` } }); return await r.json(); } catch (e) { return { ok: false, error: String((e as Error).message || e) }; }
}
// ★2026-11-15 nosh「提案時に返信ルールを必ず全メッセに添えて」：決まった（✅）以外の返事には必ず返信のしかたを付ける
const TH_RULE = "💬 返信「はい」＝この案で／「承認」＝希望どおり／「いいえ 理由」＝お断り／「14時なら」＝別の時間（社員だけ・文を直す時は直した文をそのまま返信）";
async function sreply(st: string, ch: string, ts: string, text: string) {
  const tok = st === "tkm" ? BT_SLACK : SLACK; if (!tok) return false;
  if (!text.startsWith("✅")) text = `${text}\n\n${TH_OPEN.has(st) ? TH_RULE.replace("社員だけ・", "") : TH_RULE}`;
  try { const r = await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ channel: ch, thread_ts: ts, text }) }); return (await r.json()).ok === true; } catch (_) { return false; }
}
async function claim(row: Record<string, unknown>): Promise<boolean> { // 先に記録できた1回だけ処理する（cron が重なっても二重に決めない）
  const r = await fetch(`${SB}/rest/v1/omni_slack_replies?on_conflict=channel,reply_key`, { method: "POST", headers: { ...H, Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(row) });
  if (!r.ok) return false; return (await r.json()).length > 0;
}
async function noteReply(ch: string, key: string, b: Record<string, unknown>) { try { await patch("omni_slack_replies", `channel=eq.${ch}&reply_key=eq.${encodeURIComponent(key)}`, b); } catch (_) { /* 記録だけ */ } }
async function thSave(ch: string, ts: string, b: Record<string, unknown>) { try { await patch("omni_slack_threads", `channel=eq.${ch}&ts=eq.${ts}`, { ...b, updated_at: new Date().toISOString() }); } catch (_) { /* 次の回 */ } }

type ThChg = { id: number; key: string; field: string; newv: string; oldv: string; status: string; at: number };
async function thChgs(st: string, rid: string, cardTs: string): Promise<ThChg[]> {
  const t = Number(cardTs) * 1000, lo = new Date(t - 3 * 86400e3).toISOString(), hi = new Date(t + 20e3).toISOString(); // カードを出す直前までに来た依頼だけ（同じ予約の後のカードの件は含めない）
  if (st === "tkm") {
    const T = await getB("bt_reservation_changes", `reservation_id=eq.${encodeURIComponent(rid)}&change_type=in.(${TKM_F.join(",")})&changed_at=gte.${lo}&changed_at=lte.${hi}&select=id,change_type,new_value,old_value,status,changed_at&order=id.asc`);
    return T.map((c: any) => ({ id: Number(c.id), key: "tkm:" + c.id, field: String(c.change_type), newv: String(c.new_value || ""), oldv: String(c.old_value || ""), status: String(c.status), at: Date.parse(c.changed_at) }));
  }
  const C = await get("mypage_changes", `store=eq.${st}&reservation_id=eq.${encodeURIComponent(rid)}&field=in.(${CHG_F.join(",")})&created_at=gte.${lo}&created_at=lte.${hi}&select=id,field,new_value,old_value,status,created_at&order=id.asc`);
  return C.map((c: any) => ({ id: Number(c.id), key: String(c.id), field: String(c.field), newv: String(c.new_value || ""), oldv: String(c.old_value || ""), status: String(c.status), at: Date.parse(c.created_at) }));
}
const thLbl = (st: string, f: string) => (TH_LBL[st] || {})[f] || f;
function thTime(t: string): string { // 「13時」「13時半」「13:30」「13：00」→ 13:30
  const m = String(t).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0)).match(/(\d{1,2})\s*(?:[:：]\s*(\d{2})|時\s*(半|(\d{1,2})\s*分?)?)/);
  if (!m) return ""; const h = +m[1], mi = m[2] ? +m[2] : m[3] === "半" ? 30 : m[4] ? +m[4] : 0;
  return h >= 5 && h <= 23 && mi < 60 ? `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}` : "";
}
function thPick(open: ThChg[], t: string): { list: ThChg[]; rest: string } { // 「① …」「2 …」で1件だけ選べる
  const m = t.match(/^\s*([①②③④]|[1-4])[\s.．、)）:：]+/);
  if (!m) return { list: open, rest: t };
  const i = "①②③④".includes(m[1]) ? "①②③④".indexOf(m[1]) : +m[1] - 1;
  return { list: open[i] ? [open[i]] : [], rest: t.slice(m[0].length) };
}
const thList = (st: string, open: ThChg[]) => open.map((c, i) => `${"①②③④"[i] || i + 1} ${thLbl(st, c.field)}（希望 ${c.newv.slice(0, 40) || "—"}）`).join("\n");

// オムニの案をそのまま実行できる形に（できない件があれば null と理由）
function thFromOmni(st: string, open: ThChg[], S: Record<string, any>): { items: any[]; why: string } {
  const items: any[] = [];
  for (const c of open) {
    const s = S[c.key];
    if (!s || s.verdict === "human" || !s.ask) return { items: [], why: `${thLbl(st, c.field)}はオムニの案がありません` };
    if (s.verdict === "ok") { items.push({ id: c.id, key: c.key, field: c.field, say: `${thLbl(st, c.field)}：承認（${c.newv.slice(0, 40)}）`, body: { decision: "approved" }, swap: s.reason === "swap" ? String(s.alt || "") : "" }); continue; }
    const tm = /^\d{1,2}:\d{2}$/.test(String(s.alt || "")) ? String(s.alt) : thTime(String(s.alt || ""));
    if (s.verdict === "alt" && tm && TH_TIME.has(c.field)) { const pt = TH_TPL[c.field].replace("{x}", tm); items.push({ id: c.id, key: c.key, field: c.field, say: `${thLbl(st, c.field)}：別の案「${pt}」`, body: { decision: "proposed", reject_reason: s.reason || "full_slot", proposal_text: pt, proposal_value: tm } }); continue; }
    return { items: [], why: `${thLbl(st, c.field)}の案（${String(s.ask).slice(0, 60)}）は文を選ぶ必要があります` };
  }
  return { items, why: "" };
}

async function thDecide(st: string, id: number, b: Record<string, unknown>): Promise<{ ok: boolean; err: string }> {
  const pin = Deno.env.get("ADMIN_PIN") || "";
  const url = st === "tkm" ? `${Deno.env.get("BT_URL") || ""}/functions/v1/handyman-mypage-tkm` : `${SB}/functions/v1/handyman-mypage${st === "nha" ? "-nha" : ""}`;
  const key = st === "tkm" ? (Deno.env.get("BT_ANON_KEY") || Deno.env.get("BT_SERVICE_KEY") || "") : (Deno.env.get("SUPABASE_ANON_KEY") || SR);
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` }, body: JSON.stringify({ action: "decide", admin_pin: pin, change_id: id, ...b }), signal: AbortSignal.timeout(50000) });
    const j: any = await r.json().catch(() => ({}));
    return r.ok && !j.error ? { ok: true, err: "" } : { ok: false, err: String(j.error || r.status).slice(0, 120) };
  } catch (e) { return { ok: false, err: String((e as Error).message || e).slice(0, 120) }; }
}

async function thRun(st: string, rid: string, items: any[], name: string): Promise<string> {
  const actor = `${name}（Slack）`, out: string[] = [], bad: string[] = [];
  for (const it of items) {
    const r = await thDecide(st, it.id, { ...it.body, actor_name: actor });
    if (!r.ok) { bad.push(`${it.say} → できませんでした（${r.err}）`); continue; }
    out.push(it.say);
    if (it.swap && st !== "tkm") { const w: any = await chgSwap({ id: it.id, actor_name: actor, expect: it.swap }).catch((e) => ({ ok: false, error: String(e) })); if (w.ok) out.push(`担当を ${w.from}さん → ${w.to}さん に替えました`); else bad.push(`担当を替えられませんでした（${w.error || w.result}）。タスク画面で替えてください`); }
  }
  // 読み直し：依頼の状態がそのとおりか・予約とタスクの値がそろっているか
  const want: Record<string, string> = { approved: "approved", proposed: "proposed", rejected: "rejected" };
  try {
    const ids = items.map((i) => i.id);
    const now = st === "tkm" ? await getB("bt_reservation_changes", `id=in.(${ids.join(",")})&select=id,status`) : await get("mypage_changes", `id=in.(${ids.join(",")})&select=id,status`);
    for (const it of items) { const n = now.find((x: any) => Number(x.id) === it.id); if (n && n.status !== want[String(it.body.decision)] && !bad.some((b) => b.startsWith(it.say))) bad.push(`${thLbl(st, it.field)}の状態が「${n.status}」のまま`); }
    if (items.some((i) => i.body.decision === "approved")) {
      const V = st === "tkm" ? JSON.parse(await rpcB("hdm_one_value_check", {}) || "[]") : await rpcMain("hdm_one_value_check", {});
      for (const x of (Array.isArray(V) ? V : []).filter((x: any) => String(x.res_id) === rid)) bad.push(`ずれ：タスク ${x.task_id} の${x.field === "time" ? "時間" : "場所"}が ${x.task_v || "空"}（予約は ${x.res_v || "空"}）`);
    }
  } catch (e) { bad.push(`読み直しができませんでした：${String((e as Error).message || e).slice(0, 80)}`); }
  const head = !bad.length ? `✅ 決めました（${actor}）` : out.length ? `⚠️ 一部だけ決まりました（${actor}）。残りは承認画面でお願いします` : `⚠️ 決められませんでした（${actor}）。承認画面でお願いします`;
  const tail = !bad.length ? (items.some((i) => i.body.decision === "approved") ? "予約・タスク・マイページに反映し、お客様へ知らせました。読み直して、ずれはありません。" : "お客様へ送りました。") : "";
  return [head, ...out.map((x) => "・" + x), ...bad.map((x) => "⚠️ " + x), tail].filter(Boolean).join("\n");
}

// ★2026-11-15 nosh「高松のスレッド返信は特定人物にする必要ない」：部屋の人なら誰の返信でも決める（名前は社員表→Slack の表示名→「スタッフ」）
const TH_OPEN = new Set(["spk", "nha", "tkm"]); // ★nosh「高松 那覇 札幌 全て運用方法は統一して」＝3店とも部屋の人なら誰でも
async function thOne(st: string, ch: string, thr: any, card: any, msg: { key: string; user: string; text: string; react?: boolean; who?: string }, staff: Map<string, string>): Promise<void> {
  const name = staff.get(msg.user) || (TH_OPEN.has(st) ? (String(msg.who || "").trim() || "スタッフ") : "");
  const t = String(msg.text || "").replace(/<@[A-Z0-9]+>/g, "").replace(/\s+/g, " ").trim();
  const yes = !!msg.react || TH_YES.test(t), no = !yes && TH_NO.test(t);
  if (!(await claim({ channel: ch, reply_key: msg.key, thread_ts: card.ts, store: st, reservation_id: thr.reservation_id, slack_user: msg.user, name: name || null, is_staff: !!name, text: t.slice(0, 500), action: msg.react ? "react" : yes ? "yes" : no ? "no" : "free" }))) return;
  if (!name) { // 社員でない人：決めずに、1回だけ知らせる
    if (msg.react) return;
    const prev = await get("omni_slack_replies", `channel=eq.${ch}&thread_ts=eq.${card.ts}&slack_user=eq.${msg.user}&action=eq.not_staff&select=reply_key&limit=1`);
    await noteReply(ch, msg.key, { action: "not_staff", result: "社員でないので決めない" });
    if (!prev.length) await sreply(st, ch, card.ts, "ℹ️ ここで決められるのは社員だけです（返信は記録しました）。社員の方が「はい」で返すか、承認画面で決めてください。");
    return;
  }
  const all = await thChgs(st, thr.reservation_id, card.ts), open = all.filter((c) => c.status === "requested");
  if (!open.length) {
    await noteReply(ch, msg.key, { result: "もう決まっている" }); await thSave(ch, card.ts, { done: true, pending: null });
    if (!msg.react) await sreply(st, ch, card.ts, `ℹ️ この依頼はもう決まっています（${[...new Set(all.map((c) => c.status))].join("・") || "見つかりません"}）。`);
    return;
  }
  const pend = thr.pending && thr.pending.items ? thr.pending : null;
  // 聞き返し中の案への「はい」（リアクションはカードの案への答えとして扱う）
  if (yes && pend && !msg.react) {
    const items = pend.items.filter((i: any) => open.some((c) => c.id === i.id));
    await thSave(ch, card.ts, { pending: null });
    const res = items.length ? await thRun(st, thr.reservation_id, items, name) : "ℹ️ 聞き返していた件はもう決まっています。";
    await noteReply(ch, msg.key, { result: res.slice(0, 500) }); await sreply(st, ch, card.ts, res);
    if (!(await thChgs(st, thr.reservation_id, card.ts)).some((c) => c.status === "requested")) await thSave(ch, card.ts, { done: true });
    return;
  }
  if (yes) { // カードの案どおり
    const S = Object.fromEntries((await get("omni_suggestions", `kind=eq.chg&ref_id=in.${inList(open.map((c) => c.key))}&select=ref_id,verdict,ask,alt,reason`)).map((x: any) => [String(x.ref_id), x]));
    const plan = thFromOmni(st, open, S);
    if (!plan.items.length || (/^承認/.test(t) && plan.items.some((i) => i.body.decision !== "approved"))) { // 「承認」は希望どおりの意味。オムニの案が別の案の時は聞き返す
      if (/^承認/.test(t)) { // オムニの案がない時の「承認」＝お客様の希望どおり。必ず聞き返す
        const items = open.map((c) => ({ id: c.id, key: c.key, field: c.field, say: `${thLbl(st, c.field)}：承認（希望どおり ${c.newv.slice(0, 40)}）`, body: { decision: "approved" } }));
        await thSave(ch, card.ts, { pending: { items, by: name, at: new Date().toISOString() } });
        await noteReply(ch, msg.key, { result: "聞き返し（希望どおり承認）" });
        await sreply(st, ch, card.ts, `❓ お客様の希望どおり承認していいですか？\n${items.map((i) => "・" + i.say).join("\n")}\n「はい」で決めます。やめる時は「いいえ」。`);
        return;
      }
      await noteReply(ch, msg.key, { result: "案なし：" + plan.why });
      await sreply(st, ch, card.ts, `❓ ${plan.why}。どうするか返信してください。\n・希望どおりでよい →「承認」\n・お断り →「いいえ 理由と代わりにできること」\n・別の時間 →「13時なら」${open.length > 1 ? "\n件が複数ある時は番号を付けてください：\n" + thList(st, open) : ""}`);
      return;
    }
    await thSave(ch, card.ts, { pending: null });
    const res = await thRun(st, thr.reservation_id, plan.items, name);
    await noteReply(ch, msg.key, { result: res.slice(0, 500) }); await sreply(st, ch, card.ts, res);
    if (!(await thChgs(st, thr.reservation_id, card.ts)).some((c) => c.status === "requested")) await thSave(ch, card.ts, { done: true });
    return;
  }
  if (msg.react) return;
  if (no && pend && !t.replace(TH_NO, "").trim()) { await thSave(ch, card.ts, { pending: null }); await noteReply(ch, msg.key, { result: "聞き返しを取り消し" }); await sreply(st, ch, card.ts, "わかりました。取り消しました（まだ何も送っていません）。もう一度返信してください。"); return; }
  const { list, rest } = thPick(open, no ? t.replace(TH_NO, "") : t);
  const body = rest.trim();
  if (!list.length) { await noteReply(ch, msg.key, { result: "番号が合わない" }); await sreply(st, ch, card.ts, `❓ 番号が合いません。この中から選んでください：\n${thList(st, open)}`); return; }
  const S = Object.fromEntries((await get("omni_suggestions", `kind=eq.chg&ref_id=in.${inList(list.map((c) => c.key))}&select=ref_id,reason`)).map((x: any) => [String(x.ref_id), x]));
  let items: any[] = [], ask = "";
  const tm = no ? "" : thTime(body);
  if (no) {
    if (!body) { await noteReply(ch, msg.key, { result: "お断りの理由なし" }); await sreply(st, ch, card.ts, "❓ お断りする理由と、代わりにできることを書いてください（例：いいえ 手配ができないため。13時ならできます）"); return; }
    items = list.map((c) => ({ id: c.id, key: c.key, field: c.field, say: `${thLbl(st, c.field)}：お断り「代わりに、${body}」`, body: { decision: "rejected", reject_reason: (S[c.key] || {}).reason || "other", reject_text: "", alt_text: body } }));
    ask = `❓ お客様へ、次の内容でお断りを送っていいですか？\n${items.map((i) => "・" + i.say).join("\n")}`;
  } else if (tm) {
    const tl = list.filter((c) => TH_TIME.has(c.field));
    if (tl.length !== 1) { await noteReply(ch, msg.key, { result: "時間の件が選べない" }); await sreply(st, ch, card.ts, tl.length ? `❓ どの件の時間ですか？番号を付けて返信してください（例：1 ${body}）\n${thList(st, open)}` : "❓ この依頼は時間の件ではありません。お断りなら「いいえ 理由と代わりにできること」で返信してください。"); return; }
    const c = tl[0], pt = TH_TPL[c.field].replace("{x}", tm);
    items = [{ id: c.id, key: c.key, field: c.field, say: `${thLbl(st, c.field)}：別の案「${pt}」`, body: { decision: "proposed", reject_reason: (S[c.key] || {}).reason || "full_slot", proposal_text: pt, proposal_value: tm } }];
    ask = `❓ お客様へ、別の案「${pt}」を送っていいですか？（お客様がマイページで「この案でOK」を押すと確定します）`;
  } else if (body && list.every((c) => TH_PLACE.has(c.field))) {
    items = list.map((c) => ({ id: c.id, key: c.key, field: c.field, say: `${thLbl(st, c.field)}：今の希望はお受けできず「代わりに、${body}」`, body: { decision: "rejected", reject_reason: (S[c.key] || {}).reason || "other", reject_text: "", alt_text: body } }));
    ask = `❓ お客様へ、次の内容で返していいですか？\n${items.map((i) => "・" + i.say).join("\n")}`;
  } else {
    await noteReply(ch, msg.key, { result: "読み取れない" });
    await sreply(st, ch, card.ts, `❓ 読み取れませんでした。次のどれかで返信してください。\n・オムニの案でよい →「はい」\n・希望どおり →「承認」\n・お断り →「いいえ 理由と代わりにできること」\n・別の時間 →「13時なら」${open.length > 1 ? "\n件が複数ある時は番号を付けてください：\n" + thList(st, open) : ""}`);
    return;
  }
  await thSave(ch, card.ts, { pending: { items, by: name, at: new Date().toISOString() } });
  await noteReply(ch, msg.key, { result: "聞き返し：" + ask.slice(0, 300) });
  await sreply(st, ch, card.ts, `${ask}\n「はい」で送ります。やめる時は「いいえ」。`);
}

async function threadWatch() {
  const out: Record<string, number> = { cards: 0, replies: 0 };
  const SR_ = await get("omni_slack_staff", "active=eq.true&select=ws,slack_user,name");
  const since = String(Math.floor(Date.now() / 1000) - 3 * 86400);
  for (const st of ["spk", "nha", "tkm"]) {
    const ch = OPS_CH[st];
    const staff = new Map<string, string>(SR_.filter((x: any) => x.ws === TH_WS[st]).map((x: any) => [String(x.slack_user), String(x.name)]));
    if (!staff.size && !TH_OPEN.has(st)) continue; // 決めてよい社員がいない店は読まない（高松は誰でも決められる）
    const h = await sapi(st, "conversations.history", { channel: ch, oldest: since, limit: "200" });
    if (!h.ok) { out["err_" + st] = 1; continue; }
    const ridOf = (t: string) => { const x = t.match(/[?&](?:amp;)?rid=([A-Za-z0-9_-]+)/) || t.match(/予約\s+([A-Za-z0-9_-]+)/); return x ? x[1] : ""; };
    // ★2026-11-15 カードを短い形にした（【店｜種類】…🔎 判断理由…承認画面の rid）。前の形（【店｜依頼に返事…】予約 ID）も読む
    const cards = (h.messages || []).filter((m: any) => { const t = String(m.text || ""); return m.bot_id && Number(m.ts) >= TH_FROM && /^【[^｜】\n]+｜/.test(t) && (/^【[^｜】\n]+｜依頼に返事/.test(t) || (/^(🤖|🙋)/m.test(t) && /🔎 判断理由/.test(t)) || /mypage-active\.html\?tab=action&(?:amp;)?bucket=/.test(t)) && !!ridOf(t); });
    if (!cards.length) continue;
    const known = new Map((await get("omni_slack_threads", `channel=eq.${ch}&ts=in.${inList(cards.map((m: any) => String(m.ts)))}&select=ts,reservation_id,seen_reply,pending,done`)).map((x: any) => [String(x.ts), x]));
    for (const m of cards) {
      const ts = String(m.ts), rid = ridOf(String(m.text));
      let thr: any = known.get(ts);
      const reacts = (m.reactions || []).filter((r: any) => TH_REACT.has(String(r.name).replace(/::skin-tone-\d$/, ""))).flatMap((r: any) => (r.users || []).map(String));
      const latest = String(m.latest_reply || "");
      if (!thr) {
        if (!latest && !reacts.length) continue; // 返信もリアクションもないカードは記録しない
        thr = { reservation_id: rid, seen_reply: null, pending: null, done: false };
        await fetch(`${SB}/rest/v1/omni_slack_threads?on_conflict=channel,ts`, { method: "POST", headers: { ...H, Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ channel: ch, ts, store: st, reservation_id: rid }) });
      }
      if (thr.done) continue;
      out.cards++;
      for (const u of [...new Set(reacts as string[])]) { if (!staff.has(u) && !TH_OPEN.has(st)) continue; out.replies++; await thOne(st, ch, thr, m, { key: `${ts}:r:${u}`, user: u, text: "👍", react: true }, staff); }
      if (latest && latest !== thr.seen_reply) {
        const R = await sapi(st, "conversations.replies", { channel: ch, ts, oldest: thr.seen_reply || ts, limit: "100" });
        for (const r of (R.messages || [])) {
          if (String(r.ts) === ts || r.bot_id || r.subtype || !r.user) continue;
          if (thr.seen_reply && Number(r.ts) <= Number(thr.seen_reply)) continue;
          out.replies++;
          thr = (await get("omni_slack_threads", `channel=eq.${ch}&ts=eq.${ts}&select=reservation_id,seen_reply,pending,done&limit=1`))[0] || thr; // 聞き返しの状態を毎回読み直す
          try { await thOne(st, ch, thr, m, { key: String(r.ts), user: String(r.user), text: String(r.text || ""), who: String(r.user_profile?.display_name || r.user_profile?.real_name || "") }, staff); }
          catch (e) { await noteReply(ch, String(r.ts), { result: "エラー：" + String((e as Error).message || e).slice(0, 200) }); await sreply(st, ch, ts, "⚠️ できませんでした。承認画面でお願いします。"); }
        }
        if (R.ok) await thSave(ch, ts, { seen_reply: latest });
      }
    }
  }
  return out;
}

// ★2026-11-15 nosh「エラーになったものは全て再投稿　事実を再投稿」：反映できなかった承認を、承認した人の名前でもう一度通す（サービスキーだけ）。
//   依頼が requested のままの時だけ。結果と読み直し（ずれ）を店の部屋へ1件ずつ出す
async function redoApprove(items: any[]) {
  const out: any[] = [];
  for (const it of items.slice(0, 20)) {
    const st = String(it.store || ""), id = Number(it.id), who = String(it.actor_name || "").trim().slice(0, 30);
    if (!["spk", "nha"].includes(st) || !id || !who) { out.push({ id, ok: false, error: "店・id・名前が要る" }); continue; }
    const c = (await get("mypage_changes", `id=eq.${id}&store=eq.${st}&select=id,reservation_id,field,new_value,status&limit=1`))[0];
    if (!c) { out.push({ id, ok: false, error: "見つからない" }); continue; }
    if (c.status !== "requested") { out.push({ id, ok: false, error: "もう " + c.status }); continue; }
    const r = await thDecide(st, id, { decision: "approved", actor_name: who });
    const now = (await get("mypage_changes", `id=eq.${id}&select=status&limit=1`))[0] || {};
    const R = st === "spk" ? (await get("reservations", `id=eq.${encodeURIComponent(c.reservation_id)}&select=del_place,col_place,lend_time,return_time&limit=1`))[0] : (await get("nha_reservations", `id=eq.${encodeURIComponent(c.reservation_id)}&select=del_place,col_place,start_time,end_time&limit=1`))[0];
    const f = String(c.field), got = R && f in R ? String(R[f] ?? "").trim() : null;
    const V = await rpcMain("hdm_one_value_check", {}).catch(() => []);
    const gap = (Array.isArray(V) ? V : []).filter((x: any) => String(x.res_id) === String(c.reservation_id)).map((x: any) => `タスク ${x.task_id} の${x.field === "time" ? "時間" : "場所"}が ${x.task_v || "空"}（予約は ${x.res_v || "空"}）`);
    const same = got == null || got === String(c.new_value || "").trim();
    const ok = r.ok && now.status === "approved" && same && !gap.length;
    out.push({ id, rid: c.reservation_id, field: f, ok, status: now.status, err: r.err, same, gap });
    await post(OPS_CH[st], [`【${ST_JP[st]}｜依頼に返事】${ok ? "✅" : "⚠️"} エラーで止まっていた承認を反映し直しました${ok ? "" : "（一部できていません）"}`,
      `📄 予約 ${c.reservation_id}　${f === "del_place" ? "お届け先" : f === "col_place" ? "回収先" : f}：${String(c.new_value || "").slice(0, 60)}`,
      `🙋 承認：${who}（9時前後に押した承認。エラーで止まっていたものを同じ内容で通しました）`,
      ok ? "🔎 予約・タスク・マイページを読み直し、ずれはありません。お客様へも知らせました" : `⚠️ ${[r.err, now.status !== "approved" ? "状態 " + now.status : "", !same ? `予約の値が ${got}` : "", ...gap].filter(Boolean).join("／")}`].join("\n"));
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const p = await req.json();
    // スタッフ画面（個別URL）：自分の画面に出ている変更依頼へのオムニの提案だけ返す（staff-decide と同じ share_token で本人確認）
    if (p.action === "chg_for_staff") {
      const store = p.store === "nha" ? "nha" : "spk", tok = String(p.token || "");
      if (!/^[0-9a-f-]{20,}$/i.test(tok)) return J({ ok: false, error: "token" }, 403);
      const me = (await get(store === "nha" ? "nha_staff" : "staff", `share_token=eq.${tok}&select=name,active&limit=1`))[0];
      if (!me || me.active === false) return J({ ok: false, error: "token" }, 403);
      const ids = (Array.isArray(p.ids) ? p.ids : []).map(Number).filter(Boolean).slice(0, 40);
      const m = ids.length ? await chgList(ids) : {};
      return J({ ok: true, map: Object.fromEntries(Object.entries(m).filter(([, v]: any) => v)) });
    }
    // チャットの返事で約束した変更を反映（Mac mini のオムニから・サービスキーで呼ぶ／本部からは PIN）
    if (p.action === "chat_apply") { const au = req.headers.get("authorization") || ""; const pin = Deno.env.get("ADMIN_PIN") || ""; if (!(pin && String(p.admin_pin || "") === pin) && !(await isServiceKey(au))) return J({ ok: false, error: "auth" }, 401); return J(await chatApply(p)); }
    // 見張りは cron から（返すのは件数だけ・同じものは1回しか送らない）
    if (p.action === "watch") return J({ ok: true, ...(await watch()) });
    // Slack のスレッド返信で決める（cron から1分ごと。決めるのは omni_slack_staff の社員の返信だけ）
    if (p.action === "thread") return J({ ok: true, ...(await threadWatch()) });
    if (p.action === "redo_approve") { const au = req.headers.get("authorization") || ""; if (!(await isServiceKey(au))) return J({ ok: false, error: "auth" }, 401); return J({ ok: true, rows: await redoApprove(Array.isArray(p.items) ? p.items : []) }); }
    const PIN = Deno.env.get("ADMIN_PIN") || "";
    if (!PIN || String(p.admin_pin || "") !== PIN) return J({ ok: false, error: "pin" }, 401);
    if (p.action === "chat_list") return J({ ok: true, rows: await chatList() });
    if (p.action === "chat_decide") return J(await chatDecide(p));
    // ★2026-11-14 nosh「一次判断をOMNI→共有①社員＝Slack 共有②担当者＝個別URL→社員承認」：依頼が来た時に、受けた関数（札幌・那覇・高松）がこれを呼んで Slack の文にする
    if (p.action === "chg_ask") {
      const out: Record<string, any> = {};
      if (p.store === "tkm") {
        const ids = (Array.isArray(p.ids) ? p.ids : []).map(Number).filter(Boolean).slice(0, 10);
        const T = ids.length ? await getB("bt_reservation_changes", `id=in.(${ids.join(",")})&select=id,reservation_id,change_type,new_value,old_value,payload,status,changed_at`) : [];
        for (const c of T) { if (c.status !== "requested" || !TKM_F.includes(c.change_type)) continue; let s: any = null; try { s = await chgSuggestTkm(c); } catch (e) { s = { verdict: "human", ask: "", why: ["オムニが判断できなかった：" + String((e as Error).message || e).slice(0, 80)] }; } out[String(c.id)] = s; await saveSug("tkm:" + c.id, "tkm", String(c.reservation_id), s); }
        return J({ ok: true, map: out });
      }
      return J({ ok: true, map: await chgList(Array.isArray(p.ids) ? p.ids : []) });
    }
    if (p.action === "prep_ask") return J({ ok: true, map: await prepAsk(Array.isArray(p.items) ? p.items : []) });
    if (p.action === "prep_decide") return J(await prepDecide(p));
    if (p.action === "pay_ask") return J({ ok: true, map: await payAsk(Array.isArray(p.items) ? p.items : []) });
    if (p.action === "pay_decide") return J(await payDecide(p));
    // ★2026-11-15 nosh「回答が明確になっていないものをスタッフに提案→解決に誘導」：お客様の答えが未確定の予約（今は那覇の営業所返却後の送迎）
    if (p.action === "undecided") {
      const v = await rpcMain("hdm_undecided", { p_store: "all" });
      // ★2026-11-15 高松（BUDDICA DB）も同じ形：返却後に高松空港まで送るかが未確定の予約
      let t: any[] = []; try { const x = JSON.parse(await rpcB("bt_undecided", {})); t = Array.isArray(x) ? x : []; } catch (_) { t = []; }
      const rows = (Array.isArray(v) ? v : []).concat(t).sort((a: any, b: any) => String(a.date || "").localeCompare(String(b.date || "")) || String(a.time || "").localeCompare(String(b.time || "")));
      return J({ ok: true, rows });
    }
    if (p.action === "undecided_ask") {
      const name = String(p.actor_name || "").replace(/[\s:]+/g, " ").trim().slice(0, 30);
      if (!name) return J({ ok: false, error: "承認する人の名前を入れてください" });
      const store = String(p.store || ""), rid = String(p.rid || ""), kind = String(p.kind || "");
      const v = store === "tkm" ? JSON.parse(await rpcB("bt_mp_ask", { p_store: store, p_rid: rid, p_kind: kind, p_actor: "admin:" + name })) : await rpcMain("hdm_mp_ask", { p_store: store, p_rid: rid, p_kind: kind, p_actor: "admin:" + name });
      if (v && v.ok && !v.already) { try { await ins("omni_decisions", { kind: "ask", store, ref_id: `ask:${store}:${rid}:${kind}`, reservation_id: rid, proposal: "マイページで聞く：" + kind, final: kind, outcome: "same", conf: "go", via: "admin", decided_by: "admin:" + name }); } catch (_) { /* 記録だけ */ } }
      return J(v || { ok: false, error: "できませんでした" });
    }
    if (p.action === "chg_swap") return J(await chgSwap(p));
    if (p.action === "chg_list") return J({ ok: true, map: await chgList(Array.isArray(p.ids) ? p.ids : undefined) });
    if (p.action === "stats") { try { await tkmReconcile(); } catch (_) { /* */ } } if (p.action === "stats") return J({ ok: true, rows: await stats(Math.min(90, Math.max(1, +p.days || 14))) });
    return J({ ok: false, error: "action" }, 400);
  } catch (e) { return J({ ok: false, error: String((e as Error).message || e) }, 500); }
});
