import { NextResponse } from "next/server";
import { db } from "../../../lib/db.mjs";
import { buildingOf, contactOf } from "../../../lib/parking.mjs";
import { noteCounts } from "../../../lib/notes.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const DAY = 86400000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const nights = (a, b) => {
  const n = Math.round((new Date(b) - new Date(a)) / DAY);
  return Number.isFinite(n) && n > 0 ? n : 1;
};
const key = (n, ci, co) => `${n}|${ci}|${co}`;
// クエリは1本ずつ順番に実行する。Supabase の接続プーラー経由で1本の接続に複数クエリを
// 重ねて流す（Promise.all）と応答が返らなくなり、予約一覧がタイムアウトしていた（2026-10-30）。
const inSeries = async (fns) => { const out = []; for (const f of fns) out.push(await f()); return out; };

export async function GET() {
  try {
    const sql = db();
    const [resv, ov, ci, cl, sp, rd, mm, gc, cf, gman, pk, pmsg, bh, cx, nc] = await inSeries([
      () => sql`select property_name, area, platform, type,
                 to_char(check_in,'YYYY-MM-DD') as check_in,
                 to_char(check_out,'YYYY-MM-DD') as check_out,
                 res_code, res_url from reservations`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, type from overrides`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, submitted from checkin_status`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, status, memo from cleaning_status`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, boundaries from splits`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, ready from ready_status`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, memo from memo_status`,
      () => sql`select res_code, adults, children, guest_name from guest_counts`,
      () => sql`select res_code from change_flags where acknowledged = false`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, adults, children from guest_manual`,
      () => sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, parking from parking_status`.catch(() => []),
      () => sql`select message_id, property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, intent, text, thread_url
          from parking_messages order by sent_at`.catch(() => []),
      // 過去のブロック使用履歴（恒久保存）。予約に残っていない分もボードに表示するため。
      () => sql`select property_name, area, platform,
                 to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, nights, summary
                 from block_history where check_out < current_date`.catch(() => []),
      // Airbnbキャンセル（iCalから消えた予約）。区分「キャンセル」として表示するため。
      () => sql`select property_name, area, platform, res_code,
                 to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, nights,
                 first_seen_at, cancelled_detected_at
                 from reservation_seen where status = 'cancelled'`.catch(() => []),
      // 予約ごとの追記メモの件数（reservation_notes）。表が無くても一覧は出す。
      () => noteCounts(sql).catch(() => []),
    ]);

    const gcM = new Map(gc.map((x) => [x.res_code, x]));
    const cfSet = new Set(cf.map((x) => x.res_code));
    const gmM = new Map(gman.map((x) => [key(x.property_name, x.check_in, x.check_out), x]));

    const ovM = new Map(ov.map((x) => [key(x.property_name, x.check_in, x.check_out), x.type]));
    const ciM = new Map(ci.map((x) => [key(x.property_name, x.check_in, x.check_out), x.submitted]));
    const clM = new Map(cl.map((x) => [key(x.property_name, x.check_in, x.check_out), x]));
    const spM = new Map(sp.map((x) => [key(x.property_name, x.check_in, x.check_out), x.boundaries]));
    const rdM = new Map(rd.map((x) => [key(x.property_name, x.check_in, x.check_out), x.ready]));
    const mmM = new Map(mm.map((x) => [key(x.property_name, x.check_in, x.check_out), x.memo]));
    const pkM = new Map(pk.map((x) => [key(x.property_name, x.check_in, x.check_out), x.parking]));
    // 駐車場共有建物の予約ごとのゲスト連絡（必要/不要/質問のみ/連絡なし）
    // 追記メモ：res_code で結んだ分を優先、無ければ 物件+IN+OUT
    const ncCode = new Map(), ncKey = new Map();
    const addN = (m, k, x) => { const v = m.get(k) || { n: 0, open: 0 }; v.n += x.n; v.open += x.open; m.set(k, v); };
    for (const x of nc) { if (x.res_code) addN(ncCode, x.res_code, x); else addN(ncKey, key(x.property_name, x.check_in, x.check_out), x); }
    const pmM = new Map();
    for (const m of pmsg) { const k = key(m.property_name, m.check_in, m.check_out); if (!pmM.has(k)) pmM.set(k, []); pmM.get(k).push(m); }

    const out = [];
    for (const r of resv) {
      const type = ovM.get(key(r.property_name, r.check_in, r.check_out)) ?? r.type;
      // 分割の境界を厳格に検証（不正なら分割しない＝壊れない）
      let segments = [[r.check_in, r.check_out, false]];
      const bnd = spM.get(key(r.property_name, r.check_in, r.check_out));
      if (bnd) {
        const cuts = [...new Set(String(bnd).split(",").map((s) => s.trim()))]
          .filter((d) => DATE_RE.test(d) && d > r.check_in && d < r.check_out)
          .sort();
        if (cuts.length > 0) {
          const pts = [r.check_in, ...cuts, r.check_out];
          segments = [];
          for (let i = 0; i < pts.length - 1; i++) segments.push([pts[i], pts[i + 1], true]);
        }
      }
      for (const [sci, sco, isSeg] of segments) {
        const k = key(r.property_name, sci, sco);
        const cln = clM.get(k);
        const g = !isSeg && r.res_code ? gcM.get(r.res_code) : null;
        const gmv = gmM.get(k); // 手動人数（物件+IN+OUT）: あれば優先
        const adults = gmv ? gmv.adults : (g ? g.adults : null);
        const children = gmv ? gmv.children : (g ? g.children : null);
        out.push({
          property_name: r.property_name, area: r.area, platform: r.platform,
          type: isSeg ? "booking" : type,
          check_in: sci, check_out: sco, nights: nights(sci, sco),
          res_code: isSeg ? null : r.res_code, res_url: r.res_url,
          info_submitted: ciM.get(k) ?? false,
          ready: rdM.get(k) ?? false,
          parking: pkM.get(k) ?? false,
          parking_contact: buildingOf(r.property_name) ? contactOf(pmM.get(key(r.property_name, r.check_in, r.check_out))) : null,
          memo: mmM.get(k) ?? "",
          notes: (() => { const a = ncKey.get(k), c = !isSeg && r.res_code ? ncCode.get(r.res_code) : null;
            return a || c ? { n: (a?.n || 0) + (c?.n || 0), open: (a?.open || 0) + (c?.open || 0) } : null; })(),
          adults: adults,
          children: children,
          guest_name: g ? g.guest_name : "",
          changed: !isSeg && r.res_code ? cfSet.has(r.res_code) : false,
          cleaning_status: cln ? cln.status : "unrequested",
          cleaning_memo: cln ? cln.memo : "",
          split_ci: isSeg ? r.check_in : null,
          split_co: isSeg ? r.check_out : null,
        });
      }
    }
    // 過去のブロック使用履歴を補完（予約テーブルに残っていない分だけ）。
    // 既存の予約/ブロックと同一(物件+IN+OUT)は重複表示しない。ブロックとして薄く表示できるよう history:true を付与。
    const resvKeys = new Set(resv.map((r) => key(r.property_name, r.check_in, r.check_out)));
    for (const b of bh || []) {
      const k = key(b.property_name, b.check_in, b.check_out);
      if (resvKeys.has(k)) continue;
      resvKeys.add(k);
      out.push({
        property_name: b.property_name, area: b.area || "", platform: b.platform,
        type: "block",
        check_in: b.check_in, check_out: b.check_out, nights: b.nights || nights(b.check_in, b.check_out),
        res_code: null, res_url: null,
        info_submitted: false, ready: false, parking: false, parking_contact: null,
        memo: "", adults: null, children: null, guest_name: "",
        changed: false, cleaning_status: "unrequested", cleaning_memo: "",
        split_ci: null, split_co: null, history: true,
      });
    }
    // Airbnbキャンセルを区分「キャンセル」として合流（今も生きている予約コードは除外）。
    const liveCodes = new Set(resv.filter((r) => r.res_code).map((r) => r.res_code));
    for (const c of cx || []) {
      if (c.res_code && liveCodes.has(c.res_code)) continue;
      out.push({
        property_name: c.property_name, area: c.area || "", platform: c.platform,
        type: "cancelled",
        check_in: c.check_in, check_out: c.check_out, nights: c.nights || nights(c.check_in, c.check_out),
        res_code: c.res_code || null, res_url: null,
        info_submitted: false, ready: false, parking: false, parking_contact: null,
        memo: "", adults: null, children: null, guest_name: "",
        changed: false, cleaning_status: "unrequested", cleaning_memo: "",
        split_ci: null, split_co: null,
        first_seen_at: c.first_seen_at || null, cancelled_detected_at: c.cancelled_detected_at || null,
      });
    }
    out.sort((a, b) => a.property_name.localeCompare(b.property_name) || a.check_in.localeCompare(b.check_in));
    return NextResponse.json({ reservations: out });
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e), reservations: [] }, { status: 500 });
  }
}
