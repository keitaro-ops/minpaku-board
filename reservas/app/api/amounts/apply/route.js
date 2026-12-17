import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
import { POST as saveAmounts } from "../route.js";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 仮置き（amount_stage）の確認と取り込み。ログインした管理者・運用者だけ（middleware）。
// GET：未取り込みの仮置き一覧（id・件数・時刻・先頭3件）／POST { id }：その仮置きを取り込む（1回だけ）
export async function GET() {
  const sql = db();
  const rows = await sql`select id, created_at, count, payload from amount_stage where applied_at is null order by id`.catch(() => []);
  return NextResponse.json({ stages: rows.map((r) => ({ id: r.id, created_at: r.created_at, count: r.count, sample: r.payload.slice(0, 3) })) });
}
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  const sql = db();
  const [st] = await sql`update amount_stage set applied_at = now() where id = ${Number(b.id) || 0} and applied_at is null returning payload`;
  if (!st) return NextResponse.json({ error: "仮置きが無い（取り込み済み）" }, { status: 404 });
  return saveAmounts(new Request("http://local/api/amounts", { method: "POST", body: JSON.stringify({ items: st.payload }) }));
}
