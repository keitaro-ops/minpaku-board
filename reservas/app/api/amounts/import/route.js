import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
import { POST as saveAmounts } from "../route.js";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 使い捨ての鍵つきで金額をまとめて受け取る（本文は text/plain の JSON：{ token, items }）。
export async function POST(req) {
  const text = await req.text();
  let b; try { b = JSON.parse(text); } catch { return NextResponse.json({ error: "JSONではない" }, { status: 400 }); }
  const sql = db();
  const [t] = await sql`update import_tokens set used = true
    where token = ${String(b.token || "")} and used = false and expires_at > now() returning token`.catch(() => []);
  if (!t) return NextResponse.json({ error: "鍵が無効" }, { status: 401 });
  const r = await saveAmounts(new Request("http://local/api/amounts", { method: "POST", body: JSON.stringify({ items: b.items || [] }) }));
  return r;
}
