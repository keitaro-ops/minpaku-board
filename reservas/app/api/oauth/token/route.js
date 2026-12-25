// トークンの口（form-urlencoded）。authorization_code（PKCE 必須）と refresh_token（回転）。
import { db } from "../../../../lib/db.mjs";
import { configured, exchangeCode, refresh } from "../../../../lib/mcp/oauth.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const H = { "Cache-Control": "no-store", Pragma: "no-cache" };

export async function POST(req) {
  if (!configured()) return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers: H });
  let p;
  try {
    const ct = req.headers.get("content-type") || "";
    p = ct.includes("application/json") ? await req.json() : Object.fromEntries(new URLSearchParams(await req.text()));
  } catch { return Response.json({ error: "invalid_request" }, { status: 400, headers: H }); }
  try {
    let r;
    if (p.grant_type === "authorization_code") r = await exchangeCode(db(), p);
    else if (p.grant_type === "refresh_token") r = await refresh(db(), p);
    else return Response.json({ error: "unsupported_grant_type" }, { status: 400, headers: H });
    if (r.error) return Response.json({ error: r.error, error_description: r.error_description }, { status: r.status || 400, headers: H });
    return Response.json(r, { headers: H });
  } catch (e) { console.error("oauth token", e?.code || e?.name); return Response.json({ error: "server_error" }, { status: 500, headers: H }); }
}
