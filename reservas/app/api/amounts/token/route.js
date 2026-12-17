import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ログイン済み（管理者・運用者）の画面から、金額の取り込み用の使い捨ての鍵を出す（15分・1回限り）。
// Airbnb の画面（別のサイト）からボードへ金額を送るとき、ボードのログインの Cookie が届かないため。
export async function POST() {
  const sql = db();
  await sql`create table if not exists import_tokens (token text primary key, expires_at timestamptz not null, used boolean not null default false)`;
  await sql`delete from import_tokens where expires_at < now()`;
  const token = [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await sql`insert into import_tokens (token, expires_at) values (${token}, now() + interval '15 minutes')`;
  return NextResponse.json({ token, expires_in_min: 15 });
}
