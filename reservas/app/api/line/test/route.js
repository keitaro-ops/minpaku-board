import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
import { todayCheckins, todayCleanings, lineText, mailText, jstToday } from "../../../../lib/today.mjs";
import { ensureLineTables, activeGroups, pushText } from "../../../../lib/line.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// 清掃LINEのテスト送信（ボードにログインした人だけ。middleware で保護）。
// GET …?date=YYYY-MM-DD で文面だけ見る（送らない。&mail=1 で朝のメールの文面）。POST {date, send:true} で【テスト送信】を頭に付けて送る。
// 平日・0件の判定はしない（テストのため）。送信の記録（line_push_log）には残さない＝本番の朝の送信には影響しない。
async function build(date) {
  const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : jstToday();
  const msg = lineText(d, await todayCleanings(db(), d));
  return { date: d, count: msg.count, text: "【テスト送信】\n" + msg.text };
}
export async function GET(req) {
  const u = new URL(req.url);
  if (u.searchParams.get("mail") === "1") {
    // 朝のメール（minpaku@fly-arts.com）の文面の確認用。送らない。
    const d0 = u.searchParams.get("date");
    const d = d0 && /^\d{4}-\d{2}-\d{2}$/.test(d0) ? d0 : jstToday();
    const sql = db();
    const rows = await todayCheckins(sql, d);
    const cleanings = await todayCleanings(sql, d, { includeInhouse: true });
    return NextResponse.json({ date: d, mail: mailText(d, rows, cleanings) });
  }
  return NextResponse.json(await build(u.searchParams.get("date")));
}
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  const m = await build(b.date);
  if (!b.send) return NextResponse.json(m);
  const sql = db();
  await ensureLineTables(sql);
  const groups = await activeGroups(sql);
  if (!groups.length) return NextResponse.json({ ...m, error: "送り先のグループがありません" }, { status: 409 });
  const results = [];
  for (const g of groups) results.push({ group: g.slice(0, 6) + "…", ...(await pushText(g, m.text)) });
  return NextResponse.json({ ...m, results }, { status: results.every((r) => r.status === 200) ? 200 : 502 });
}
