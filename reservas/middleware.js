import { NextResponse } from "next/server";

async function tokenFor(role) {
  const data = new TextEncoder().encode(`${role}::${process.env.APP_SECRET || ""}`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const OPEN = ["/login", "/api/login", "/api/cron", "/api/inbound", "/api/cancellations", "/api/today", "/api/line/webhook", "/api/line/morning", "/api/amounts/stage"];
// 非GETで admin のみ許可するパス
const ADMIN_ONLY = ["/api/settings", "/api/feeds", "/api/rename", "/api/webhooks", "/api/line/test"];
// 読むのも admin だけのパス（通知先URL・iCal の URL を返すため。2026-12-26）
const ADMIN_READ = ["/api/feeds", "/api/webhooks"];

// 画像最適化の口（/_next/image）は誰にも開けない（R-20261223-1）。next/image は使っていない。
const IMAGE_OPTIMIZER = "/_next/image";

export async function middleware(req) {
  const { pathname } = req.nextUrl;
  const method = req.method;
  if (pathname === IMAGE_OPTIMIZER || pathname.startsWith(IMAGE_OPTIMIZER + "/"))
    return new NextResponse("Not Found", { status: 404, headers: { "Cache-Control": "no-store", "X-Image-Optimizer": "disabled" } });
  if (OPEN.some((p) => pathname === p || pathname.startsWith(p + "/"))) return NextResponse.next();

  const token = req.cookies.get("rb_auth")?.value;
  let role = null;
  if (token) {
    for (const r of ["admin", "staff", "cleanlead", "viewer"]) {
      if (token === (await tokenFor(r))) { role = r; break; }
    }
  }
  if (!role) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const url = req.nextUrl.clone(); url.pathname = "/login"; return NextResponse.redirect(url);
  }

  // 物件・iCal・通知先の設定ページと、その URL を返す API は管理者のみ（GETも含め制限）
  if (role !== "admin") {
    if (pathname === "/settings" || pathname.startsWith("/settings/")) {
      const url = req.nextUrl.clone(); url.pathname = "/"; return NextResponse.redirect(url);
    }
    if (ADMIN_READ.some((p) => pathname === p || pathname.startsWith(p + "/")))
      return NextResponse.json({ error: "権限がありません（管理者のみ）" }, { status: 403 });
  }

  // 清掃費集計ページは管理者・運用者のみ
  if ((pathname === "/billing" || pathname.startsWith("/billing/")) && role !== "admin" && role !== "staff") {
    const url = req.nextUrl.clone(); url.pathname = "/"; return NextResponse.redirect(url);
  }

  // 単価(rates)・清掃費集計(billing)は管理者・運用者のみ（GETも含め制限）
  if (pathname === "/api/rates" || pathname.startsWith("/api/rates/") || pathname === "/api/billing" || pathname.startsWith("/api/billing/")
      || pathname === "/api/opgroups" || pathname === "/api/amounts" || pathname.startsWith("/api/amounts/") || pathname === "/api/revenue" || pathname.startsWith("/api/revenue/")) {
    if (role !== "admin" && role !== "staff") return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  // 権限チェック（書き込み系）
  if (method !== "GET") {
    // 現場(viewer)は一切書き込み不可
    if (role === "viewer") return NextResponse.json({ error: "権限がありません（閲覧のみ）" }, { status: 403 });
    // 清掃責任者(cleanlead)は清掃予定(cleanings)のみ書き込み可
    if (role === "cleanlead") {
      const cleaningOK = pathname === "/api/cleanings" || pathname.startsWith("/api/cleanings/");
      if (!cleaningOK) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
    if (ADMIN_ONLY.some((p) => pathname === p || pathname.startsWith(p + "/")) && role !== "admin")
      return NextResponse.json({ error: "権限がありません（管理者のみ）" }, { status: 403 });
  }
  return NextResponse.next();
}

// _next/image も middleware を通す（上で 404 にするため）
export const config = { matcher: ["/((?!_next/static|favicon.ico).*)"] };
