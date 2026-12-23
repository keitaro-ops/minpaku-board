// Claude のカスタムコネクタ用の最小 OAuth 2.1 認可サーバー（R-20261209-3 ③・案1）。
//  - 入れるのは MCP_ALLOWED_EMAIL（tamura@taft.co.jp）の Google アカウントだけ。hd（会社のドメイン）も必須。
//  - クライアント登録は DCR（/api/oauth/register）。公開クライアント（秘密なし）・PKCE S256 必須。
//  - コード10分・アクセストークン1時間・リフレッシュ30日（使うたびに回転。使い回しを見つけたら一族ごと失効）。
//  - トークンとコードは HMAC-SHA256（MCP_TOKEN_SECRET）のハッシュだけを DB に保存する（平文は残さない）。
import crypto from "node:crypto";

export const CODE_TTL_S = 600;
export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 30 * 86400;
export const REFRESH_GRACE_S = 10;
export const SCOPE = "board.read";
const AT_PREFIX = "mcp_at_";
const RT_PREFIX = "mcp_rt_";
const CODE_PREFIX = "mcp_cd_";

// ---- 設定 ----
export function cfg() {
  return {
    allowedEmail: String(process.env.MCP_ALLOWED_EMAIL || "").trim().toLowerCase(),
    allowedHd: String(process.env.MCP_ALLOWED_HD || "taft.co.jp").trim().toLowerCase(),
    googleClientId: process.env.GOOGLE_CLIENT_ID || "",
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    secret: process.env.MCP_TOKEN_SECRET || "",
  };
}
// 本番（Vercel の production）では MCP_BASE_URL も必須（Host / X-Forwarded-Host を信用しないため。レビュー指摘1）。
export function configured() {
  const c = cfg();
  if (process.env.VERCEL_ENV === "production" && !/^https:\/\/[^/]+/.test(String(process.env.MCP_BASE_URL || ""))) return false;
  return !!(c.allowedEmail && c.allowedHd && c.googleClientId && c.googleClientSecret && c.secret.length >= 32);
}

// Google の口。テスト（Vercel の外）でだけ差し替えられる。
export function googleEndpoints() {
  const base = !process.env.VERCEL && process.env.MCP_TEST_GOOGLE_BASE;
  return base
    ? { auth: `${base}/o/oauth2/v2/auth`, token: `${base}/token`, issuers: ["https://accounts.google.com", "accounts.google.com"] }
    : { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token",
        issuers: ["https://accounts.google.com", "accounts.google.com"] };
}

// 公開URL（resource は登録するURLと完全一致が要るので、固定したいときは MCP_BASE_URL を設定）
export function baseUrl(req) {
  if (process.env.MCP_BASE_URL) return process.env.MCP_BASE_URL.replace(/\/$/, "");
  const u = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto") || u.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || u.host;
  return `${proto}://${host}`;
}
export const resourceUrl = (base) => `${base}/api/mcp`;
export const prmUrl = (base) => `${base}/.well-known/oauth-protected-resource`;

