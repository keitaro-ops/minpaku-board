import { NextResponse } from "next/server";
import { db } from "../../../lib/db.mjs";
import { GROUPS, GROUP_HELP, opGroup, isAssigned } from "../../../lib/amounts.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 物件の運営区分（自主運営・管理1・管理2）。管理者・運用者だけ（middleware）。
// GET → { groups, help, assigned: {物件名: 区分}, properties: [{ name, group, assigned }] }
// POST { name, group }（group が空なら登録を消す）／ POST { rename: { from, to } }（物件名の変更に合わせる）
async function load(sql) {
  const [st] = await sql`select data from board_settings where id = 1`;
  return st?.data?.opGroups || {};
}
async function save(sql, og) {
  await sql`insert into board_settings (id, data, updated_at) values (1, ${sql.json({ opGroups: og })}, now())
    on conflict (id) do update set data = board_settings.data || ${sql.json({ opGroups: og })}, updated_at = now()`;
}
export async function GET() {
  const sql = db();
  const og = await load(sql);
  const names = (await sql`select distinct property_name from reservations order by property_name`).map((r) => r.property_name);
  return NextResponse.json({ groups: GROUPS, help: GROUP_HELP, assigned: og,
    properties: names.map((n) => ({ name: n, group: opGroup(n, og), assigned: isAssigned(n, og) })) });
}
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  const sql = db();
  const og = { ...(await load(sql)) };
  if (b.rename && b.rename.from && b.rename.to) {
    const { from, to } = b.rename;
    if (og[from] && !og[to]) og[to] = og[from];
    delete og[from];
  } else {
    const name = String(b.name || "").trim();
    if (!name) return NextResponse.json({ error: "物件名がない" }, { status: 400 });
    if (b.group && !GROUPS.includes(b.group)) return NextResponse.json({ error: "区分が違う" }, { status: 400 });
    if (b.group) og[name] = b.group; else delete og[name];
  }
  await save(sql, og);
  return NextResponse.json({ ok: true, assigned: og });
}
