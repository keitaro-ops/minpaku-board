// Claude のカスタムコネクタの入口（Streamable HTTP・読むだけ）。認証は /api/oauth/* の OAuth（田村さんの Google アカウントだけ）。
// middleware の OPEN に入れてあり、rb_auth の Cookie では通らない（Bearer だけを見る）。
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { db } from "../../../lib/db.mjs";
import { verifyAccess, baseUrl, prmUrl, configured } from "../../../lib/mcp/oauth.mjs";
import { buildServer } from "../../../lib/mcp/server.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function unauthorized(req, hadToken) {
  const h = `Bearer resource_metadata="${prmUrl(baseUrl(req))}"${hadToken ? ', error="invalid_token"' : ""}`;
  return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json", "WWW-Authenticate": h } });
}

async function handle(req) {
  const auth = req.headers.get("authorization");
  if (!configured()) return unauthorized(req, !!auth);
  let who = null;
  try { who = await verifyAccess(db(), auth); } catch (e) { console.error("mcp auth", e?.code || e?.name || "error"); return new Response("unavailable", { status: 503 }); }
  if (!who) return unauthorized(req, !!auth);
  const server = buildServer(db(), who);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try { return await transport.handleRequest(req); }
  finally { transport.close().catch(() => {}); server.close().catch(() => {}); }
}
export const POST = handle;
export const GET = handle;
export const DELETE = handle;
