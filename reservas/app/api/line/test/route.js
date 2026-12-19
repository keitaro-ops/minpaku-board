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
  if (b.real) return sendToday();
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

// POST {real:true}：今日の分を本番と同じ文面（【テスト送信】なし）で送る。朝の自動送信を逃した日の手動送信用（管理者のみ）。
// 本番と同じ記録（line_push_log）を使うので、同じ日に二重には送らない。
async function sendToday() {
  const date = jstToday();
  const sql = db();
  const msg = lineText(date, await todayCleanings(sql, date));
  if (msg.count === 0) return NextResponse.json({ date, skipped: "none", count: 0 });
  await ensureLineTables(sql);
  const groups = await activeGroups(sql);
  if (!groups.length) return NextResponse.json({ date, error: "送り先のグループがありません" }, { status: 409 });
  const results = [];
  for (const g of groups) {
    const done = await sql`select 1 from line_push_log where kind = 'morning' and date = ${date} and group_id = ${g} and status = 200`;
    if (done.length) { results.push({ group: g.slice(0, 6) + "…", skipped: "already_sent" }); continue; }
    const r = await pushText(g, msg.text);
    await sql`insert into line_push_log (kind, date, group_id, count, status) values ('morning', ${date}, ${g}, ${msg.count}, ${r.status})
      on conflict (kind, date, group_id) do update set status = excluded.status, count = excluded.count, sent_at = now()`;
    results.push({ group: g.slice(0, 6) + "…", status: r.status, error: r.error });
  }
  return NextResponse.json({ date, count: msg.count, results });
}
