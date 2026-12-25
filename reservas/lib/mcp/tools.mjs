// MCP の読むだけの道具4つ（R-20261209-3 ③）。
// 返す項目は許可リスト方式：ここで明示した項目だけを返す。
// 返さないもの：ゲスト名（guest_counts / change_flags）、ゲストのメッセージ本文（parking_messages.text）、
//   iCal の summary / res_url、料金・単価・請求、Webhook / iCal の URL、清掃・点検の自由記述メモ。
// 返すもの（田村さんの決定）：予約コード、予約の1行メモ（memo_status）と追記メモ（reservation_notes）の本文。
//   ただし本文の中の電話番号・メールアドレスの形は maskContact で伏せる（2026-12-23）。
import { PARKING_BUILDINGS, buildingOf, contactOf } from "../parking.mjs";
import { ensureNotesTable } from "../notes.mjs";

// 本文の中の電話番号・メールアドレスの形は伏せて返す（田村さんの決定 2026-12-23）。
// メール：xxx@yyy.zz（全角の＠も）。
// 電話：0 か +（国番号）で始まり、数字を10〜13けた含み、区切り（- ‐ ー − ( ) 空白 .）だけでつながったもの。
// 区切りのない10けた以上の数字の並び（確認番号など）も「（番号）」に伏せる。日付・時刻（2026-12-23 15:00 など）は伏せない。
const EMAIL_RE = /[A-Za-z0-9._%+\-]+[@＠][A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?:[+＋][0-9０-９]{1,3}[\s\-‐－ー−]?|(?<![0-9０-９])[(（]?[0０])[0-9０-９\s\-‐－ー−().（）]{7,18}[0-9０-９]/g;
const LONG_RE = /(?<![0-9０-９])[0-9０-９]{10,}/g;
const digitsIn = (x) => (x.match(/[0-9０-９]/g) || []).length;
export function maskContact(v) {
  if (typeof v !== "string" || !v) return v;
  return v.replace(EMAIL_RE, "（メール）")
    .replace(PHONE_RE, (m) => { const n = digitsIn(m); return n >= 10 && n <= 13 ? "（電話）" : m; })
    .replace(LONG_RE, "（番号）");
}

export const MAX_SPAN_DAYS = 62;
const DAY = 86400000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const key = (n, ci, co) => `${n}|${ci}|${co}`;
const nights = (a, b) => { const n = Math.round((new Date(b) - new Date(a)) / DAY); return Number.isFinite(n) && n > 0 ? n : 1; };
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const inSeries = async (fns) => { const out = []; for (const f of fns) out.push(await f()); return out; };
const md = (s) => { const [, m, d] = s.split("-"); return `${Number(m)}/${Number(d)}`; };

export function validDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const t = Date.parse(s + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}
// 期間の確かめ（DB を読む前に）。to は含む。
export function checkRange(from, to) {
  if (!validDate(from) || !validDate(to)) return "from・to は YYYY-MM-DD で指定してください";
  if (to < from) return "to は from 以降にしてください";
  const span = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
  if (span > MAX_SPAN_DAYS) return `期間は${MAX_SPAN_DAYS}日以内にしてください（指定は${span}日）`;
  return null;
}

// ---- 予約一覧（/api/reservations と同じ合成。キャンセルは除く） ----
export async function fetchReservations(sql, { from, to, property }) {
  await ensureNotesTable(sql);
  const prop = property ? String(property).slice(0, 120) : null;
  const [resv, ov, ci, cl, sp, rd, mm, gc, cf, gman, pk, bh, notes] = await inSeries([
    () => sql`select property_name, area, platform, type, to_char(check_in,'YYYY-MM-DD') as check_in,
               to_char(check_out,'YYYY-MM-DD') as check_out, res_code from reservations
             where check_out > ${from}::date and check_in <= ${to}::date and (${prop}::text is null or property_name = ${prop})`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, type from overrides`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, submitted from checkin_status`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, status from cleaning_status`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, boundaries from splits`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, ready from ready_status`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, memo from memo_status`,
    () => sql`select res_code, adults, children from guest_counts`,
    () => sql`select res_code from change_flags where acknowledged = false`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, adults, children from guest_manual`,
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, parking from parking_status`.catch(() => []),
    () => sql`select property_name, area, platform, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out
             from block_history where check_out < current_date and check_out > ${from}::date and check_in <= ${to}::date
               and (${prop}::text is null or property_name = ${prop})`.catch(() => []),
    () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, res_code,
               kind, body, task_status, author, to_char(created_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as created_at
             from reservation_notes where deleted_at is null order by created_at, id`,
  ]);
  const M = (rows, f) => new Map(rows.map((x) => [key(x.property_name, x.check_in, x.check_out), f(x)]));
  const ovM = M(ov, (x) => x.type), ciM = M(ci, (x) => x.submitted), clM = M(cl, (x) => x.status), spM = M(sp, (x) => x.boundaries);
  const rdM = M(rd, (x) => x.ready), mmM = M(mm, (x) => x.memo), gmM = M(gman, (x) => x), pkM = M(pk, (x) => x.parking);
  const gcM = new Map(gc.map((x) => [x.res_code, x]));
  const cfSet = new Set(cf.map((x) => x.res_code));
  const nKey = new Map(), nCode = new Map();
  for (const n of notes) {
    const v = { kind: n.kind, body: maskContact(n.body), task_status: n.task_status, author: maskContact(n.author), created_at: n.created_at };
    if (n.res_code) { if (!nCode.has(n.res_code)) nCode.set(n.res_code, []); nCode.get(n.res_code).push(v); }
    else { const k = key(n.property_name, n.check_in, n.check_out); if (!nKey.has(k)) nKey.set(k, []); nKey.get(k).push(v); }
  }
  const out = [];
  for (const r of resv) {
    const type = ovM.get(key(r.property_name, r.check_in, r.check_out)) ?? r.type;
    let segments = [[r.check_in, r.check_out, false]];
    const bnd = spM.get(key(r.property_name, r.check_in, r.check_out));
    if (bnd) {
      const cuts = [...new Set(String(bnd).split(",").map((s) => s.trim()))].filter((d) => DATE_RE.test(d) && d > r.check_in && d < r.check_out).sort();
      if (cuts.length) { const pts = [r.check_in, ...cuts, r.check_out]; segments = []; for (let i = 0; i < pts.length - 1; i++) segments.push([pts[i], pts[i + 1], true]); }
    }
    for (const [sci, sco, isSeg] of segments) {
      if (!(sco > from && sci <= to)) continue;
      const k = key(r.property_name, sci, sco);
      const g = !isSeg && r.res_code ? gcM.get(r.res_code) : null;
      const gmv = gmM.get(k);
      const code = isSeg ? null : r.res_code || null;
      out.push({
        property: r.property_name, area: r.area || "", platform: r.platform, type: isSeg ? "booking" : type,
        check_in: sci, check_out: sco, nights: nights(sci, sco), res_code: code,
        adults: gmv ? gmv.adults : g ? g.adults : null, children: gmv ? gmv.children : g ? g.children : null,
        parking: pkM.get(k) ?? false, info_submitted: ciM.get(k) ?? false, ready: rdM.get(k) ?? false,
        cleaning_status: clM.get(k) || "unrequested", changed: code ? cfSet.has(code) : false,
        memo: maskContact(mmM.get(k) ?? ""), notes: [...(nKey.get(k) || []), ...(code ? nCode.get(code) || [] : [])],
      });
    }
  }
  const seen = new Set(resv.map((r) => key(r.property_name, r.check_in, r.check_out)));
  for (const b of bh) {
    const k = key(b.property_name, b.check_in, b.check_out);
    if (seen.has(k)) continue; seen.add(k);
    out.push({ property: b.property_name, area: b.area || "", platform: b.platform, type: "block", check_in: b.check_in, check_out: b.check_out,
      nights: nights(b.check_in, b.check_out), res_code: null, adults: null, children: null, parking: false, info_submitted: false,
      ready: false, cleaning_status: "unrequested", changed: false, memo: "", notes: [], history: true });
  }
  out.sort((a, b) => a.property.localeCompare(b.property) || a.check_in.localeCompare(b.check_in));
  return out;
}

const CLEAN = { unrequested: "清掃未依頼", requested: "清掃依頼済み", inhouse: "自社清掃" };
export function reservationsText(list, from, to) {
  const lines = [`予約 ${from}〜${to}：${list.length}件（ブロック含む・キャンセル除く）`];
  for (const r of list) {
    const ppl = r.adults != null ? ` 大人${r.adults}${r.children ? `・子${r.children}` : ""}` : "";
    const flags = [r.type === "block" ? "ブロック" : null, r.parking ? "🚗" : null, r.changed ? "⚠️変更あり" : null,
      r.type === "booking" ? CLEAN[r.cleaning_status] || r.cleaning_status : null, r.ready ? "確認済み" : null].filter(Boolean).join(" ");
    lines.push(`- ${r.property} ${md(r.check_in)}→${md(r.check_out)}（${r.nights}泊）${r.platform}${r.res_code ? ` ${r.res_code}` : ""}${ppl} ${flags}`.trimEnd());
    if (r.memo) lines.push(`  メモ：${r.memo}`);
    for (const n of r.notes) lines.push(`  追記[${n.kind}${n.task_status === "open" ? "・未準備" : n.task_status === "done" ? "・済" : ""}] ${n.body}（${n.author} ${n.created_at}）`);
  }
  return lines.join("\n");
}

// ---- 駐車場 ----
export async function fetchParking(sql, { from, to }) {
  const list = (await fetchReservations(sql, { from, to })).filter((r) => r.type === "booking" && buildingOf(r.property));
  const pmsg = await sql`select message_id, property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, intent
      from parking_messages order by sent_at`.catch(() => []);
  const pmM = new Map();
  for (const m of pmsg) { const k = key(m.property_name, m.check_in, m.check_out); if (!pmM.has(k)) pmM.set(k, []); pmM.get(k).push(m); }
  const buildings = Object.entries(PARKING_BUILDINGS).map(([name, capacity]) => {
    const rs = list.filter((r) => buildingOf(r.property) === name).map((r) => {
      const c = contactOf(pmM.get(key(r.property, r.check_in, r.check_out)));
      return { property: r.property, check_in: r.check_in, check_out: r.check_out, res_code: r.res_code, parking: r.parking, contact: c.status, contact_manual: c.manual };
    });
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const used = rs.filter((r) => r.parking && r.check_in <= d && d < r.check_out).length;
      const want = rs.filter((r) => r.contact === "want" && r.check_in <= d && d < r.check_out).length;
      days.push({ date: d, used, want, capacity, over: used > capacity });
    }
    return { building: name, capacity, reservations: rs, days };
  });
  return { from, to, buildings };
}
const CONTACT = { want: "必要", no_car: "不要", question: "質問のみ", none: "連絡なし" };
export function parkingText(p) {
  const lines = [`駐車場 ${p.from}〜${p.to}`];
  for (const b of p.buildings) {
    lines.push(`■ ${b.building}（${b.capacity}台）予約${b.reservations.length}件`);
    for (const r of b.reservations) lines.push(`- ${r.property} ${md(r.check_in)}→${md(r.check_out)} ${r.parking ? "🚗あり" : "🚗なし"} 連絡：${CONTACT[r.contact] || r.contact}`);
    const over = b.days.filter((d) => d.over).map((d) => md(d.date));
    if (over.length) lines.push(`  ⚠️台数超過：${over.join("、")}`);
  }
  return lines.join("\n");
}

// ---- 清掃・チェックイン（入れ替え） ----
export async function fetchTurnovers(sql, { from, to }) {
  const list = (await fetchReservations(sql, { from: addDays(from, -1), to })).filter((r) => r.type === "booking");
  const [cls, chk] = await inSeries([
    () => sql`select property_name, to_char(date,'YYYY-MM-DD') as date, kind, coalesce(status,'approved') as status
             from cleanings where date between ${from}::date and ${to}::date order by date, property_name`.catch(() =>
          sql`select property_name, to_char(date,'YYYY-MM-DD') as date, kind, 'approved' as status from cleanings where date between ${from}::date and ${to}::date`),
    () => sql`select property_name, to_char(date,'YYYY-MM-DD') as date from check_log where date between ${from}::date and ${to}::date`.catch(() => []),
  ]);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const outs = list.filter((r) => r.check_out === d), ins = list.filter((r) => r.check_in === d);
    const props = [...new Set([...outs, ...ins].map((r) => r.property))].sort();
    const items = props.map((p) => {
      const o = outs.find((r) => r.property === p), i = ins.find((r) => r.property === p);
      const pick = (r) => (r ? { check_in: r.check_in, check_out: r.check_out, res_code: r.res_code, adults: r.adults, children: r.children,
        cleaning_status: r.cleaning_status, info_submitted: r.info_submitted, ready: r.ready } : null);
      return { property: p, same_day: !!(o && i), out: pick(o), in: pick(i),
        prep: [...(i ? i.notes : []), ...(o ? o.notes : [])].filter((n) => n.task_status === "open").map((n) => ({ kind: n.kind, body: n.body })) };
    });
    days.push({ date: d, items,
      cleanings: cls.filter((c) => c.date === d).map((c) => ({ property: c.property_name, kind: c.kind, status: c.status })),
      checks: chk.filter((c) => c.date === d).map((c) => ({ property: c.property_name })) });
  }
  return { from, to, days };
}
export function turnoversText(t) {
  const lines = [`清掃・チェックイン ${t.from}〜${t.to}`];
  for (const d of t.days) {
    if (!d.items.length && !d.cleanings.length && !d.checks.length) continue;
    lines.push(`■ ${md(d.date)}`);
    for (const it of d.items) {
      const s = it.same_day ? "OUT→IN（当日入れ替え）" : it.out ? "OUTのみ" : "INのみ";
      const c = it.out ? ` ${CLEAN[it.out.cleaning_status] || it.out.cleaning_status}` : "";
      lines.push(`- ${it.property} ${s}${c}${it.in && !it.in.info_submitted ? " 事前情報未提出" : ""}`);
      for (const p of it.prep) lines.push(`  準備[${p.kind}] ${p.body}`);
    }
    for (const c of d.cleanings) lines.push(`- 清掃予定 ${c.property}（${c.kind === "outsourced" ? "外注" : "自社"}${c.status !== "approved" ? `・${c.status}` : ""}）`);
    for (const c of d.checks) lines.push(`- 点検済み ${c.property}`);
  }
  if (lines.length === 1) lines.push("（予定なし）");
  return lines.join("\n");
}

// ---- ダブルブッキング ----
export async function fetchConflicts(sql) {
  const rows = await sql`select property_name, detail, to_char(detected_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as detected_at
      from booking_conflicts where resolved = false order by detected_at`.catch(() => []);
  const side = (x) => (x && typeof x === "object" ? { platform: String(x.platform || ""), check_in: String(x.ci || ""), check_out: String(x.co || "") } : null);
  return rows.map((r) => {
    let d = {};
    try { d = JSON.parse(r.detail || "{}"); } catch {}
    return { property: r.property_name, detected_at: r.detected_at, a: side(d.a), b: side(d.b),
      overlap: d.overlap ? { check_in: String(d.overlap.ci || ""), check_out: String(d.overlap.co || "") } : null };
  });
}
export function conflictsText(list) {
  if (!list.length) return "未解決のダブルブッキングはありません";
  return [`未解決のダブルブッキング：${list.length}件`, ...list.map((c) =>
    `- ${c.property} ${c.a ? `${c.a.platform} ${c.a.check_in}〜${c.a.check_out}` : "?"} と ${c.b ? `${c.b.platform} ${c.b.check_in}〜${c.b.check_out}` : "?"}（検知 ${c.detected_at}）`)].join("\n");
}
