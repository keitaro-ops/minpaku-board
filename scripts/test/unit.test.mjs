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
