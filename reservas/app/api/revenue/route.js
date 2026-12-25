import { NextResponse } from "next/server";
import { db } from "../../../lib/db.mjs";
import { loadAmounts, amountFor, splitNights, opGroup, isAssigned, GROUPS } from "../../../lib/amounts.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// GET ?months=2026-12,2027-01
// 月別・物件別・運営区分別の宿泊料（清掃料込み・宿泊税抜き）・OTA手数料・純額・泊数と、金額が未登録の予約。
export async function GET(req) {
  const u = new URL(req.url);
  const months = (u.searchParams.get("months") || "").split(",").map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}$/.test(s));
  if (!months.length) return NextResponse.json({ error: "months=YYYY-MM,... を指定" }, { status: 400 });
  months.sort();
  const from = months[0] + "-01";
  const last = months[months.length - 1];
  const to = new Date(Date.UTC(+last.slice(0, 4), +last.slice(5, 7), 1)).toISOString().slice(0, 10);
  const sql = db();
  const [st] = await sql`select data from board_settings where id = 1`;
  const overrides = st?.data?.opGroups || {};
  const A = await loadAmounts(sql);
  const res = await sql`select property_name, platform, to_char(check_in,'YYYY-MM-DD') as check_in,
      to_char(check_out,'YYYY-MM-DD') as check_out, res_code, res_url
    from reservations where type = 'booking' and check_out > ${from}::date and check_in < ${to}::date`;
  const empty = () => ({ nights: 0, room: 0, clean: 0, fee: 0, tax: 0, missingNights: 0 });
  const prop = {}, grp = {}, missing = [];
  const add = (o, n) => { o.nights++; o.room += n.room; o.clean += n.clean; o.fee += n.fee; o.tax += n.tax; };
  for (const r of res) {
    const a = amountFor(r, A);
    const g = opGroup(r.property_name, overrides);
    const nights = a ? splitNights(r, a) : [];
    let counted = false;
    const days = [];
    for (let t = new Date(r.check_in + "T00:00:00Z"); t < new Date(r.check_out + "T00:00:00Z"); t = new Date(+t + 86400000)) days.push(t.toISOString().slice(0, 10));
    for (const d of days) {
      const m = d.slice(0, 7);
      if (!months.includes(m)) continue;
      counted = true;
      const P = ((prop[r.property_name] ||= { group: g, months: {} }).months[m] ||= empty());
      const G = ((grp[g] ||= {})[m] ||= empty());
      const n = nights.find((x) => x.date === d);
      if (n) { add(P, n); add(G, n); } else { P.nights++; P.missingNights++; G.nights++; G.missingNights++; }
    }
    if (counted && !a) missing.push({ property_name: r.property_name, platform: r.platform, check_in: r.check_in, check_out: r.check_out, res_code: r.res_code || "", res_url: r.res_url || "" });
  }
  const fin = (o) => ({ nights: o.nights, missingNights: o.missingNights, revenue: Math.round(o.room + o.clean), fee: Math.round(o.fee), net: Math.round(o.room + o.clean - o.fee), tax: Math.round(o.tax) });
  const groups = {};
  for (const g of GROUPS) { groups[g] = {}; for (const m of months) groups[g][m] = fin(grp[g]?.[m] || empty()); }
  const total = {};
  for (const m of months) {
    const t = empty();
    for (const g of GROUPS) { const x = grp[g]?.[m]; if (x) for (const k of Object.keys(t)) t[k] += x[k]; }
    total[m] = fin(t);
  }
  const properties = Object.entries(prop).sort(([a], [b]) => a.localeCompare(b, "ja"))
    .map(([name, p]) => ({ name, group: p.group, assigned: isAssigned(name, overrides), months: Object.fromEntries(months.map((m) => [m, fin(p.months[m] || empty())])) }));
  return NextResponse.json({ months, definition: "宿泊料＝1泊料金＋清掃料（宿泊税抜き）、純額＝宿泊料−OTA手数料。月またぎは1泊ごとに按分。", groups, total, properties, missingCount: missing.length, missing,
    unassigned: properties.filter((p) => !p.assigned).map((p) => ({ name: p.name, group: p.group })) });
}
