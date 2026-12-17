import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 金額の仮置き。Airbnb の画面（別サイト）からはボードのログインが届かないので、ここに一旦置き、
// ログインした画面から /api/amounts/apply で中身を確かめて取り込む。仮置きだけでは何も反映されない。
// POST 本文（text/plain の JSON）：{ items: [...] }（/api/amounts の POST と同じ形、最大600件）
export async function POST(req) {
  const text = await req.text();
  if (text.length > 400000) return NextResponse.json({ error: "大きすぎる" }, { status: 413 });
  let b; try { b = JSON.parse(text); } catch { return NextResponse.json({ error: "JSONではない" }, { status: 400 }); }
  const items = Array.isArray(b.items) ? b.items.slice(0, 600) : [];
  if (!items.length) return NextResponse.json({ error: "items が空" }, { status: 400 });
  const sql = db();
  await sql`create table if not exists amount_stage (id serial primary key, created_at timestamptz not null default now(),
    count integer not null, payload jsonb not null, applied_at timestamptz)`;
  await sql`delete from amount_stage where created_at < now() - interval '1 day'`;
  const [r] = await sql`insert into amount_stage (count, payload) values (${items.length}, ${sql.json(items)}) returning id`;
  return NextResponse.json({ ok: true, id: r.id, count: items.length });
}
