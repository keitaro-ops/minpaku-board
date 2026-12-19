// 当日チェックインの一覧（朝の連絡用）。メール（minpaku@fly-arts.com）と、後で作る清掃LINEの両方の元データ。
// ゲスト名は返さない（メール・LINEに出さないため）。人数・泊数・メモ本文・🚗・清掃の依頼状況を返す。
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const key = (n, ci, co) => `${n}|${ci}|${co}`;
const nightsOf = (a, b) => Math.max(1, Math.round((new Date(b) - new Date(a)) / 86400000));
export const jstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

// 追記メモ（reservation_notes）を予約ごとにまとめる。消したもの・「準備済み」にしたものは載せない。
// 種類に関係なくそのまま載せる（田村さん 2026-12-20）。種類が「メモ」以外は頭に［アーリーIN］などを付ける。
const NOTE_LABEL = { early_checkin: "アーリーIN", late_checkout: "レイトOUT", amenity: "備品", other: "その他" };
async function loadOpenNotes(sql, names) {
  const rows = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co,
      res_code, kind, body, task_status from reservation_notes
    where deleted_at is null and task_status <> 'done' ${names ? sql`and property_name in ${sql(names)}` : sql``}
    order by created_at, id`.catch(() => []);
  return (r) => rows.filter((n) => (n.property_name === r.property_name && n.ci === r.ci && n.co === r.co)
    || (r.res_code && n.res_code === r.res_code)).map((n) => (NOTE_LABEL[n.kind] ? `［${NOTE_LABEL[n.kind]}］` : "") + n.body);
}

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
  const rk = await sql`select res_code, changed, prev_adults, prev_children,
      to_char(checked_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as at from guest_rechecks`.catch(() => []);
  const pk = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, parking from parking_status`.catch(() => []);
  const [st] = await sql`select data from board_settings where id = 1`.catch(() => []);
  // 清掃：その予約の前の清掃（前のチェックアウト〜当日の間で一番新しいもの）と業者。外注かどうかは業者名で決める
  //（「自社」「自社(アルバイト)」以外の業者＝外注。業者なしは区分 kind=outsourced のときだけ外注）。
  const cls = await sql`select c.property_name, to_char(c.date,'YYYY-MM-DD') as date, c.kind, v.name as vendor_name
      from cleanings c left join vendors v on v.id = c.vendor_id
      where c.date between ${date}::date - 60 and ${date}::date order by c.date`.catch(() => []);
  const prevCo = await sql`select property_name, to_char(max(check_out),'YYYY-MM-DD') as co from reservations
      where type = 'booking' and check_out <= ${date}::date group by property_name`.catch(() => []);
  // 清掃チェック（カレンダーで日付ごとに付ける ✓。check_log）。付けた時刻は updated_at（JST で表示）
  const chk = await sql`select property_name, to_char(date,'YYYY-MM-DD') as date,
      to_char(updated_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as at
      from check_log where date between ${date}::date - 60 and ${date}::date order by date, updated_at`.catch(() => []);

  const M = (rows, f) => new Map(rows.map((x) => [key(x.property_name, x.ci, x.co), f(x)]));
  const ovM = M(ov, (x) => x.type), spM = M(sp, (x) => x.boundaries), mmM = M(mm, (x) => x.memo),
        clM = M(cl, (x) => x.status), gmM = M(gm, (x) => x), pkM = M(pk, (x) => x.parking);
  const gcM = new Map(gc.map((x) => [x.res_code, x]));
  const rkM = new Map(rk.map((x) => [x.res_code, x]));
  const prevM = new Map(prevCo.map((x) => [x.property_name, x.co]));
  // 前のチェックアウト〜当日に付いた清掃チェックのうち一番新しいもの（無ければ未完了）
  const checkFor = (name, ci) => {
    const from = prevM.get(name) || "0000-00-00";
    const hit = chk.filter((c) => c.property_name === name && c.date <= ci && c.date >= from).pop();
    return hit ? { date: hit.date, at: hit.at } : null;
  };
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
        cleaning_check: checkFor(r.property_name, ci),
        recheck: !isSeg && r.res_code && r.platform === "airbnb" ? (rkM.get(r.res_code) || null) : null,
        _code: !isSeg ? r.res_code : null,
      });
    }
  }
  const notesOf = await loadOpenNotes(sql, out.length ? out.map((r) => r.property_name) : null);
  for (const r of out) r.notes = out.length ? notesOf({ property_name: r.property_name, ci: r.check_in, co: r.check_out, res_code: r._code }) : [];
  for (const r of out) delete r._code;
  out.sort((a, b) => pos(a.property_name) - pos(b.property_name) || a.property_name.localeCompare(b.property_name));
  return out;
}

