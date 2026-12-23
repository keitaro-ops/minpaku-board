// 結合テスト：ローカルの PostgreSQL（TLS）＋偽の Google＋ next start で、受け入れテスト A・B・C・D を回す。
// 使い方：node scripts/test/integration.mjs（先に reservas で npm ci && npm run build）
// PostgreSQL のサーバー（initdb）が無い環境では「未実行」で終了コード 3。
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const APP = path.join(ROOT, "reservas");
const require = createRequire(path.join(APP, "package.json"));
const postgres = require("postgres");

const PGPORT = 55432, GPORT = 55433, APORT = 55434;
const BASE = `http://localhost:${APORT}`;
const SECRETS = { APP_SECRET: "app-secret-" + crypto.randomBytes(8).toString("hex"), GOOGLE_CLIENT_SECRET: "GOCSPX-test-" + crypto.randomBytes(8).toString("hex"),
  MCP_TOKEN_SECRET: crypto.randomBytes(24).toString("hex"), CRON_SECRET: "cron-" + crypto.randomBytes(6).toString("hex"), INBOUND_SECRET: "in-" + crypto.randomBytes(6).toString("hex") };
const ALLOWED = "tamura@taft.co.jp", GUEST = "テスト太郎", CID = "test-google-cid";

let ng = 0, okc = 0;
const ok = (c, m) => { console.log(`${c ? "OK" : "NG"} ${m}`); if (c) okc++; else ng++; };
const procs = [];
const cleanup = () => { for (const p of procs) try { p.kill("SIGTERM"); } catch {} };
process.on("exit", cleanup);

