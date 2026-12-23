// RFC 7591 動的クライアント登録（公開クライアントのみ。戻り先は Claude とループバックだけ）
import { db } from "../../../../lib/db.mjs";
import { registerClient } from "../../../../lib/mcp/oauth.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req) {
  let b;
  try { b = await req.json(); } catch { return Response.json({ error: "invalid_client_metadata" }, { status: 400 }); }
  try {
    const r = await registerClient(db(), b || {});
    if (r.error) return Response.json({ error: r.error }, { status: r.status || 400 });
    return Response.json({ ...r, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"], client_id_issued_at: Math.floor(Date.now() / 1000) }, { status: 201 });
  } catch (e) { console.error("oauth register", e?.code || e?.name); return Response.json({ error: "server_error" }, { status: 500 }); }
}