const PLAT = { airbnb: "Airbnb", booking: "Booking" };
const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const people = (r) => r.adults == null ? "人数未取得" : `${r.adults + (r.children || 0)}名` + (r.children ? `（子${r.children}）` : "");

// メール本文（minpaku@fly-arts.com）。①本日のチェックイン（清掃不要タグの物件は外す・メモと清掃チェックの状況つき）
// ②本日の清掃予定（自社も含む全件・業者ごと）。田村さんの指定 2026-12-15。
const hm = (at) => at ? `${md(at.slice(0, 10))} ${at.slice(11, 16)}` : "";
const STALE_DAYS = 14; // これより前の清掃チェックは「古いチェック」と目立たせる（田村さんの了承 2026-12-15）
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
export function mailText(date, rows, cleanings = []) {
  const list = rows.filter((r) => !r.no_clean);
  const w = "日月火水木金土"[new Date(date + "T00:00:00Z").getUTCDay()];
  const memoN = list.filter((r) => r.memo || r.notes?.length).length;
  const undone = list.filter((r) => !r.cleaning_check).length;
  const oldN = list.filter((r) => r.cleaning_check && daysBetween(r.cleaning_check.date, r.check_in) >= STALE_DAYS).length;
  const changedN = list.filter((r) => r.recheck?.changed).length;
  const subject = `【本日のチェックイン・清掃】${md(date)}(${w}) チェックイン${list.length}件／清掃${cleanings.length}件`
    + (memoN ? `／メモあり${memoN}件` : "") + (undone ? `／清掃チェック未完了${undone}件` : "")
    + (oldN ? `／古い清掃チェック${oldN}件` : "") + (changedN ? `／人数変更${changedN}件` : "");
  const L = [];
  L.push(`■■ 本日のチェックイン ${list.length}件（清掃不要の物件は除く）`);
  if (!list.length) L.push("", "本日のチェックインはありません。");
  for (const r of list) {
    L.push("", `■ ${r.property_name}（${PLAT[r.platform] || r.platform}）${r.nights}泊・〜${md(r.check_out)} ${people(r)}${r.parking ? " 🚗駐車場あり" : ""}`);
    if (r.platform === "airbnb") {
      const k = r.recheck;
      L.push(!k ? "　人数：前日の確認なし"
        : k.changed ? `　人数：⚠変更あり ${people({ adults: k.prev_adults, children: k.prev_children })}→${people(r)}（前日確認 ${hm(k.at)}）`
        : `　人数：前日確認済み・変更なし（${hm(k.at)}）`);
    }
    const c = r.cleaning_check;
    const old = c && daysBetween(c.date, r.check_in) >= STALE_DAYS;
    L.push(c ? `　清掃チェック：✓ 完了（${hm(c.at)}${c.date !== c.at.slice(0, 10) ? `・チェック日 ${md(c.date)}` : ""}）${old ? `⚠${STALE_DAYS}日以上前のチェック` : ""}`
      : "　清掃チェック：✕ 未完了（送信時点）");
    L.push(`　メモ：${r.memo || (r.notes?.length ? "（1行メモなし）" : "なし")}`);
    for (const n of r.notes || []) L.push(`　追記：${n}`);
  }
  L.push("", "", `■■ 本日の清掃予定 ${cleanings.length}件`);
  if (!cleanings.length) L.push("", "本日の清掃予定はありません。");
  let vendor = null;
  for (const c of cleanings) {
    if (c.vendor !== vendor) { vendor = c.vendor; L.push("", `━━ ${vendor}（${cleanings.filter((x) => x.vendor === vendor).length}件）━━`); }
    const n = c.next_in;
    const next = !n ? "次のチェックイン：未定"
      : n.check_in === date ? `★本日チェックインあり（${n.nights}泊・${people(n)}）`
      : `次のチェックイン：${md(n.check_in)}（${n.nights}泊・${people(n)}）`;
    L.push(`・${c.property_name}${c.approved ? "" : "（未承認）"}　${c.out_today ? "本日OUTあり" : "本日OUTなし"}${c.late_checkout ? `（⏰レイトOUT${c.late_checkout.time ? " " + c.late_checkout.time : ""}：${c.late_checkout.text}）` : ""}／${next}`);
  }
  L.push("", "※ 予約統合ボードの内容（自動送信）。清掃チェックの時刻は、ボードでチェックを付けた（最後に保存した）時刻です。", "https://minpaku-board.vercel.app/");
  return { subject, body: L.join("\n") };
}