// ---- PostgreSQL ----
function pgBin() {
  const cands = [process.env.PG_BIN, ...(fs.existsSync("/usr/lib/postgresql") ? fs.readdirSync("/usr/lib/postgresql").sort().reverse().map((v) => `/usr/lib/postgresql/${v}/bin`) : [])].filter(Boolean);
  return cands.find((d) => fs.existsSync(path.join(d, "initdb")));
}
const bin = pgBin();
if (!bin) { console.log("SKIP: PostgreSQL のサーバー（initdb）が無いので結合テストは未実行"); process.exit(3); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-it-"));
const pgdata = path.join(tmp, "pg");
const asPg = process.getuid && process.getuid() === 0; // root では postgres を動かせないので postgres ユーザーで
const run = (cmd, args) => asPg ? execFileSync("runuser", ["-u", "postgres", "--", cmd, ...args], { stdio: "pipe" }) : execFileSync(cmd, args, { stdio: "pipe" });
if (asPg) execFileSync("chown", ["postgres", tmp]);
run(path.join(bin, "initdb"), ["-D", pgdata, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C"]);
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", path.join(tmp, "k.pem"), "-out", path.join(tmp, "c.pem")], { stdio: "pipe" });
for (const f of ["k.pem", "c.pem"]) { fs.copyFileSync(path.join(tmp, f), path.join(pgdata, f)); fs.chmodSync(path.join(pgdata, f), 0o600); if (asPg) execFileSync("chown", ["postgres", path.join(pgdata, f)]); }
fs.appendFileSync(path.join(pgdata, "postgresql.conf"), `\nport=${PGPORT}\nlisten_addresses='localhost'\nunix_socket_directories='${tmp}'\nssl=on\nssl_cert_file='c.pem'\nssl_key_file='k.pem'\ntimezone='Asia/Tokyo'\n`);
run(path.join(bin, "pg_ctl"), ["-D", pgdata, "-l", path.join(tmp, "pg.log"), "-w", "start"]);
procs.push({ kill: () => { try { run(path.join(bin, "pg_ctl"), ["-D", pgdata, "-m", "immediate", "stop"]); } catch {} } });
const DBURL = `postgres://postgres@localhost:${PGPORT}/postgres`;
const sql = postgres(DBURL, { ssl: { rejectUnauthorized: false }, max: 2, onnotice: () => {} });
await sql.unsafe(fs.readFileSync(path.join(APP, "sql/schema.sql"), "utf8"));

// ---- テスト用データ（今日から数日のうち） ----
const day = (n) => new Date(Date.now() + 9 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const R = [
  ["W14 101", "airbnb", "booking", day(1), day(3), "HMTEST1"],
  ["W14 102", "airbnb", "booking", day(2), day(4), "HMTEST2"],
  ["ノーザン 403", "booking", "booking", day(1), day(2), null],
  ["A棟", "airbnb", "booking", day(3), day(5), "HMTEST3"],
  ["A棟", "airbnb", "booking", day(5), day(7), "HMTEST4"],
  ["A棟", "airbnb", "block", day(10), day(12), null],
  ["B棟", "airbnb", "booking", day(80), day(82), "HMFAR"],
];
for (const [p, pf, ty, ci, co, code] of R)
  await sql`insert into reservations (property_name, area, platform, type, check_in, check_out, nights, res_code, res_url, summary)
    values (${p}, '', ${pf}, ${ty}, ${ci}, ${co}, 2, ${code}, ${"https://www.airbnb.jp/hosting/reservations/details/" + (code || "x")}, ${"Reserved " + GUEST})`;
await sql`insert into guest_counts (res_code, adults, children, guest_name) values ('HMTEST1', 2, 1, ${GUEST}), ('HMTEST3', 3, 0, ${GUEST + "2"})`;
await sql`insert into change_flags (res_code, guest_name) values ('HMTEST1', ${GUEST})`;
await sql`insert into memo_status values ('A棟', ${day(3)}, ${day(5)}, 'IN 12時 早入り')`;
await sql`insert into memo_status values ('A棟', ${day(5)}, ${day(7)}, '連絡 090-1234-5678 か guest.x@example.com 2026-12-24 15:00着')`;
await sql`insert into parking_status (property_name, check_in, check_out, parking) values ('W14 101', ${day(1)}, ${day(3)}, true), ('W14 102', ${day(2)}, ${day(4)}, true)`;
await sql`create table if not exists parking_messages (message_id text primary key, property_name text not null, check_in date not null, check_out date not null,
    intent text not null, text text default '', thread_url text default '', sent_at timestamptz not null default now())`;
await sql`insert into parking_messages values ('m1', 'W14 101', ${day(1)}, ${day(3)}, 'want', ${GUEST + "です。車で行きます"}, 'https://www.airbnb.jp/hosting/thread/1', now())`;
await sql`insert into cleaning_status values ('A棟', ${day(3)}, ${day(5)}, 'requested', ${"業者X " + GUEST})`;
await sql`insert into cleanings (property_name, date, kind, memo) values ('A棟', ${day(5)}, 'inhouse', ${GUEST + "の忘れ物"})`;
await sql`insert into booking_conflicts (conflict_key, property_name, detail) values ('k1', 'A棟',
    ${JSON.stringify({ a: { platform: "airbnb", ci: day(3), co: day(5) }, b: { platform: "booking", ci: day(4), co: day(6) }, overlap: { ci: day(4), co: day(5) }, note: GUEST })})`;

// ---- 偽の Google ----
let nextId = {}; // 次のログインで返す中身（email など）
const gcodes = new Map();
const g = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${GPORT}`);
  if (u.pathname === "/o/oauth2/v2/auth") {
    const code = "g_" + crypto.randomBytes(8).toString("hex");
    gcodes.set(code, { nonce: u.searchParams.get("nonce"), cid: u.searchParams.get("client_id"), id: nextId });
    const back = new URL(u.searchParams.get("redirect_uri")); back.searchParams.set("code", code); back.searchParams.set("state", u.searchParams.get("state"));
    res.writeHead(302, { Location: back.toString() }); return res.end();
  }
  if (u.pathname === "/token" && req.method === "POST") {
    let b = ""; for await (const c of req) b += c;
    const p = new URLSearchParams(b);
    const e = gcodes.get(p.get("code"));
    if (!e || p.get("client_secret") !== SECRETS.GOOGLE_CLIENT_SECRET) { res.writeHead(400); return res.end("{}"); }
    gcodes.delete(p.get("code"));
    const claims = { iss: "https://accounts.google.com", aud: e.cid, exp: Math.floor(Date.now() / 1000) + 300, nonce: e.nonce,
      email: ALLOWED, email_verified: true, hd: "taft.co.jp", ...e.id };
    for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
    const j = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ id_token: `${j({ alg: "RS256" })}.${j(claims)}.sig`, access_token: "x" }));
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => g.listen(GPORT, r));
procs.push({ kill: () => g.close() });

// ---- ボード（next start） ----
const env = { ...process.env, ...SECRETS, DATABASE_URL: DBURL, GOOGLE_CLIENT_ID: CID, MCP_ALLOWED_EMAIL: ALLOWED,
  MCP_TEST_GOOGLE_BASE: `http://localhost:${GPORT}`, PORT: String(APORT), NODE_TLS_REJECT_UNAUTHORIZED: "0" };
delete env.VERCEL; delete env.MCP_BASE_URL;
let log = "";
const app = spawn(path.join(APP, "node_modules/.bin/next"), ["start", "-p", String(APORT)], { cwd: APP, env });
app.stdout.on("data", (d) => (log += d)); app.stderr.on("data", (d) => (log += d));
procs.unshift(app);
for (let i = 0; i < 60; i++) { try { await fetch(`${BASE}/login`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

// ---- 道具 ----
const rpc = (method, params, token, extra = {}) => fetch(`${BASE}/api/mcp`, { method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const body = async (r) => { const t = await r.text(); const m = t.match(/^data: (.*)$/m); try { return JSON.parse(m ? m[1] : t); } catch { return { raw: t }; } };
const cookieFor = (role) => "rb_auth=" + crypto.createHash("sha256").update(`${role}::${SECRETS.APP_SECRET}`).digest("hex");
const form = (o) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
const REDIR = "https://claude.ai/api/mcp/auth_callback";
const pkce = () => { const v = crypto.randomBytes(32).toString("base64url"); return { v, c: crypto.createHash("sha256").update(v).digest("base64url") }; };
async function register(uris = [REDIR]) {
  const r = await fetch(`${BASE}/api/oauth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: uris, client_name: "Claude" }) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
}
// authorize → 偽Google → callback まで手で追う。戻り先URL（code か error）または callback の応答を返す。
async function login(client_id, id = {}, p = pkce(), redirect = REDIR) {
  nextId = id;
  const a = new URL(`${BASE}/api/oauth/authorize`);
  Object.entries({ response_type: "code", client_id, redirect_uri: redirect, code_challenge: p.c, code_challenge_method: "S256", state: "s123", resource: `${BASE}/api/mcp` })
    .forEach(([k, v]) => a.searchParams.set(k, v));
  let r = await fetch(a, { redirect: "manual" });
  if (r.status !== 302) return { r, p };
  r = await fetch(r.headers.get("location"), { redirect: "manual" }); // 偽Google
  r = await fetch(r.headers.get("location"), { redirect: "manual" }); // callback
  if (r.status !== 302) return { r, p };
  const loc = new URL(r.headers.get("location"));
  return { loc, code: loc.searchParams.get("code"), state: loc.searchParams.get("state"), p };
}
const exchange = (client_id, code, verifier, redirect = REDIR) => fetch(`${BASE}/api/oauth/token`, form({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: redirect }));
const tokenCount = async () => Number((await sql`select count(*)::int as n from mcp_tokens`.catch(() => [{ n: 0 }]))[0].n);

try {
  // ===== A. 認証 =====
  let r = await rpc("tools/list", {});
  ok(r.status === 401, "A1 トークンなしは401");
  ok((r.headers.get("www-authenticate") || "") === `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource"`, "A1 WWW-Authenticate に resource_metadata");
  r = await fetch(`${BASE}/.well-known/oauth-protected-resource`); const prm = await r.json().catch(() => ({}));
  ok(r.status === 200 && prm.resource === `${BASE}/api/mcp`, "A2 resource が登録URLと一致");
  ok(prm.authorization_servers?.[0] === BASE, "A2 authorization_servers の先頭がボード");
  r = await fetch(`${BASE}/.well-known/oauth-protected-resource/api/mcp`); ok(r.status === 200 && (await r.json()).resource === `${BASE}/api/mcp`, "A2 パス付きの形（RFC 9728）でも返す");
  r = await fetch(`${BASE}/.well-known/oauth-authorization-server`); const asm = await r.json().catch(() => ({}));
  ok(r.status === 200 && asm.authorization_endpoint && asm.token_endpoint && asm.registration_endpoint, "A3 authorize/token/register の口");
  ok(JSON.stringify(asm.code_challenge_methods_supported) === '["S256"]', "A3 PKCE は S256 だけ");

  const reg = await register();
  ok(reg.status === 201 && reg.j.client_id, "DCR で登録できる");
  const CL = reg.j.client_id;

  for (const [name, id] of [["別のアカウント other@taft.co.jp", { email: "other@taft.co.jp" }], ["個人のGmail", { email: "tamura@gmail.com", hd: undefined }]]) {
    const before = await tokenCount(); const codes = Number((await sql`select count(*)::int n from mcp_codes`.catch(() => [{ n: 0 }]))[0].n);
    const x = await login(CL, id);
    ok(x.r?.status === 403 && !x.code, `A4 ${name} はコードを出さない（403）`);
    ok((await tokenCount()) === before && Number((await sql`select count(*)::int n from mcp_codes`.catch(() => [{ n: 0 }]))[0].n) === codes, `A4 ${name} でトークン・コードが増えない`);
  }
  for (const [name, id] of [["email_verified=false", { email_verified: false }], ["hd なし", { hd: undefined }], ["hd が別", { hd: "example.com" }], ["nonce 違い", { nonce: "zzz" }], ["aud 違い", { aud: "other" }]]) {
    const x = await login(CL, id); ok(x.r?.status === 403 && !x.code, `A5 ${name} は発行しない`);
  }

  let x = await login(CL);
  ok(!!x.code && x.state === "s123", "田村さんのアカウントでコードが出る（state もそのまま）");
  r = await exchange(CL, x.code, pkce().v); ok(r.status === 400 && (await r.json()).error === "invalid_grant", "A6 code_verifier 違いは400 invalid_grant");
  r = await exchange(CL, x.code, x.p.v); ok(r.status === 400, "A6 一度失敗したコードはもう使えない（再利用不可）");
  x = await login(CL);
  r = await exchange(CL, x.code, x.p.v); const t1 = await r.json();
  ok(r.status === 200 && t1.access_token?.startsWith("mcp_at_") && t1.refresh_token && t1.expires_in === 3600, "トークンが出る（1時間）");
  r = await exchange(CL, x.code, x.p.v); ok(r.status === 400, "A6 同じコードの2回目は400");
  r = await rpc("tools/list", {}, t1.access_token); ok(r.status === 401, "A6 コードを使い回すと、そのコードから出たトークンも失効");
  x = await login(CL);
  await sql`update mcp_codes set expires_at = now() - interval '1 second' where used_at is null`;
  r = await exchange(CL, x.code, x.p.v); ok(r.status === 400, "A6 期限切れ（10分）のコードは400");
  x = await login(CL);
  const reg2 = await register();
  r = await exchange(reg2.j.client_id, x.code, x.p.v); ok(r.status === 400, "A6 別のクライアントのコードは使えない");

  x = await login(CL);
  r = await exchange(CL, x.code, x.p.v); const tok = await r.json();
  const AT = tok.access_token;
  r = await rpc("tools/list", {}, "mcp_at_" + crypto.randomBytes(32).toString("base64url")); ok(r.status === 401 && /invalid_token/.test(r.headers.get("www-authenticate") || ""), "A7 偽トークンは401");
  r = await rpc("tools/list", {}, "invalid-token"); ok(r.status === 401, "A7 形の違うトークンは401");
  r = await rpc("tools/list", {}, null, { Cookie: cookieFor("admin") }); ok(r.status === 401, "A7 rb_auth（admin）の Cookie だけでは401");
  // 期限切れ
  x = await login(CL); const tE = await (await exchange(CL, x.code, x.p.v)).json();
  await sql`update mcp_tokens set expires_at = now() - interval '1 second' where token_hash = ${crypto.createHmac("sha256", SECRETS.MCP_TOKEN_SECRET).update(tE.access_token).digest("hex")}`;
  r = await rpc("tools/list", {}, tE.access_token); ok(r.status === 401, "A7 期限切れ（1時間）のトークンは401");

  // A8 リフレッシュの回転
  r = await fetch(`${BASE}/api/oauth/token`, form({ grant_type: "refresh_token", refresh_token: tE.refresh_token, client_id: CL }));
  const tR = await r.json();
  ok(r.status === 200 && tR.refresh_token && tR.refresh_token !== tE.refresh_token, "A8 リフレッシュで新しいリフレッシュトークン");
  r = await rpc("tools/list", {}, tR.access_token); ok(r.status === 200, "A8 新しいアクセストークンで通る");
  r = await fetch(`${BASE}/api/oauth/token`, form({ grant_type: "refresh_token", refresh_token: tE.refresh_token, client_id: CL }));
  ok(r.status === 400, "A8 古いリフレッシュトークンは使えない");
  r = await rpc("tools/list", {}, tR.access_token); ok(r.status === 200, "A8 回転の直後（猶予の秒数内）の2重送信では一族を残す");
  await sql`update mcp_tokens set revoked_at = now() - interval '1 minute' where token_hash = ${crypto.createHmac("sha256", SECRETS.MCP_TOKEN_SECRET).update(tE.refresh_token).digest("hex")}`;
  r = await fetch(`${BASE}/api/oauth/token`, form({ grant_type: "refresh_token", refresh_token: tE.refresh_token, client_id: CL }));
  ok(r.status === 400, "A8 猶予のあとも古いリフレッシュトークンは使えない");
  r = await rpc("tools/list", {}, tR.access_token); ok(r.status === 401, "A8 古いものを使い回すと一族ごと失効");
  r = await fetch(`${BASE}/api/oauth/token`, form({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: reg2.j.client_id }));
  ok(r.status === 400, "A8 別のクライアントのリフレッシュは使えない");
  // 上で tok の一族は失効したので取り直す
  x = await login(CL); const TK = (await (await exchange(CL, x.code, x.p.v)).json()).access_token;

  // A9 戻り先
  for (const u of ["https://evil.example/cb", "https://claude.ai/api/mcp/auth_callback/../x", "https://localhost/cb"]) {
    const rr = await register([u]); ok(rr.status === 400, `A9 登録で戻り先 ${u} を拒否`);
  }
  const rl = await register(["http://localhost:33418/callback"]); ok(rl.status === 201, "A9 ループバック（Claude Code）は登録できる");
  // 登録の上限（1時間に20件）
  const before = (await sql`select count(*)::int as n from mcp_clients`)[0].n;
  let last = 201;
  for (let i = before; i < 21 && last === 201; i++) last = (await register()).status;
  ok(last === 429, "A9 登録は1時間あたりの上限を超えると429");
  ok((await sql`select count(*)::int as n from mcp_clients`)[0].n <= 20, "A9 上限を超えた登録は保存しない");
  await sql`update mcp_clients set created_at = now() - interval '2 hours'`;
  x = await login(CL, {}, pkce(), "https://evil.example/cb");
  ok(x.r?.status === 400 && !x.r.headers.get("location"), "A9 登録と違う戻り先には転送しない");

  // A10 平文なし
  const rows = await sql`select token_hash from mcp_tokens`;
  ok(rows.length > 0 && rows.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash)), "A10 mcp_tokens はハッシュだけ");
  const dump = JSON.stringify(await sql`select * from mcp_tokens`) + JSON.stringify(await sql`select * from mcp_codes`);
  ok(!dump.includes(TK) && !/mcp_(at|rt|cd)_/.test(dump), "A10 DB にトークン・コードの平文が無い");

  // ===== C・B. 道具 =====
  r = await rpc("tools/list", {}, TK); const tl = await body(r);
  const names = (tl.result?.tools || []).map((t) => t.name).sort();
  ok(JSON.stringify(names) === JSON.stringify(["get_parking", "list_conflicts", "list_reservations", "list_turnovers"]), "C1 道具は4つだけ");
  ok((tl.result?.tools || []).every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false), "C1 全部 readOnlyHint");

  const from = day(0), to = day(30);
  const BANNED = ["guest_name", "summary", "res_url", "text", "thread_url", "price", "amount", "rate", "webhook", "webhook_url", "ical_url", "url", "cleaning_memo", "note"];
  const keysDeep = (o, acc = []) => { if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if (!Array.isArray(o)) acc.push(k); keysDeep(v, acc); } return acc; };
  const results = {};
  const logBefore = Number((await sql`select count(*)::int n from mcp_access_log`)[0].n);
  for (const [name, args] of [["list_reservations", { from, to }], ["get_parking", { from, to }], ["list_turnovers", { from, to }], ["list_conflicts", {}]]) {
    const t0 = Date.now();
    const res = await body(await rpc("tools/call", { name, arguments: args }, TK));
    const ms = Date.now() - t0;
    results[name] = res;
    const all = JSON.stringify(res);
    ok(!res.result?.isError && res.result?.structuredContent, `${name} が動く`);
    ok(!all.includes(GUEST), `B1 ${name} にゲスト名なし`);
    const bad = keysDeep(res.result?.structuredContent).filter((k) => BANNED.includes(k));
    ok(bad.length === 0, `B2 ${name} に出さない項目なし ${bad.join(",")}`);
    ok(!/airbnb\.jp|https?:\/\//.test(all), `B2 ${name} に URL なし`);
    ok((res.result?.content || []).some((c) => c.type === "text" && c.text.length > 0), `C4 ${name} は文字も返す`);
    ok(ms < 10000, `C5 ${name} ${ms}ms（10秒以内）`);
  }
  ok(!JSON.stringify(results.get_parking).includes("車で行きます"), "B3 get_parking はメッセージ本文を返さない");
  const w101 = results.get_parking.result.structuredContent.buildings.find((b) => b.building === "W14").reservations.find((r) => r.property === "W14 101");
  ok(w101?.contact === "want" && w101.parking === true, "B3 判定（必要）と🚗は返す");
  const w14 = results.get_parking.result.structuredContent.buildings.find((b) => b.building === "W14");
  ok(w14.days.find((d) => d.date === day(2))?.over === true, "get_parking 台数超過の日が分かる");
  const lr = results.list_reservations.result.structuredContent.reservations;
  ok(lr.find((r) => r.property === "A棟" && r.check_in === day(3))?.memo === "IN 12時 早入り", "B5 1行メモの本文を返す");
  ok(lr.find((r) => r.res_code === "HMTEST1")?.adults === 2 && lr.find((r) => r.res_code === "HMTEST1")?.changed === true, "list_reservations 人数・変更ありを返す");
  ok(!lr.some((r) => r.res_code === "HMFAR"), "list_reservations 期間外は返さない");

  // 追記メモ（/api/notes から書いたもの）が返る・論理削除は返さない
  r = await fetch(`${BASE}/api/notes`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookieFor("admin") }, body: JSON.stringify({ res_code: "HMTEST3", kind: "amenity", body: "ブランケット2枚" }) });
  ok(r.status === 200, "D2 /api/notes（admin）で追記できる（既存のまま）");
  await fetch(`${BASE}/api/notes`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookieFor("admin") }, body: JSON.stringify({ res_code: "HMTEST3", body: "消すメモ" }) });
  await sql`update reservation_notes set deleted_at = now() where body = '消すメモ'`;
  let res = await body(await rpc("tools/call", { name: "list_reservations", arguments: { from, to } }, TK));
  const a3 = res.result.structuredContent.reservations.find((r) => r.res_code === "HMTEST3");
  ok(a3?.notes?.some((n) => n.body === "ブランケット2枚" && n.task_status === "open") && !a3.notes.some((n) => n.body === "消すメモ"), "B5 追記メモの本文を返す（削除済みは除く）");
  // B6 本文の電話番号・メールの形は伏せる（2026-12-23 田村さんの決定）
  r = await fetch(`${BASE}/api/notes`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookieFor("admin") }, body: JSON.stringify({ res_code: "HMTEST4", kind: "amenity", body: "毛布 ０８０－９８７６－５４３２ へ連絡、y.z@example.jp" }) });
  ok(r.status === 200, "B6 準備：電話・メールを含む追記メモを入れる");
  res = await body(await rpc("tools/call", { name: "list_reservations", arguments: { from, to } }, TK));
  const a4 = res.result.structuredContent.reservations.find((r) => r.res_code === "HMTEST4");
  const RAW = ["090-1234-5678", "guest.x@example.com", "０８０－９８７６－５４３２", "y.z@example.jp"];
  ok(a4?.memo === "連絡 （電話） か （メール） 2026-12-24 15:00着", "B6 1行メモの電話・メールを伏せる（日付・時刻は残す）");
  ok(a4?.notes?.some((n) => n.body === "毛布 （電話） へ連絡、（メール）"), "B6 追記メモの電話・メールを伏せる");
  ok(!RAW.some((x) => JSON.stringify(res).includes(x)), "B6 list_reservations の応答（文字の部分も）に電話・メールの生の値なし");
  const tv = await body(await rpc("tools/call", { name: "list_turnovers", arguments: { date: day(5) } }, TK));
  ok(tv.result.structuredContent.days[0].items.find((i) => i.property === "A棟")?.prep?.some((p) => p.body === "毛布 （電話） へ連絡、（メール）")
    && !RAW.some((x) => JSON.stringify(tv).includes(x)), "B6 list_turnovers の準備も伏せる");
  res = await body(await rpc("tools/call", { name: "list_turnovers", arguments: { date: day(5) } }, TK));
  const aT = res.result.structuredContent.days[0].items.find((i) => i.property === "A棟");
  ok(aT?.same_day === true, "list_turnovers 当日入れ替え（OUT→IN）が分かる");
  ok(res.result.structuredContent.days[0].cleanings.some((c) => c.property === "A棟") && !JSON.stringify(res).includes("忘れ物"), "list_turnovers 清掃予定は返し、自由記述メモは返さない");
  const cfl = results.list_conflicts.result.structuredContent.conflicts;
  ok(cfl.length === 1 && cfl[0].a.platform === "airbnb" && cfl[0].overlap.check_in === day(4), "list_conflicts 未解決の1件");

  // C2 期間の確かめ
  for (const [args, why] of [[{ from, to: day(90) }, "62日超"], [{ from: "2026/12/01", to }, "形が違う"], [{ from: to, to: from }, "逆順"]]) {
    res = await body(await rpc("tools/call", { name: "list_reservations", arguments: args }, TK));
    ok(res.result?.isError === true && /期間|YYYY|以降/.test(res.result.content[0].text), `C2 ${why}はエラー（理由つき）`);
  }
  // C3 /api/reservations と一致
  const all = (await (await fetch(`${BASE}/api/reservations`, { headers: { Cookie: cookieFor("admin") } })).json()).reservations;
  const want = all.filter((r) => r.type !== "cancelled" && r.check_out > from && r.check_in <= to);
  res = await body(await rpc("tools/call", { name: "list_reservations", arguments: { from, to } }, TK));
  const got = res.result.structuredContent.reservations;
  const sig = (l) => l.map((r) => `${r.property_name || r.property}|${r.check_in}|${r.check_out}|${r.res_code || ""}|${r.type}`).sort().join("\n");
  ok(got.length === want.length && sig(got) === sig(want), `C3 /api/reservations と件数・予約コードが一致（${got.length}件）`);
  // C6 アクセスログ
  const logs = await sql`select email, tool, args from mcp_access_log order by id`;
  ok(logs.length > logBefore && logs.every((l) => l.email === ALLOWED), "C6 アクセスログに誰が・どの道具");
  ok(logs.every((l) => Object.keys(l.args).every((k) => ["from", "to", "date", "property"].includes(k))), "C6 ログは期間の引数だけ（結果は残さない）");

  // B4 秘密の値が応答・ログに出ない
  const everything = JSON.stringify(results) + log;
  ok(Object.values(SECRETS).every((s) => !everything.includes(s)) && !everything.includes(DBURL), "B4 秘密の値が応答・サーバーのログに出ない");
  // DB が落ちたときも理由（接続先）を出さない
  // ===== D. 既存を壊さない =====
  r = await fetch(`${BASE}/api/reservations`); ok(r.status === 401, "D2 /api/reservations は Cookie なしで401（今と同じ）");
  r = await fetch(`${BASE}/api/notes`, { method: "POST", body: "{}" }); ok(r.status === 401, "D2 /api/notes は Cookie なしで401");
  r = await fetch(`${BASE}/api/cron`); ok(r.status === 403, "D2 /api/cron は秘密なしで403");
  r = await fetch(`${BASE}/api/memo`, { method: "POST", headers: { Cookie: cookieFor("viewer") }, body: "{}" }); ok(r.status === 403, "D2 viewer は書き込み不可（403）");
  r = await fetch(`${BASE}/api/settings`, { method: "PUT", headers: { Cookie: cookieFor("staff") }, body: "{}" }); ok(r.status === 403, "D2 settings は admin だけ");
  r = await fetch(`${BASE}/api/oauthx`); ok(r.status === 401, "D2 /api/oauth に似た別の口は開かない");
  r = await fetch(`${BASE}/login`); ok(r.status === 200, "D3 ログイン画面");
  r = await fetch(`${BASE}/`, { redirect: "manual" }); ok(r.status === 307 && /\/login$/.test(r.headers.get("location") || ""), "D3 未ログインはログイン画面へ");
  for (const role of ["admin", "staff", "cleanlead", "viewer"]) { r = await fetch(`${BASE}/`, { redirect: "manual", headers: { Cookie: cookieFor(role) } }); ok(r.status === 200, `D3 ${role} で画面が開く`); }
} catch (e) {
  ng++; console.log("NG 例外:", e?.stack || e);
} finally {
  await sql.end({ timeout: 1 }).catch(() => {});
  cleanup();
}
console.log(ng ? `結合テスト 不合格 ${ng}件（合格 ${okc}件）` : `結合テスト 合格 ${okc}件`);
if (ng && process.env.SHOW_LOG) console.log(log.slice(-4000));
process.exit(ng ? 1 : 0);
