// scripts/accept-mcp.mjs — 実URL（プレビュー・本番）での受け入れテスト（完了条件3・4）
// BASE_URL：プレビューか本番のURL／TEST_TOKEN：田村さんのアカウントで取ったアクセストークン（任意。無ければ認証まわりだけ）
const BASE = String(process.env.BASE_URL || "").replace(/\/$/, "");
if (!BASE) { console.error("BASE_URL が必要"); process.exit(1); }
const TOKEN = process.env.TEST_TOKEN || "";
const TOOLS = ["get_parking", "list_conflicts", "list_reservations", "list_turnovers"];
const BANNED = ["guest_name", "summary", "res_url", "text", "thread_url", "price", "amount", "rate", "webhook", "webhook_url", "ical_url", "url"];
let ng = 0;
const ok = (c, m) => { console.log(`${c ? "OK" : "NG"} ${m}`); if (!c) ng++; };
const rpc = (method, params, token) => fetch(`${BASE}/api/mcp`, { method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const body = async (r) => { const t = await r.text(); const m = t.match(/^data: (.*)$/m); return JSON.parse(m ? m[1] : t); };
const keysDeep = (o, acc = []) => { if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if (!Array.isArray(o)) acc.push(k); keysDeep(v, acc); } return acc; };

let r = await rpc("tools/list", {});
ok(r.status === 401, "A1 トークンなしは401");
ok((r.headers.get("www-authenticate") || "") === `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource"`, "A1 WWW-Authenticate");
r = await fetch(`${BASE}/.well-known/oauth-protected-resource`); const prm = r.ok ? await r.json() : {};
ok(prm.resource === `${BASE}/api/mcp`, "A2 resource が一致");
ok(prm.authorization_servers?.[0] === BASE, "A2 authorization_servers");
r = await fetch(`${BASE}/.well-known/oauth-authorization-server`); const asm = r.ok ? await r.json() : {};
ok((asm.code_challenge_methods_supported || []).includes("S256") && !!asm.registration_endpoint, "A3 PKCE S256・DCR の口");
r = await rpc("tools/list", {}, "mcp_at_invalid"); ok(r.status === 401, "A7 偽トークンは401");
if (TOKEN) {
  const tl = await body(await rpc("tools/list", {}, TOKEN));
  ok(JSON.stringify((tl.result?.tools || []).map((t) => t.name).sort()) === JSON.stringify(TOOLS), "C1 道具は4つだけ");
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 9 * 3600e3 + 30 * 864e5).toISOString().slice(0, 10);
  for (const name of TOOLS) {
    const res = await body(await rpc("tools/call", { name, arguments: name === "list_conflicts" ? {} : { from: today, to } }, TOKEN));
    const bad = keysDeep(res.result?.structuredContent).filter((k) => BANNED.includes(k));
    ok(!res.result?.isError && bad.length === 0, `B2 ${name} に出さない項目なし ${bad.join(",")}`);
    ok((res.result?.content || []).some((c) => c.type === "text" && c.text), `C4 ${name} は文字も返す`);
  }
} else console.log("（TEST_TOKEN なし：道具の中身は未確認）");
console.log(ng ? `不合格 ${ng}件` : "合格");
process.exit(ng ? 1 : 0);
