// 認可の入口：Claude の要求を確かめ、署名つき state に詰めて Google のログインへ送る。
import crypto from "node:crypto";
import { db } from "../../../../lib/db.mjs";
import { cfg, configured, getClient, signState, baseUrl, resourceUrl, googleEndpoints, SCOPE } from "../../../../lib/mcp/oauth.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (msg, status = 400) => new Response(`<!doctype html><meta charset="utf-8"><title>接続できません</title><p>${msg}</p>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

export async function GET(req) {
  if (!configured()) return page("この接続はまだ設定されていません。", 503);
  const q = new URL(req.url).searchParams;
  const client_id = q.get("client_id"), redirect_uri = q.get("redirect_uri");
  let client;
  try { client = await getClient(db(), client_id); } catch (e) { console.error("oauth authorize", e?.code || e?.name); return page("一時的に使えません。", 503); }
  // 戻り先が登録と違うときは、戻らずにここで止める（不正な転送を防ぐ）
  if (!client || !redirect_uri || !(client.redirect_uris || []).includes(redirect_uri)) return page("クライアントか戻り先が正しくありません。");
  const back = (error) => { const u = new URL(redirect_uri); u.searchParams.set("error", error); if (q.get("state")) u.searchParams.set("state", q.get("state")); return Response.redirect(u.toString(), 302); };
  if (q.get("response_type") !== "code") return back("unsupported_response_type");
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9\-_]{43}$/.test(q.get("code_challenge") || "")) return back("invalid_request");
  const base = baseUrl(req);
  const resource = q.get("resource");
  if (resource && resource.replace(/\/$/, "") !== resourceUrl(base)) return back("invalid_target");
  const c = cfg();
  const nonce = crypto.randomBytes(16).toString("base64url");
  const state = signState({ cid: client_id, ru: redirect_uri, cc: q.get("code_challenge"), st: q.get("state") || "",
    res: resourceUrl(base), sc: SCOPE, n: nonce, exp: Math.floor(Date.now() / 1000) + 600 });
  const g = new URL(googleEndpoints().auth);
  g.searchParams.set("client_id", c.googleClientId);
  g.searchParams.set("redirect_uri", `${base}/api/oauth/google/callback`);
  g.searchParams.set("response_type", "code");
  g.searchParams.set("scope", "openid email");
  g.searchParams.set("state", state);
  g.searchParams.set("nonce", nonce);
  g.searchParams.set("hd", c.allowedHd);
  g.searchParams.set("login_hint", c.allowedEmail);
  // 毎回 Google の同意画面を出す（1クリックでコードが出ないように。レビュー指摘5）
  g.searchParams.set("prompt", "consent select_account");
  return Response.redirect(g.toString(), 302);
}
