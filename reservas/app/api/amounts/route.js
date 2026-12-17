import { NextResponse } from "next/server";
import { db } from "../../../lib/db.mjs";
import { ensureAmountTables, loadAmounts, amountFor } from "../../../lib/amounts.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD[&platform=airbnb|booking][&all=1]
//   その期間に泊がかかる予約（区分＝予約）のうち、金額が未登録のもの（all=1 なら全件）を返す。
export async function GET(req) {
  const u = new URL(req.url);
  const from = u.searchParams.get("from") || new Date().toISOString().slice(0, 10);
  const to = u.searchParams.get("to") || "2099-12-31";
  const plat = u.searchParams.get("platform");
  const all = u.searchParams.get("all") === "1";
  const sql = db();
  const A = await loadAmounts(sql);
  const res = await sql`select property_name, platform, to_char(check_in,'YYYY-MM-DD') as check_in,
      to_char(check_out,'YYYY-MM-DD') as check_out, res_code, res_url
    from reservations where type = 'booking' and check_out > ${from}::date and check_in < ${to}::date
    order by check_in, property_name`;
  const list = res
    .filter((r) => !plat || r.platform === plat)
    .map((r) => ({ ...r, amount: amountFor(r, A) }))
    .filter((r) => all || !r.amount);
  return NextResponse.json({ from, to, count: list.length, reservations: list });
}

// POST { items: [{ platform, res_code?, booking_id?, property_name?, check_in?, check_out?,
//   nightly?: [[date, price]], accommodation?, cleaning_fee, host_fee, tax, payout, status?, source }] }
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  const items = Array.isArray(b.items) ? b.items : [b];
  const sql = db();
  await ensureAmountTables(sql);
  const int = (x) => (x === null || x === undefined || x === "" ? null : Math.round(Number(String(x).replace(/[^\d.-]/g, ""))));
  const D = /^\d{4}-\d{2}-\d{2}$/;
  const saved = [], errors = [];
  for (const it of items) {
    const platform = String(it.platform || "").toLowerCase();
    const key = platform === "booking" ? (it.booking_id ? `BK:${it.booking_id}` : "") : String(it.res_code || "");
    if (!key) { errors.push({ item: it, error: "予約コード／予約番号がない" }); continue; }
    const nightly = (Array.isArray(it.nightly) ? it.nightly : []).filter((x) => Array.isArray(x) && D.test(x[0])).map(([d, p]) => [d, int(p) || 0]);
    const accommodation = int(it.accommodation) ?? nightly.reduce((s, x) => s + x[1], 0);
    if (!accommodation && !nightly.length) { errors.push({ key, error: "宿泊料がない" }); continue; }
    const ci = D.test(it.check_in || "") ? it.check_in : null, co = D.test(it.check_out || "") ? it.check_out : null;
    await sql`insert into reservation_amounts (amount_key, platform, res_code, property_name, check_in, check_out,
        nightly, accommodation, cleaning_fee, host_fee, tax, payout, status, source, fetched_at)
      values (${key}, ${platform}, ${String(it.res_code || "")}, ${String(it.property_name || "")}, ${ci}, ${co},
        ${sql.json(nightly)}, ${accommodation}, ${int(it.cleaning_fee) || 0}, ${Math.abs(int(it.host_fee) || 0)},
        ${int(it.tax) || 0}, ${int(it.payout)}, ${String(it.status || "")}, ${String(it.source || "")}, now())
      on conflict (amount_key) do update set platform = excluded.platform, res_code = excluded.res_code,
        property_name = case when excluded.property_name <> '' then excluded.property_name else reservation_amounts.property_name end,
        check_in = coalesce(excluded.check_in, reservation_amounts.check_in), check_out = coalesce(excluded.check_out, reservation_amounts.check_out),
        nightly = excluded.nightly, accommodation = excluded.accommodation, cleaning_fee = excluded.cleaning_fee,
        host_fee = excluded.host_fee, tax = excluded.tax, payout = excluded.payout, status = excluded.status,
        source = excluded.source, fetched_at = now()`;
    saved.push(key);
  }
  return NextResponse.json({ ok: true, saved: saved.length, errors });
}
