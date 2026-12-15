// 当日チェックインの一覧（朝の連絡用）。メール（minpaku@fly-arts.com）と、後で作る清掃LINEの両方の元データ。
// ゲスト名は返さない（メール・LINEに出さないため）。人数・泊数・メモ本文・🚗・清掃の依頼状況を返す。
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const key = (n, ci, co) => `${n}|${ci}|${co}`;
const nightsOf = (a, b) => Math.max(1, Math.round((new Date(b) - new Date(a)) / 86400000));
export const jstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export async function todayCheckins(sql, date) {
  // クエリは1本ずつ（Supabaseのプーラー経由で並列にすると応答が返らないことがあるため。reservations と同じ流儀）
  const resv = await sql`select property_name, platform, type, res_code,
      to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out
      from reservations where check_in <= ${date}::date and check_out > ${date}::date`;
  const ov = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, type from overrides`;
  const sp = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, boundaries from splits`;
  const mm = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, memo from memo_status`;
  const cl = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, status from cleaning_status`;
  const gc = await sql`select res_code, adults, children from guest_counts`;
  const gm = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, adults, children from guest_manual`;
  const pk = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, parking from parking_status`.catch(() => []);
  const [st] = await sql`select data from board_settings where id = 1`.catch(() => []);
  // 清掃：その予約の前の清掃（前のチェックアウト〜当日の間で一番新しいもの）と業者。外注かどうかは業者名で決める
  //（「自社」「自社(アルバイト)」以外の業者＝外注。業者なしは区分 kind=outsourced のときだけ外注）。
  const cls = await sql`select c.property_name, to_char(c.date,'YYYY-MM-DD') as date, c.kind, v.name as vendor_name
      from cleanings c left join vendors v on v.id = c.vendor_id
      where c.date between ${date}::date - 60 and ${date}::date order by c.date`.catch(() => []);
  const prevCo = await sql`select property_name, to_char(max(check_out),'YYYY-MM-DD') as co from reservations
      where type = 'booking' and check_out <= ${date}::date group by property_name`.catch(() => []);

  const M = (rows, f) => new Map(rows.map((x) => [key(x.property_name, x.ci, x.co), f(x)]));
  const ovM = M(ov, (x) => x.type), spM = M(sp, (x) => x.boundaries), mmM = M(mm, (x) => x.memo),
        clM = M(cl, (x) => x.status), gmM = M(gm, (x) => x), pkM = M(pk, (x) => x.parking);
  const gcM = new Map(gc.map((x) => [x.res_code, x]));
  const prevM = new Map(prevCo.map((x) => [x.property_name, x.co]));
  const cleaningFor = (name, ci) => {
    const from = prevM.get(name) || "0000-00-00";
    const hit = cls.filter((c) => c.property_name === name && c.date <= ci && c.date >= from).pop();
    if (!hit) return null;
    const vendor = hit.vendor_name || "";
    const outsourced = vendor ? !vendor.startsWith("自社") : hit.kind === "outsourced";
    return { date: hit.date, vendor: vendor || (hit.kind === "outsourced" ? "外注" : "自社"), outsourced };
  };

  const settings = st?.data || {};
  const noCleanIds = (settings.tags || []).filter((t) => t.name === "清掃不要").map((t) => t.id);
  const noClean = new Set(Object.entries(settings.propTags || {})
    .filter(([, ids]) => (ids || []).some((id) => noCleanIds.includes(id))).map(([n]) => n));
  const order = settings.order || [];
  const pos = (n) => { const i = order.indexOf(n); return i === -1 ? 1e9 : i; };

  const out = [];
  for (const r of resv) {
    const type = ovM.get(key(r.property_name, r.check_in, r.check_out)) ?? r.type;
    if (type !== "booking") continue;
    // 連結予約の分割：当日始まりの区間を探す
    let segs = [[r.check_in, r.check_out, false]];
    const bnd = spM.get(key(r.property_name, r.check_in, r.check_out));
    if (bnd) {
      const cuts = [...new Set(String(bnd).split(",").map((s) => s.trim()))]
        .filter((d) => DATE_RE.test(d) && d > r.check_in && d < r.check_out).sort();
      if (cuts.length) { const p = [r.check_in, ...cuts, r.check_out]; segs = p.slice(0, -1).map((d, i) => [d, p[i + 1], true]); }
    }
    for (const [ci, co, isSeg] of segs) {
      if (ci !== date) continue;
      const k = key(r.property_name, ci, co);
      const g = !isSeg && r.res_code ? gcM.get(r.res_code) : null;
      const man = gmM.get(k);
      out.push({
        property_name: r.property_name, platform: r.platform,
        check_in: ci, check_out: co, nights: nightsOf(ci, co),
        adults: man ? man.adults : g ? g.adults : null,
        children: man ? man.children : g ? g.children : null,
        memo: mmM.get(k) || "",
        parking: !!pkM.get(k),
        cleaning_status: clM.get(k) || "unrequested",   // requested=外注に依頼済み / inhouse=自社 / unrequested=未依頼
        no_clean: noClean.has(r.property_name),
        cleaning: cleaningFor(r.property_name, ci),
      });
    }
  }
  out.sort((a, b) => pos(a.property_name) - pos(b.property_name) || a.property_name.localeCompare(b.property_name));
  return out;
}

