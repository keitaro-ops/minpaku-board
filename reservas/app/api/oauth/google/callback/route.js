// Google からの戻り：IDトークンを確かめ、田村さんのアカウント（＋会社のドメイン）のときだけ認可コードを出す。
import { db } from "../../../../../lib/db.mjs";
import { cfg, configured, readState, issueCode, baseUrl, googleEndpoints, decodeJwtPayload, checkGoogleClaims } from "../../../../../lib/mcp/oauth.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (msg, status = 403) => new Response(`<!doctype html><meta charset="utf-8"><title>接続できません</title><p>${msg}</p>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

export async function GET(req) {
  if (!configured()) return page("この接続はまだ設定されていません。", 503);
  const q = new URL(req.url).searchParams;
  const st = readState(q.get("state"));
  if (!st) return page("ログインの期限が切れたか、正しくない要求です。最初からやり直してください。", 400);
  const back = (params) => { const u = new URL(st.ru); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v); if (st.st) u.searchParams.set("state", st.st); return Response.redirect(u.toString(), 302); };
  if (q.get("error") || !q.get("code")) return back({ error: "access_denied" });
  const c = cfg(), ep = googleEndpoints();
  let claims;
  try {
    const r = await fetch(ep.token, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: q.get("code"), client_id: c.googleClientId, client_secret: c.googleClientSecret,
        redirect_uri: `${baseUrl(req)}/api/oauth/google/callback`, grant_type: "authorization_code" }) });
    if (!r.ok) return page("Google のログインを確かめられませんでした。", 502);
    claims = decodeJwtPayload((await r.json()).id_token);
  } catch (e) { console.error("oauth google", e?.code || e?.name); return page("Google のログインを確かめられませんでした。", 502); }
  const why = checkGoogleClaims(claims, { clientId: c.googleClientId, allowedEmail: c.allowedEmail, allowedHd: c.allowedHd, nonce: st.n, issuers: ep.issuers });
  if (why) { console.warn("oauth denied:", why); return page("このアカウントでは接続できません（許可されたアカウントだけが使えます）。"); }
  try {
    const code = await issueCode(db(), { client_id: st.cid, redirect_uri: st.ru, code_challenge: st.cc, email: c.allowedEmail, resource: st.res, scope: st.sc });
    return back({ code });
  } catch (e) { console.error("oauth code", e?.code || e?.name); return page("一時的に使えません。", 503); }
}
