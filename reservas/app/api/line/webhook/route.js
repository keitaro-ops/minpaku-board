import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { db } from "../../../../lib/db.mjs";
import { ensureLineTables, verifySignature, replyText, fetchGroupName, targetGroupName } from "../../../../lib/line.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// LINE の Webhook の受け口。公式アカウントが入ったグループのIDを記録する（送り先にするため）。
// 署名（X-Line-Signature）を LINE_CHANNEL_SECRET で確かめ、合わなければ何もしない。
// グループのメッセージの本文は保存しない（グループIDと時刻だけ）。
export async function POST(req) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-line-signature")))
    return NextResponse.json({ error: "bad signature" }, { status: 401 });
  let body = {};
  try { body = JSON.parse(raw); } catch {}
  const events = (body.events || []).filter((ev) => ev?.source?.type === "group" && ev.source.groupId);
  // LINE は数秒で返事がないとタイムアウト扱いにする。返事はすぐ返し、記録は後で行う（Vercel の waitUntil）。
  // 「検証」ボタンの送信（events が空）はデータベースに触れずに 200 を返す。
  if (events.length) waitUntil(handleEvents(events).catch((e) => console.error("line webhook", e)));
  return NextResponse.json({ ok: true }); // LINE には常に200を返す
}

async function handleEvents(events) {
  const sql = db();
  await ensureLineTables(sql);
  for (const ev of events) {
    const gid = ev?.source?.type === "group" ? ev.source.groupId : null;
    if (!gid) continue;
    if (ev.type === "leave") {
      await sql`update line_groups set left_at = now(), last_event_at = now() where group_id = ${gid}`;
      continue;
    }
    const isNew = (await sql`select 1 from line_groups where group_id = ${gid} and left_at is null`).length === 0;
    const name = isNew ? await fetchGroupName(gid) : null;
    await sql`insert into line_groups (group_id, group_name) values (${gid}, ${name})
      on conflict (group_id) do update set last_event_at = now(), left_at = null,
        group_name = coalesce(excluded.group_name, line_groups.group_name)`;
    if (ev.type === "join" && ev.replyToken) {
      const isTarget = name && name.normalize("NFKC").replace(/\s+/g, "") === targetGroupName().normalize("NFKC").replace(/\s+/g, "");
      await replyText(ev.replyToken, isTarget
        ? "予約統合ボードの連絡用アカウントです。平日の朝に、本日のチェックイン（清掃が外注の部屋）をお知らせします。"
        : "予約統合ボードの連絡用アカウントです。このグループには自動の連絡は送りません。");
    } else if (isNew) {
      // join を取り逃したグループ（Webhook設定前に招待済み）も、最初の発言で記録する。返信はしない。
    }
  }
}
