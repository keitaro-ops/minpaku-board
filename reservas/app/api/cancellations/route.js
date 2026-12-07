import { db } from "../../../lib/db.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Airbnbキャンセル一覧を CSV で返す（民泊実績表の毎月5日の定期タスクが読む）。
// 認証: ?secret= が CRON_SECRET と一致したときのみ返す（middleware では OPEN 扱い）。
// 列: 物件, サイト, 区分, 予約コード, IN, OUT, 泊数, first_seen_at, cancelled_detected_at
export async function GET(req) {
  const secret = new URL(req.url).searchParams.get("secret");
  if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) {
    return new Response("unauthorized", { status: 401 });
  }
  const sql = db();
  let rows = [];
  try {
    rows = await sql`
      select property_name, platform, res_code,
        to_char(check_in,'YYYY-MM-DD') as ci,
        to_char(check_out,'YYYY-MM-DD') as co,
        nights,
        to_char(first_seen_at, 'YYYY-MM-DD"T"HH24:MI:SS') as first_seen_at,
        to_char(cancelled_detected_at, 'YYYY-MM-DD"T"HH24:MI:SS') as cancelled_detected_at
      from reservation_seen
      where status = 'cancelled'
      order by cancelled_detected_at`;
  } catch (e) {
    return new Response("not ready", { status: 503 });
  }
  const esc = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const site = (p) => p === "airbnb" ? "Airbnb" : p === "booking" ? "Booking" : (p || "");
  const head = ["物件", "サイト", "区分", "予約コード", "IN", "OUT", "泊数", "first_seen_at", "cancelled_detected_at"];
  const lines = [head.join(",")];
  for (const r of rows) {
    lines.push([r.property_name, site(r.platform), "キャンセル", r.res_code || "", r.ci, r.co, r.nights, r.first_seen_at || "", r.cancelled_detected_at || ""].map(esc).join(","));
  }
  const csv = "﻿" + lines.join("\n");
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="cancellations.csv"',
      "cache-control": "no-store",
    },
  });
}
