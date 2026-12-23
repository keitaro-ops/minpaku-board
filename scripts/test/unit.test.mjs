// 単体テスト（DBなし）：node --test scripts/test/unit.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
process.env.MCP_TOKEN_SECRET = "t".repeat(40);
const o = await import("../../reservas/lib/mcp/oauth.mjs");
const t = await import("../../reservas/lib/mcp/tools.mjs");

test("PKCE S256（A6）", () => {
  const v = crypto.randomBytes(32).toString("base64url");
  const c = crypto.createHash("sha256").update(v).digest("base64url");
  assert.equal(o.pkceOk(v, c), true);
  assert.equal(o.pkceOk(v + "x", c), false);
  assert.equal(o.pkceOk("short", c), false);
  assert.equal(o.pkceOk(v, ""), false);
});

test("戻り先の許可（A9）", () => {
  assert.equal(o.redirectAllowed("https://claude.ai/api/mcp/auth_callback"), true);
  assert.equal(o.redirectAllowed("http://localhost:33418/callback"), true);
  assert.equal(o.redirectAllowed("http://127.0.0.1:5000/cb"), true);
  for (const u of ["https://claude.ai/api/mcp/auth_callback/x", "https://evil.example/cb", "http://localhost.evil.example/cb",
    "https://localhost/cb", "http://user:pw@localhost/cb", "javascript:alert(1)", "claude.ai/api/mcp/auth_callback"])
    assert.equal(o.redirectAllowed(u), false, u);
});

test("署名つき state（改ざん・期限切れは読めない）", () => {
  const s = o.signState({ a: 1, exp: Math.floor(Date.now() / 1000) + 60 });
  assert.equal(o.readState(s).a, 1);
  const [b, m] = s.split(".");
  const forged = Buffer.from(JSON.stringify({ a: 2, exp: 9e9 })).toString("base64url") + "." + m;
  assert.equal(o.readState(forged), null);
  assert.equal(o.readState(o.signState({ a: 1, exp: 1 })), null);
  assert.equal(o.readState(s, "other-secret".repeat(4)), null);
  assert.equal(o.readState(b), null);
});

test("Google の IDトークンの確かめ（A4・A5）", () => {
  const base = { iss: "https://accounts.google.com", aud: "cid", exp: Math.floor(Date.now() / 1000) + 300, nonce: "n1",
    email: "tamura@taft.co.jp", email_verified: true, hd: "taft.co.jp" };
  const opt = { clientId: "cid", allowedEmail: "tamura@taft.co.jp", allowedHd: "taft.co.jp", nonce: "n1", issuers: ["https://accounts.google.com", "accounts.google.com"] };
  assert.equal(o.checkGoogleClaims(base, opt), null);
  assert.equal(o.checkGoogleClaims({ ...base, email: "TAMURA@taft.co.jp" }, opt), null);
  const ng = [{ email: "other@taft.co.jp" }, { email: "tamura@gmail.com", hd: undefined }, { email_verified: false }, { email_verified: undefined },
    { hd: undefined }, { hd: "example.com" }, { aud: "other" }, { iss: "https://evil.example" }, { exp: 1 }, { nonce: "n2" }, { nonce: undefined }];
  for (const p of ng) assert.notEqual(o.checkGoogleClaims({ ...base, ...p }, opt), null, JSON.stringify(p));
  assert.notEqual(o.checkGoogleClaims(base, { ...opt, allowedEmail: "" }), null);
  assert.notEqual(o.checkGoogleClaims(null, opt), null);
});

test("ハッシュは平文を含まない（A10）", () => {
  const tok = o.randomToken("mcp_at_");
  const h = o.hashToken(tok);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.ok(!h.includes(tok));
});

test("期間の確かめ（C2）", () => {
  assert.equal(t.checkRange("2026-12-01", "2027-01-31"), null); // 62日
  assert.notEqual(t.checkRange("2026-12-01", "2027-02-01"), null); // 63日
  assert.notEqual(t.checkRange("2026-12-10", "2026-12-01"), null);
  assert.notEqual(t.checkRange("2026/12/01", "2026-12-02"), null);
  assert.notEqual(t.checkRange("2026-02-30", "2026-03-02"), null);
  assert.notEqual(t.checkRange(undefined, "2026-03-02"), null);
});

test("本文の電話・メールを伏せる（B6）", () => {
  const cases = [
    ["TEL 090-1234-5678 まで", "TEL （電話） まで"], ["03(1234)5678", "（電話）"], ["(03)1234-5678", "（電話）"],
    ["+81 90 1234 5678", "（電話）"], ["０９０－１２３４－５６７８", "（電話）"], ["09012345678に", "（電話）に"],
    ["taro.y@example.co.jp", "（メール）"], ["taro＠gmail.com", "（メール）"], ["確認番号 1234567890123456", "確認番号 （番号）"],
    // 伏せないもの
    ["IN 12時 早入り 2026-12-23 15:00", "IN 12時 早入り 2026-12-23 15:00"], ["IN 12/24 15:00-16:00", "IN 12/24 15:00-16:00"],
    ["大人2・子1", "大人2・子1"], ["ブランケット2枚", "ブランケット2枚"], ["0時チェックイン", "0時チェックイン"], ["", ""],
  ];
  for (const [i, want] of cases) assert.equal(t.maskContact(i), want, i);
  assert.equal(t.maskContact(null), null);
});

test("本番では MCP_BASE_URL が無いと未設定扱い（レビュー指摘1）", () => {
  const keep = { ...process.env };
  Object.assign(process.env, { MCP_ALLOWED_EMAIL: "tamura@taft.co.jp", GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "s" });
  try {
    delete process.env.VERCEL_ENV; delete process.env.MCP_BASE_URL;
    assert.equal(o.configured(), true);
    process.env.VERCEL_ENV = "production";
    assert.equal(o.configured(), false);
    process.env.MCP_BASE_URL = "http://minpaku-board.vercel.app";
    assert.equal(o.configured(), false);
    process.env.MCP_BASE_URL = "https://minpaku-board.vercel.app";
    assert.equal(o.configured(), true);
  } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});
