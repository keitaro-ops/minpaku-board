import { NextResponse } from "next/server";
import { db } from "../../../lib/db.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let ensured = false;
async function ensure(sql) {
  if (ensured) return;
  await sql`alter table property_notes add column if not exists listing_url text not null default ''`;
  ensured = true;
}

export async function GET() {
  const sql = db();
  await ensure(sql);
  const rows = await sql`select property_name, note, address, biller_id, listing_url from property_notes`;
  return NextResponse.json({ notes: rows });
}

// { property_name, note?, address?, biller_id?, listing_url? }
// 送られてきた項目だけ書き換える（送られない項目は今の値のまま）。全部空になったら行を消す。
// 書けるのは管理者・運用者（middleware で清掃・清掃2の POST を止めている）。
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  if (!b.property_name) return NextResponse.json({ error: "property_name 必須" }, { status: 400 });
  const sql = db();
  await ensure(sql);
  const [cur] = await sql`select note, address, biller_id, listing_url from property_notes where property_name = ${b.property_name}`;
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const note = has("note") ? String(b.note || "").slice(0, 1000) : cur?.note || "";
  const address = has("address") ? String(b.address || "").slice(0, 300) : cur?.address || "";
  const billerId = has("biller_id") ? (b.biller_id ? Number(b.biller_id) : null) : cur?.biller_id ?? null;
  let listing = has("listing_url") ? String(b.listing_url || "").trim().slice(0, 500) : cur?.listing_url || "";
  if (listing && !/^https:\/\/([a-z0-9-]+\.)*airbnb\.[a-z.]+\//i.test(listing)) {
    return NextResponse.json({ error: "AirbnbのURL（https://www.airbnb.jp/rooms/…）を入れてください" }, { status: 400 });
  }
  if (!note && !address && !billerId && !listing) {
    await sql`delete from property_notes where property_name = ${b.property_name}`;
    return NextResponse.json({ ok: true, cleared: true });
  }
  await sql`
    insert into property_notes (property_name, note, address, biller_id, listing_url) values (${b.property_name}, ${note}, ${address}, ${billerId}, ${listing})
    on conflict (property_name) do update set note = excluded.note, address = excluded.address, biller_id = excluded.biller_id, listing_url = excluded.listing_url`;
  return NextResponse.json({ ok: true });
}
