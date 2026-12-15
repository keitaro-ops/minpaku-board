import { NextResponse } from "next/server";
import { db } from "../../../lib/db.mjs";
import { todayCheckins, todayCleanings, mailText, jstToday } from "../../../lib/today.mjs";
import { okJobSecret } from "../../../lib/secret.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// 当日チェックインの一覧と、朝のメールの本文。Apps Script（minpaku-inbound）が毎朝8:30すぎに読む。
// 認証: ?secret= が CRON_SECRET か INBOUND_SECRET と一致したときのみ（middleware では OPEN 扱い）。?date=YYYY-MM-DD で日付指定可（確認用）。
export async function GET(req) {
  const u = new URL(req.url);
  if (!okJobSecret(u.searchParams.get("secret")))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const d = u.searchParams.get("date");
  const date = d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : jstToday();
  try {
    const sql = db();
    const rows = await todayCheckins(sql, date);
    const cleanings = await todayCleanings(sql, date, { includeInhouse: true });
    return NextResponse.json({ date, checkins: rows, cleanings, mail: mailText(date, rows, cleanings) });
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 500 });
  }
}
