import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
import { ensureLineTables, targetGroupName, isTargetName } from "../../../../lib/line.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 清掃LINEの状態の確認用（ボードにログインした人だけ。middleware で保護）。鍵の値は返さない。
export async function GET() {
  const sql = db();
  await ensureLineTables(sql);
  const groups = await sql`select left(group_id, 6) || '…' as id, group_name, joined_at, last_event_at, left_at from line_groups order by joined_at`;
  const pushes = await sql`select kind, to_char(date,'YYYY-MM-DD') as date, left(group_id, 6) || '…' as group_id, count, status, sent_at
    from line_push_log order by sent_at desc limit 10`;
  return NextResponse.json({
    target: targetGroupName(),
    secret_set: !!process.env.LINE_CHANNEL_SECRET,
    token_set: !!process.env.LINE_CHANNEL_ACCESS_TOKEN,
    groups: groups.map((g) => ({ ...g, is_target: isTargetName(g.group_name) && !g.left_at })), pushes,
  });
}