// 当日の外注清掃（清掃のLINEグループ向け。田村さんの基準 2026-12-15「今日清掃に入る分を送ってほしい」）。
// 外注＝業者名が「自社」「自社(アルバイト)」以外（業者なしは区分 outsourced のとき）。
// 各清掃に、当日のチェックアウトの有無と、次のチェックイン（日付・泊数・人数・🚗）を付ける。清掃と同じ日のチェックインは備考（メモの本文）も。ゲスト名は出さない。
// レイトチェックアウト（10時より後）の検出（田村さんの指定 2026-12-20）。清掃の日にチェックアウトする予約の
// 1行メモと追記メモ（種類 late_checkout は時刻が無くても対象）から拾う。返り値 { time: "12:00"|null, text } か null。
export function detectLateCheckout(memo, notes = []) {
  const timeOf = (t) => {
    const m = String(t).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/：/g, ":")
      .match(/(\d{1,2})\s*(?::\s*(\d{2})|時半|時\s*(\d{1,2})?\s*分?)?/);
    if (!m) return null;
    const h = Number(m[1]); const mi = /時半/.test(m[0]) ? 30 : Number(m[2] || m[3] || 0);
    if (h > 23 || mi > 59) return null;
    return { h, mi, s: `${h}:${String(mi).padStart(2, "0")}` };
  };
  const after10 = (x) => x && (x.h > 10 || (x.h === 10 && x.mi > 0));
  const segs = [];
  for (const n of notes) segs.push({ text: n.body, kind: n.kind });
  for (const t of String(memo || "").split(/[\n／/、。;；]+/)) if (t.trim()) segs.push({ text: t.trim(), kind: "" });
  for (const sg of segs) {
    const t = sg.text;
    const late = sg.kind === "late_checkout" || /レイト|ﾚｲﾄ|late\s*check|LCO|チェックアウト延長|OUT延長|アウト延長/i.test(t);
    const outM = t.match(/(?:OUT|ＯＵＴ|out|アウト|チェックアウト|C\/O|CO)\s*[:：]?\s*([0-9０-９]{1,2}\s*(?:[:：]\s*[0-9０-９]{2}|時(?:半|\s*[0-9０-９]{1,2}\s*分?)?)?)/i);
    const tm = outM ? timeOf(outM[1]) : late ? timeOf(t) : null;
    if (late && (!tm || after10(tm))) return { time: tm ? tm.s : null, text: t.slice(0, 60) };
    if (!late && outM && after10(tm)) return { time: tm.s, text: t.slice(0, 60) };
  }
  return null;
}

