import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db, roleToken } from "../../../lib/db.mjs";
import { addNote, listNotes, resolveTarget, ensureNotesTable } from "../../../lib/notes.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 予約ごとの追記メモ（画面から）。権限は middleware（viewer・cleanlead は書き込み不可）。
// 書いた人は Cookie の役割名（admin / staff）。個人の区別は今のボードには無い。
async function roleOf() {
  const t = cookies().get("rb_auth")?.value;
  if (!t) return null;
  for (const r of ["admin", "staff", "cleanlead", "viewer"]) if (t === (await roleToken(r))) return r;
  return null;
}

// GET /api/notes?property_name=&check_in=&check_out=&res_code=
export async function GET(req) {
  const q = Object.fromEntries(new URL(req.url).searchParams);
  const sql = db();
  const t = await resolveTarget(sql, q);
  if (t.error) return NextResponse.json({ error: t.error }, { status: t.status });
  return NextResponse.json({ notes: await listNotes(sql, t) });
}

// POST { property_name, check_in, check_out, res_code?, kind?, body, task? }
// Airbnbメッセージの定期タスク（ログイン済みのボードの画面から呼ぶ）は { via: "airbnb-task", source_ref } を付ける。
// その場合は書いた人を「Claude（Airbnbメッセージ）」とし、同じ source_ref は二重に書かない（2026-12-20）。
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  const role = await roleOf();
  const viaTask = b.via === "airbnb-task" && b.source_ref;
  const r = viaTask
    ? await addNote(db(), { ...b, source_ref: String(b.source_ref) }, "claude:airbnb-msg", "airbnb-message")
    : await addNote(db(), { ...b, source_ref: null }, role || "unknown", "manual");
  return NextResponse.json(r, { status: r.error ? r.status : 200 });
}

// PATCH { id, task_status: "done" | "open" } または { id, delete: true }（論理削除）。本文は変えない。
export async function PATCH(req) {
  const b = await req.json().catch(() => ({}));
  const id = Number(b.id);
  if (!id) return NextResponse.json({ error: "id が必要" }, { status: 400 });
  const role = (await roleOf()) || "unknown";
  const sql = db();
  await ensureNotesTable(sql);
  if (b.delete) {
    await sql`update reservation_notes set deleted_at = now() where id = ${id} and deleted_at is null`;
    return NextResponse.json({ ok: true, deleted: true });
  }
  if (b.task_status === "done")
    await sql`update reservation_notes set task_status = 'done', done_at = now(), done_by = ${role} where id = ${id}`;
  else if (b.task_status === "open")
    await sql`update reservation_notes set task_status = 'open', done_at = null, done_by = null where id = ${id}`;
  else return NextResponse.json({ error: "task_status が不正" }, { status: 400 });
  return NextResponse.json({ ok: true });
}
