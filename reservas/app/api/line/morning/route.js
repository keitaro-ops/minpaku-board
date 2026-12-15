import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
import { okJobSecret } from "../../../../lib/secret.mjs";
import { todayCleanings, lineText, jstToday } from "../../../../lib/today.mjs";
import { ensureLineTables, activeGroups, pushText, targetGroupName } from "../../../../lib/line.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// 清掃のLINEグループへ、本日の外注清掃（次のチェックインとメモつき）を送る。Apps Script が平日の朝に呼ぶ。
// ?secret=（CRON_SECRET か INBOUND_SECRET）必須。?dry=1 は送らずに文面だけ返す。?date= で日付指定（dry のときだけ）。
// 送り先は名前が「タフト 民泊清掃」（LINE_TARGET_GROUP）のグループだけ。送るのは平日（月〜金）だけ・同じ日に同じグループへは1回だけ（line_push_log）・該当0件の日は送らない（通数の節約）。
export async function GET(req) {
  const u = new URL(req.url);
  if (!okJobSecret(u.searchParams.get("secret"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const dry = u.searchParams.get("dry") === "1";
  const d = u.searchParams.get("date");
  const date = dry && d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : jstToday();
  const sql = db();
  try {
    const rows = await todayCleanings(sql, date);
    const msg = lineText(date, rows);
    const dow = new Date(date + "T00:00:00Z").getUTCDay();
    if (dry) return NextResponse.json({ date, dry: true, weekday: dow >= 1 && dow <= 5, ...msg });
    if (dow === 0 || dow === 6) return NextResponse.json({ date, skipped: "weekend", count: msg.count });
    if (msg.count === 0) return NextResponse.json({ date, skipped: "none", count: 0 });
    await ensureLineTables(sql);
    const groups = await activeGroups(sql);
    if (!groups.length) return NextResponse.json({ date, skipped: "no_group", target: targetGroupName(), count: msg.count }, { status: 409 });
    const results = [];
    for (const g of groups) {
      const done = await sql`select 1 from line_push_log where kind = 'morning' and date = ${date} and group_id = ${g} and status = 200`;
      if (done.length) { results.push({ group: g.slice(0, 6) + "…", skipped: "already_sent" }); continue; }
      const r = await pushText(g, msg.text);
      await sql`insert into line_push_log (kind, date, group_id, count, status) values ('morning', ${date}, ${g}, ${msg.count}, ${r.status})
        on conflict (kind, date, group_id) do update set status = excluded.status, count = excluded.count, sent_at = now()`;
      results.push({ group: g.slice(0, 6) + "…", status: r.status, error: r.error });
    }
    const ok = results.every((x) => x.status === 200 || x.skipped);
    return NextResponse.json({ date, count: msg.count, results }, { status: ok ? 200 : 502 });
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 500 });
  }
}