const PLAT = { airbnb: "Airbnb", booking: "Booking" };
const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const people = (r) => r.adults == null ? "人数未取得" : `${r.adults + (r.children || 0)}名` + (r.children ? `（子${r.children}）` : "");

// メール本文（清掃不要タグの物件は外す）
export function mailText(date, rows) {
  const list = rows.filter((r) => !r.no_clean);
  const w = "日月火水木金土"[new Date(date + "T00:00:00Z").getUTCDay()];
  const subject = `【本日のチェックイン】${md(date)}(${w}) ${list.length}件` + (list.some((r) => r.memo) ? `／メモあり${list.filter((r) => r.memo).length}件` : "");
  const lines = [`${md(date)}(${w}) のチェックイン ${list.length}件（清掃不要の物件は除く）`, ""];
  if (!list.length) lines.push("本日のチェックインはありません。");
  for (const r of list) {
    lines.push(`■ ${r.property_name}（${PLAT[r.platform] || r.platform}）${r.nights}泊・〜${md(r.check_out)} ${people(r)}${r.parking ? " 🚗駐車場あり" : ""}`);
    lines.push(r.memo ? `　メモ：${r.memo}` : "　メモ：なし");
  }
  lines.push("", "※ 予約統合ボードの内容（自動送信）。https://minpaku-board.vercel.app/");
  return { subject, body: lines.join("\n") };
}

