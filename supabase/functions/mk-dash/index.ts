// mk-dash — hq「集客」タブ（mkt-dash.html）のデータ口。2026-12-04 オーナー「集客タブを（claude.ai の）ダッシュボードに入れ替え・移動しても日々データ更新」
//  ・ログイン済みスタッフ（main の JWT・共立自動車ログインは不可）だけが呼べる。読むだけ（DB に書かない）
//  ・main の public.mk_dash_main()・mk_dash_main2()（実態・リピーター）・mk_dash_util()（稼働率）と BT の public.mk_dash_bt() を service で呼び、そのまま返す（関数は service_role だけ実行可）
//  ・中身はアーティファクト KCFbYpuCbjDRvBLQqYVtXK の datasets と同じクエリ。mk.* は view なので、毎回その時点の最新（広告は毎朝の読み取り分まで）
//  ・deploy: supabase functions deploy mk-dash（JWT 検証あり）
const SB_URL = Deno.env.get("SUPABASE_URL")!;
function __newKey(env: string, name: string): string { try { return (JSON.parse(Deno.env.get(env) || "{}") as Record<string, string>)[name] || ""; } catch { return ""; } }
const SB_KEY = (__newKey("SUPABASE_SECRET_KEYS", "edge") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
const BT_URL = Deno.env.get("BT_URL") || "https://ggqugvyskyiblxiycpci.supabase.co";
const BT_KEY = Deno.env.get("BT_SERVICE_KEY") || "";
const KYORITSU_UID = "335b9b3d-0990-4ab9-9a9d-922bc6e304cd"; // private.kyoritsu_is_me() と同じ uid
const ORIGINS = ["https://nosh2318.github.io"];

function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") || "";
  return {
    "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
    "access-control-allow-methods": "POST, OPTIONS",
    "vary": "origin",
  };
}
async function staffUser(req: Request): Promise<any | null> {
  const tk = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!tk) return null;
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_ANON || SB_KEY, Authorization: `Bearer ${tk}` } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  if (!u || !u.id || !u.email || u.id === KYORITSU_UID) return null;
  return u;
}
async function rpc(url: string, key: string, fn: string): Promise<{ ok: boolean; data?: any; error?: string }> {
  try {
    const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(60000),
    });
    const t = await r.text();
    if (!r.ok) return { ok: false, error: `HTTP ${r.status} ${t.slice(0, 200)}` };
    return { ok: true, data: JSON.parse(t) };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  if (req.method !== "POST") return new Response("method", { status: 405, headers: h });
  if (!(await staffUser(req))) return new Response(JSON.stringify({ error: "login required" }), { status: 401, headers: { ...h, "content-type": "application/json" } });
  const [m, m2, u, b] = await Promise.all([
    rpc(SB_URL, SB_KEY, "mk_dash_main"),
    rpc(SB_URL, SB_KEY, "mk_dash_main2"), // own_hdm・rep_cust・rep_m（statement_timeout 8秒を避けるため別関数・2026-12-04）
    rpc(SB_URL, SB_KEY, "mk_dash_util"), // util_hdm
    BT_KEY ? rpc(BT_URL, BT_KEY, "mk_dash_bt") : Promise.resolve({ ok: false, error: "BT key missing" }),
  ]);
  return new Response(JSON.stringify({ main: m, main2: m2, util: u, bt: b }), { headers: { ...h, "content-type": "application/json", "cache-control": "no-store" } });
});