export async function todayCleanings(sql, date, { includeInhouse = false } = {}) {
  const cls = await sql`select c.property_name, c.kind, c.status, c.memo as clean_memo, v.name as vendor_name
      from cleanings c left join vendors v on v.id = c.vendor_id
      where c.date = ${date}::date order by c.property_name`;
  const list = cls.map((c) => {
    const vendor = c.vendor_name || "";
    const outsourced = vendor ? !vendor.startsWith("自社") : c.kind === "outsourced";
    return { property_name: c.property_name, vendor: vendor || (c.kind === "outsourced" ? "外注" : "業者未選択"), outsourced,
      approved: c.status === "approved", clean_memo: c.clean_memo || "" };
  }).filter((c) => includeInhouse || c.outsourced);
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
  const nts = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, res_code, kind, body
      from reservation_notes where deleted_at is null and property_name in ${sql(names)} and check_out = ${date}::date`.catch(() => []);
  const bookings = resv.filter((r) => (ovM.get(K(r.property_name, r.ci, r.co)) ?? r.type) === "booking");
  const notesOf = await loadOpenNotes(sql, names);
  // 並び：業者ごと、その中は統合ボードの並び順（設定の order。田村さんの指定 2026-12-15）
  const [st] = await sql`select data from board_settings where id = 1`.catch(() => []);
  const order = st?.data?.order || [];
  const pos = (n) => { const i = order.indexOf(n); return i === -1 ? 1e9 : i; };
  return list.map((c) => {
    const mine = bookings.filter((r) => r.property_name === c.property_name);
    const outToday = mine.some((r) => r.co === date);
    const outRes = mine.find((r) => r.co === date) || null;
    const late = outRes ? detectLateCheckout(mmM.get(K(outRes.property_name, outRes.ci, outRes.co)) || "",
      nts.filter((n) => n.property_name === outRes.property_name && n.ci === outRes.ci && n.co === outRes.co)) : null;
    const next = mine.filter((r) => r.ci >= date).sort((a, b) => a.ci.localeCompare(b.ci))[0] || null;
    let nextIn = null;
    if (next) {
      const k = K(next.property_name, next.ci, next.co);
      const man = gmM.get(k), g = next.res_code ? gcM.get(next.res_code) : null;
      nextIn = { check_in: next.ci, check_out: next.co, nights: nightsOf(next.ci, next.co),
        adults: man ? man.adults : g ? g.adults : null, children: man ? man.children : g ? g.children : null,
        parking: !!pkM.get(k), memo: mmM.get(k) || "", notes: notesOf(next) };
    }
    return { ...c, out_today: outToday, late_checkout: late, next_in: nextIn };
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
    if (r.late_checkout) lines.push(`⏰レイトチェックアウト${r.late_checkout.time ? " " + r.late_checkout.time : "（時刻はメモを確認）"}：${r.late_checkout.text}`);
    const n = r.next_in;
    if (!n) { lines.push("次のチェックイン：未定"); continue; }
    const detail = `${n.nights}泊・${people(n)}${n.parking ? "・🚗駐車場あり" : ""}`;
    if (n.check_in === date) {
      // 清掃と同じ日にチェックインがあるときだけ備考（予約メモの本文）を付ける（田村さんの指定 2026-12-15）
      lines.push(`★本日チェックインあり（${detail}）`);
      lines.push(`備考：${n.memo || (n.notes?.length ? "" : "なし")}`);
      for (const x of n.notes || []) lines.push(`・${x}`);
    } else {
      lines.push(`次のチェックイン：${md(n.check_in)}（${detail}）`);
    }
  }
  lines.push("", "※予約統合ボードからの自動送信です");
  return { count: rows.length, text: lines.join("\n") };
}
