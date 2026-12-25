// RFC 8414 認可サーバーメタデータ
import { baseUrl, SCOPE } from "../../../../lib/mcp/oauth.mjs";
export const dynamic = "force-dynamic";
export function GET(req) {
  const base = baseUrl(req);
  return Response.json({
    issuer: base,
    authorization_endpoint: `${base}/api/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
  }, { headers: { "Cache-Control": "no-store" } });
}