// 当日の外注清掃（清掃のLINEグループ向け。田村さんの基準 2026-12-15「今日清掃に入る分を送ってほしい」）。
// 外注＝業者名が「自社」「自社(アルバイト)」以外（業者なしは区分 outsourced のとき）。
// 各清掃に、当日のチェックアウトの有無と、次のチェックイン（日付・泊数・人数・🚗）を付ける。清掃と同じ日のチェックインは備考（メモの本文）も。ゲスト名は出さない。
export async function todayCleanings(sql, date) {
  const cls = await sql`select c.property_name, c.kind, c.memo as clean_memo, v.name as vendor_name
      from cleanings c left join vendors v on v.id = c.vendor_id
      where c.date = ${date}::date order by c.property_name`;
  const list = cls.map((c) => {
    const vendor = c.vendor_name || "";
    const outsourced = vendor ? !vendor.startsWith("自社") : c.kind === "outsourced";
    return { property_name: c.property_name, vendor: vendor || (c.kind === "outsourced" ? "外注" : "自社"), outsourced, clean_memo: c.clean_memo || "" };
  }).filter((c) => c.outsourced);
  if (!list.length) return [];
  const names = list.map((c) => c.property_name);
  const resv = await sql`select property_name, type, res_code, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co
      from reservations where property_name in ${sql(names)} and check_out >= ${date}::date and check_in <= ${date}::date + 60`;
  const ov = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, type from overrides where property_name in ${sql(names)}`;
  const mm = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, memo from memo_status where property_name in ${sql(names)}`;
  const gm = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, adults, children from guest_manual where property_name in ${sql(names)}`;
  const pk = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, parking from parking_status where property_name in ${sql(names)}`.catch(() => []);
  const codes = resv.map((r) => r.res_code).filter(Boolean);
  const gc = codes.length ? await sql`select res_code, adults, children from guest_counts where res_code in ${sql(codes)}` : [];
  const K = (n, ci, co) => `${n}|${ci}|${co}`;
  const M = (rows, f) => new Map(rows.map((x) => [K(x.property_name, x.ci, x.co), f(x)]));
  const ovM = M(ov, (x) => x.type), mmM = M(mm, (x) => x.memo), gmM = M(gm, (x) => x), pkM = M(pk, (x) => x.parking);
  const gcM = new Map(gc.map((x) => [x.res_code, x]));
  const bookings = resv.filter((r) => (ovM.get(K(r.property_name, r.ci, r.co)) ?? r.type) === "booking");
  // 並び：業者ごと、その中は統合ボードの並び順（設定の order。田村さんの指定 2026-12-15）
  const [st] = await sql`select data from board_settings where id = 1`.catch(() => []);
  const order = st?.data?.order || [];
  const pos = (n) => { const i = order.indexOf(n); return i === -1 ? 1e9 : i; };
  return list.map((c) => {
    const mine = bookings.filter((r) => r.property_name === c.property_name);
    const outToday = mine.some((r) => r.co === date);
    const next = mine.filter((r) => r.ci >= date).sort((a, b) => a.ci.localeCompare(b.ci))[0] || null;
    let nextIn = null;
    if (next) {
      const k = K(next.property_name, next.ci, next.co);
      const man = gmM.get(k), g = next.res_code ? gcM.get(next.res_code) : null;
      nextIn = { check_in: next.ci, check_out: next.co, nights: nightsOf(next.ci, next.co),
        adults: man ? man.adults : g ? g.adults : null, children: man ? man.children : g ? g.children : null,
        parking: !!pkM.get(k), memo: mmM.get(k) || "" };
    }
    return { ...c, out_today: outToday, next_in: nextIn };
  }).sort((a, b) => a.vendor.localeCompare(b.vendor, "ja") || pos(a.property_name) - pos(b.property_name) || a.property_name.localeCompare(b.property_name));
}

// 清掃のLINEグループ向けの文面（当日の外注清掃）。
export function lineText(date, rows) {
  const w = "日月火水木金土"[new Date(date + "T00:00:00Z").getUTCDay()];
  const lines = [`【本日の清掃】${md(date)}(${w}) ${rows.length}件`];
  let vendor = null;
  for (const r of rows) {
    if (r.vendor !== vendor) {
      vendor = r.vendor;
      lines.push("", `━━ ${vendor}（${rows.filter((x) => x.vendor === vendor).length}件）━━`);
    }
    lines.push("", `■ ${r.property_name}`);
    lines.push(r.out_today ? "本日チェックアウトあり" : "本日チェックアウトなし");
    const n = r.next_in;
    if (!n) { lines.push("次のチェックイン：未定"); continue; }
    const detail = `${n.nights}泊・${people(n)}${n.parking ? "・🚗駐車場あり" : ""}`;
    if (n.check_in === date) {
      // 清掃と同じ日にチェックインがあるときだけ備考（予約メモの本文）を付ける（田村さんの指定 2026-12-15）
      lines.push(`★本日チェックインあり（${detail}）`);
      lines.push(`備考：${n.memo || "なし"}`);
    } else {
      lines.push(`次のチェックイン：${md(n.check_in)}（${detail}）`);
    }
  }
  lines.push("", "※予約統合ボードからの自動送信です");
  return { count: rows.length, text: lines.join("\n") };
}