// ---- 小道具 ----
const b64u = (buf) => Buffer.from(buf).toString("base64url");
export const randomToken = (prefix) => prefix + b64u(crypto.randomBytes(32));
export function hashToken(t, secret = cfg().secret) {
  return crypto.createHmac("sha256", secret).update(String(t)).digest("hex");
}
export function pkceOk(verifier, challenge) {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  if (typeof challenge !== "string" || !challenge) return false;
  const calc = b64u(crypto.createHash("sha256").update(verifier).digest());
  const a = Buffer.from(calc), b = Buffer.from(challenge);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 戻り先として認めるのは Claude の固定URLと、Claude Code のループバック（任意ポート）だけ。
export const CLAUDE_CALLBACKS = ["https://claude.ai/api/mcp/auth_callback"];
export function redirectAllowed(uri) {
  const extra = String(process.env.MCP_EXTRA_REDIRECTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (CLAUDE_CALLBACKS.includes(uri) || extra.includes(uri)) return true;
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.protocol !== "http:") return false;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return false;
  if (u.username || u.password || u.hash) return false;
  return true;
}

// 署名つきの state（Google への往復で、Claude 側の要求をそのまま運ぶ。DB は使わない）
export function signState(obj, secret = cfg().secret) {
  const body = b64u(JSON.stringify(obj));
  const mac = b64u(crypto.createHmac("sha256", secret).update(body).digest());
  return `${body}.${mac}`;
}
export function readState(s, secret = cfg().secret, now = Date.now()) {
  const [body, mac] = String(s || "").split(".");
  if (!body || !mac) return null;
  const want = b64u(crypto.createHmac("sha256", secret).update(body).digest());
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let o;
  try { o = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
  if (!o || typeof o.exp !== "number" || o.exp * 1000 < now) return null;
  return o;
}

// Google の ID トークンの中身を確かめる（トークンの口から TLS で直接受け取ったものに使う）。
// 通すのは：発行者が Google・宛先が自分・期限内・nonce 一致・メール確認済み・メール一致・hd 一致 の全部。
export function decodeJwtPayload(jwt) {
  const p = String(jwt || "").split(".")[1];
  if (!p) return null;
  try { return JSON.parse(Buffer.from(p, "base64url").toString("utf8")); } catch { return null; }
}
export function checkGoogleClaims(c, { clientId, allowedEmail, allowedHd, nonce, issuers, now = Date.now() }) {
  if (!c) return "IDトークンが読めない";
  if (!issuers.includes(c.iss)) return "発行者が違う";
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(clientId)) return "宛先が違う";
  if (typeof c.exp !== "number" || c.exp * 1000 < now) return "期限切れ";
  if (!nonce || c.nonce !== nonce) return "nonceが違う";
  if (c.email_verified !== true && c.email_verified !== "true") return "メール未確認";
  if (!allowedEmail || String(c.email || "").toLowerCase() !== allowedEmail) return "許可されていないアカウント";
  if (!allowedHd || String(c.hd || "").toLowerCase() !== allowedHd) return "会社のドメインではない";
  return null;
}

// ---- DB ----
let ensured = false;
export async function ensureOAuthTables(sql) {
  if (ensured) return;
  await sql`create table if not exists mcp_clients (
    client_id text primary key, client_name text not null default '', redirect_uris jsonb not null,
    created_at timestamptz not null default now())`;
  await sql`create table if not exists mcp_codes (
    code_hash text primary key, client_id text not null, redirect_uri text not null, code_challenge text not null,
    email text not null, resource text not null default '', scope text not null default '',
    expires_at timestamptz not null, used_at timestamptz, created_at timestamptz not null default now())`;
  await sql`create table if not exists mcp_tokens (
    token_hash text primary key, kind text not null, client_id text not null, email text not null,
    family text not null, scope text not null default '', expires_at timestamptz not null,
    revoked_at timestamptz, created_at timestamptz not null default now())`;
  await sql`create index if not exists idx_mcp_tokens_family on mcp_tokens (family)`;
  await sql`create table if not exists mcp_access_log (
    id bigserial primary key, at timestamptz not null default now(), email text not null, client_id text,
    tool text not null, args jsonb not null default '{}'::jsonb)`;
  ensured = true;
}

// 登録の上限（認証なしの口なので、行が際限なく増えないようにする。レビュー指摘2）。古い行は消さず、上限で断る。
export const REGISTER_PER_HOUR = 20;
export const REGISTER_TOTAL = 500;
export async function registerClient(sql, { redirect_uris, client_name }) {
  if (!Array.isArray(redirect_uris) || !redirect_uris.length || redirect_uris.length > 5) return { error: "invalid_redirect_uri" };
  if (!redirect_uris.every((u) => typeof u === "string" && u.length <= 300 && redirectAllowed(u))) return { error: "invalid_redirect_uri" };
  await ensureOAuthTables(sql);
  const [cnt] = await sql`select count(*)::int as total, count(*) filter (where created_at > now() - interval '1 hour')::int as hour from mcp_clients`;
  if (cnt.hour >= REGISTER_PER_HOUR || cnt.total >= REGISTER_TOTAL) return { error: "too_many_clients", status: 429 };
  const client_id = "mcp_cl_" + b64u(crypto.randomBytes(16));
  const name = String(client_name || "").slice(0, 100);
  await sql`insert into mcp_clients (client_id, client_name, redirect_uris) values (${client_id}, ${name}, ${sql.json(redirect_uris)})`;
  return { client_id, client_name: name, redirect_uris };
}
export async function getClient(sql, client_id) {
  if (typeof client_id !== "string" || !client_id.startsWith("mcp_cl_")) return null;
  await ensureOAuthTables(sql);
  const [c] = await sql`select client_id, redirect_uris from mcp_clients where client_id = ${client_id}`;
  return c || null;
}

export async function issueCode(sql, { client_id, redirect_uri, code_challenge, email, resource, scope }) {
  await ensureOAuthTables(sql);
  const code = randomToken(CODE_PREFIX);
  await sql`insert into mcp_codes (code_hash, client_id, redirect_uri, code_challenge, email, resource, scope, expires_at)
    values (${hashToken(code)}, ${client_id}, ${redirect_uri}, ${code_challenge}, ${email}, ${resource || ""}, ${scope || ""},
            now() + make_interval(secs => ${CODE_TTL_S}))`;
  return code;
}

async function issuePair(sql, { client_id, email, family, scope }) {
  const at = randomToken(AT_PREFIX), rt = randomToken(RT_PREFIX);
  await sql`insert into mcp_tokens (token_hash, kind, client_id, email, family, scope, expires_at) values
    (${hashToken(at)}, 'access', ${client_id}, ${email}, ${family}, ${scope}, now() + make_interval(secs => ${ACCESS_TTL_S})),
    (${hashToken(rt)}, 'refresh', ${client_id}, ${email}, ${family}, ${scope}, now() + make_interval(secs => ${REFRESH_TTL_S}))`;
  return { access_token: at, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: rt, scope };
}

const bad = (error, error_description) => ({ error, error_description, status: 400 });

export async function exchangeCode(sql, p) {
  const { code, code_verifier, client_id, redirect_uri } = p;
  if (typeof code !== "string" || !code.startsWith(CODE_PREFIX)) return bad("invalid_grant", "code");
  await ensureOAuthTables(sql);
  const h = hashToken(code);
  // 1回だけ使える（同時に来ても1つしか通らない）
  const [row] = await sql`update mcp_codes set used_at = now()
    where code_hash = ${h} and used_at is null returning client_id, redirect_uri, code_challenge, email, scope,
      (expires_at > now()) as alive`;
  if (!row) {
    // 使い回し：このコードから出したトークンを失効させる
    await sql`update mcp_tokens set revoked_at = now() where family = ${h} and revoked_at is null`;
    return bad("invalid_grant", "code used or unknown");
  }
  if (!row.alive) return bad("invalid_grant", "code expired");
  if (row.client_id !== client_id) return bad("invalid_grant", "client");
  if (row.redirect_uri !== redirect_uri) return bad("invalid_grant", "redirect_uri");
  if (!pkceOk(code_verifier, row.code_challenge)) return bad("invalid_grant", "pkce");
  if (row.email !== cfg().allowedEmail) return bad("invalid_grant", "account");
  return issuePair(sql, { client_id, email: row.email, family: h, scope: row.scope || SCOPE });
}

export async function refresh(sql, { refresh_token, client_id }) {
  if (typeof refresh_token !== "string" || !refresh_token.startsWith(RT_PREFIX)) return bad("invalid_grant", "refresh_token");
  await ensureOAuthTables(sql);
  const h = hashToken(refresh_token);
  const [row] = await sql`update mcp_tokens set revoked_at = now()
    where token_hash = ${h} and kind = 'refresh' and revoked_at is null and expires_at > now()
    returning client_id, email, family, scope`;
  if (!row) {
    // 失効済みのリフレッシュが再び来た＝漏れた恐れ。一族ごと失効。
    // ただし同じクライアントから回転の直後（REFRESH_GRACE_S 秒以内）に来たものは、同時の2重送信とみなして一族は残す（レビュー指摘3）。
    const [old] = await sql`select family, client_id, (revoked_at > now() - make_interval(secs => ${REFRESH_GRACE_S})) as recent
      from mcp_tokens where token_hash = ${h} and kind = 'refresh'`;
    if (old && !(old.recent && old.client_id === client_id))
      await sql`update mcp_tokens set revoked_at = now() where family = ${old.family} and revoked_at is null`;
    return bad("invalid_grant", "refresh_token");
  }
  if (row.client_id !== client_id) {
    await sql`update mcp_tokens set revoked_at = now() where family = ${row.family} and revoked_at is null`;
    return bad("invalid_grant", "client");
  }
  if (row.email !== cfg().allowedEmail) return bad("invalid_grant", "account");
  return issuePair(sql, { client_id, email: row.email, family: row.family, scope: row.scope || SCOPE });
}

// Bearer の確かめ。形が違えば DB を見ずに null。
export async function verifyAccess(sql, authHeader) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(authHeader || ""));
  if (!m || !m[1].startsWith(AT_PREFIX) || m[1].length > 200) return null;
  await ensureOAuthTables(sql);
  const [row] = await sql`select client_id, email from mcp_tokens
    where token_hash = ${hashToken(m[1])} and kind = 'access' and revoked_at is null and expires_at > now()`;
  if (!row || row.email !== cfg().allowedEmail) return null;
  return row;
}

export async function logAccess(sql, who, tool, args) {
  const keep = {};
  for (const k of ["from", "to", "date", "property"]) if (args && typeof args[k] === "string") keep[k] = args[k].slice(0, 60);
  await sql`insert into mcp_access_log (email, client_id, tool, args) values (${who.email}, ${who.client_id || null}, ${tool}, ${sql.json(keep)})`
    .catch((e) => console.error("mcp_access_log", e.code || e.name));
}
