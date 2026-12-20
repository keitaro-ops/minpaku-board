// RFC 9728 保護資源メタデータ（/.well-known/oauth-protected-resource と …/api/mcp の両方で返す）
import { baseUrl, resourceUrl, SCOPE } from "../../../../lib/mcp/oauth.mjs";
export const dynamic = "force-dynamic";
export function GET(req) {
  const base = baseUrl(req);
  return Response.json({ resource: resourceUrl(base), authorization_servers: [base], bearer_methods_supported: ["header"],
    scopes_supported: [SCOPE], resource_name: "民泊 予約統合ボード" }, { headers: { "Cache-Control": "no-store" } });
}
