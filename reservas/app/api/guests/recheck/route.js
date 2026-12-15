import { NextResponse } from "next/server";
import { db } from "../../../../lib/db.mjs";
import { ensureRecheckTable } from "../../../../lib/recheck.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const jstDate = (plusDays) => new Date(Date.now() + 9 * 3600e3 + plusDays * 86400e3).toISOString().slice(0, 10);

// GET ?date=YYYY-MM-DD（既定は明日）：その日チェックインの Airbnb 予約（予約コード・予約のリンク・いまの人数・前回の確認）
export async function GET(req) {
  const d0 = new URL(req.url).searchParams.get("date");
  const date = d0 && /^\d{4}-\d{2}-\d{2}$/.test(d0) ? d0 : jstDate(1);
  const sql = db();
  await ensureRecheckTable(sql);
  const rows = await sql`
    select r.property_name, to_char(r.check_in,'YYYY-MM-DD') as check_in, to_char(r.check_out,'YYYY-MM-DD') as check_out,
           r.res_code, r.res_url, g.adults, g.children, m.adults as manual_adults, m.children as manual_children,
           to_char(k.checked_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as last_checked_at
    from reservations r
    left join overrides o on o.property_name = r.property_name and o.check_in = r.check_in and o.check_out = r.check_out
    left join guest_counts g on g.res_code = r.res_code
    left join guest_manual m on m.property_name = r.property_name and m.check_in = r.check_in and m.check_out = r.check_out
    left join guest_rechecks k on k.res_code = r.res_code
    where r.platform = 'airbnb' and coalesce(o.type, r.type) = 'booking' and r.check_in = ${date}::date
    order by r.property_name`;
  return NextResponse.json({ date, reservations: rows });
}

// POST {res_code, adults, children, note?}：Airbnb の予約画面で読んだ人数を保存し、前の人数と比べた結果を返す。
// 人数はメール取込と同じ guest_counts（予約コード単位）を更新する。手入力の人数（guest_manual）があるときは上書きせず、違いを返す。
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  const code = String(b.res_code || "").trim();
  const adults = parseInt(b.adults, 10), children = Math.max(0, parseInt(b.children, 10) || 0);
  if (!code || !Number.isFinite(adults) || adults < 1)
    return NextResponse.json({ error: "res_code と adults（1以上）が必要" }, { status: 400 });
  const sql = db();
  await ensureRecheckTable(sql);
  const [r] = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co
    from reservations where res_code = ${code} and platform = 'airbnb' order by check_in desc limit 1`;
  if (!r) return NextResponse.json({ error: "予約コードが見つからない", res_code: code }, { status: 404 });
  const [g] = await sql`select adults, children from guest_counts where res_code = ${code}`;
  const [m] = await sql`select adults, children from guest_manual where property_name = ${r.property_name} and check_in = ${r.ci} and check_out = ${r.co}`;
  const prev = m || g || null;
  const changed = !!prev && (prev.adults !== adults || (prev.children || 0) !== children);
  await sql`insert into guest_counts (res_code, adults, children, updated_at) values (${code}, ${adults}, ${children}, now())
    on conflict (res_code) do update set adults = excluded.adults, children = excluded.children, updated_at = now()`;
  await sql`insert into guest_rechecks (res_code, checked_at, adults, children, prev_adults, prev_children, changed, note)
    values (${code}, now(), ${adults}, ${children}, ${prev?.adults ?? null}, ${prev?.children ?? null}, ${changed}, ${String(b.note || "").slice(0, 200)})
    on conflict (res_code) do update set checked_at = now(), adults = excluded.adults, children = excluded.children,
      prev_adults = excluded.prev_adults, prev_children = excluded.prev_children, changed = excluded.changed, note = excluded.note`;
  return NextResponse.json({ ok: true, property_name: r.property_name, check_in: r.ci, check_out: r.co,
    prev, now: { adults, children }, changed,
    manual_differs: !!m && (m.adults !== adults || (m.children || 0) !== children) });
}
