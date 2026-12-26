import { db } from "./db.mjs";
import { parseICS, mergeFeeds } from "./ical.mjs";
import { ensureColumn, clearStuckParkingDDL } from "./parking.mjs";
import { ensureConflictTable, recordConflict, detectEmailConflicts, flushPendingAlerts } from "./conflict.mjs";

// 案A: チェックインが過ぎた予約（check_in < 今日 = 滞在開始済み）はDBに確定保存して残す。
// これから始まる予約（check_in >= 今日）だけ iCal 最新で入れ替える。
// → 滞在に入った予約は iCal から消えても実績として残る（Booking の消失対策）。
// Booking の手動分割(splits)は読み取り時に適用され、確定済みの生データは
// 二度と上書きされないため、分割済みの件数がそのまま固定される。
// 同期を同時に2本走らせない（Apps Script・GitHub・画面のボタンが重なっても予約が二重に入らないように）。
// 接続プール越しでも効くよう、advisory lock ではなく1行のテーブルで「使用中（期限つき）」を持つ。
// 期限（6分。口の上限 maxDuration 300秒より長くする）を過ぎた使用中は、落ちた実行の残りとみなして取り直せる。
const LOCK_SECONDS = 360;
async function acquireSyncLock(sql) {
  await sql`create table if not exists sync_lock (id int primary key, locked_until timestamptz not null default 'epoch', holder text)`;
  await sql`insert into sync_lock (id) values (1) on conflict (id) do nothing`;
  const holder = Math.random().toString(36).slice(2);
  const got = await sql`update sync_lock set locked_until = now() + make_interval(secs => ${LOCK_SECONDS}), holder = ${holder}
                        where id = 1 and locked_until < now() returning holder`;
  return got.length ? holder : null;
}
async function releaseSyncLock(sql, holder) {
  try { await sql`update sync_lock set locked_until = 'epoch' where id = 1 and holder = ${holder}`; } catch {}
}

export async function runSync() {
  const sql = db();
  const holder = await acquireSyncLock(sql);
  if (!holder) return { skipped: "busy", message: "別の同期が実行中のため今回は見送り（予約の二重登録を防ぐため）" };
  try { return await runSyncLocked(sql); }
  finally { await releaseSyncLock(sql, holder); }
}

// 段ごとの所要秒数を測る（ログには段の名前と秒数だけを出す。ゲストの情報や URL は出さない）。
function stageTimer() {
  const t0 = Date.now();
  let last = t0;
  const seconds = {};
  return {
    seconds,
    mark(name) { const now = Date.now(); seconds[name] = Math.round((now - last) / 100) / 10; last = now; },
    total() { return Math.round((Date.now() - t0) / 100) / 10; },
  };
}

async function runSyncLocked(sql) {
  const T = stageTimer();
  const feedRows = await sql`select * from feeds where active = true`;

  const feeds = [];
  const errors = [];
  await Promise.all(
    feedRows.map(async (f) => {
      try {
        const res = await fetch(f.ical_url, { cache: "no-store", headers: { "User-Agent": "minpaku-board/1.0" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        feeds.push({
          propertyName: f.property_name,
          area: f.area || "",
          platform: f.platform,
          events: parseICS(text),
        });
      } catch (e) {
        errors.push({ feed: f.property_name + "/" + f.platform, error: String(e.message || e) });
      }
    })
  );

  T.mark("iCalの取得");
  const merged = mergeFeeds(feeds);
  // 「今日」は日本時間(JST)で判定（UTCだと日本の未明に前日扱いになりズレる）
  const jstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const today = jstNow.toISOString().slice(0, 10);

  // 今回“取得に成功した”物件だけを入れ替え対象にする。
  // （iCal取得が失敗した物件は触らない＝一時的な取得失敗で予約が消えるのを防ぐ）
  const okProps = [...new Set(feeds.map((f) => f.propertyName))];

  // チェックインが明日以降（> 今日）の分だけ iCal で入れ替える。
  // チェックイン <= 今日（当日イン含む＝滞在開始済み/当日）は確定保持し、上書きしない。
  const upToStr = (r) => r.checkIn.toISOString().slice(0, 10);
  const upcoming = merged.filter((r) => upToStr(r) > today);

  // 直前予約対策：チェックインが「今日以前」でも、DBにまだ無い予約は追加する。
  // （当日・前日に確定してiCalに出た予約は、保持側に回って挿入されず取りこぼしていた）
  // 直近31日分を対象に、既存(物件+IN+OUT)に無いものだけINSERT（既存は消さない＝分割等を保持）。
  const floor = new Date(jstNow.getTime() - 31 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const recentCurrent = merged.filter((r) => { const d = upToStr(r); return d <= today && d >= floor; });

  let deleted = 0, addedLate = 0;
  await sql.begin(async (tx) => {
    if (okProps.length) {
      // 取得成功した物件の「明日以降」分だけ削除 → 入れ替え。
      const res = await tx`delete from reservations where check_in > ${today}::date and property_name in ${tx(okProps)}`;
      deleted = res.count || 0;
    }
    if (upcoming.length) {
      const payload = upcoming.map((r) => ({
        property_name: r.propertyName,
        area: r.area || "",
        platform: r.platform,
        type: r.type,
        check_in: r.checkIn.toISOString().slice(0, 10),
        check_out: r.checkOut.toISOString().slice(0, 10),
        nights: r.nights,
        res_code: r.resCode || null,
        res_url: r.resUrl || null,
        summary: r.summary || null,
      }));
      await tx`insert into reservations ${tx(payload)}`;
    }
    T.mark("明日以降の入れ替え");
    // 直前（直近31日の過去）予約の反映（決まりは reconcileRecent の説明のとおり）。
    addedLate = await reconcileRecent(tx, { recentCurrent, okProps, today, floor });
    T.mark("直近31日の反映");
  });

  // 上のずれた版がこれまでに溜まった分の掃除：Bookingの予約で、同じ物件・同じチェックアウトの、
  // もっと前に始まった予約があるものは消す（同じ滞在の重複）。
  let shiftedRemoved = 0;
  try {
    const del = await sql`delete from reservations r where r.platform = 'booking' and r.type = 'booking'
      and exists (select 1 from reservations o where o.property_name = r.property_name and o.platform = 'booking'
        and o.type = 'booking' and o.check_out = r.check_out and o.check_in < r.check_in)`;
    shiftedRemoved = del.count || 0;
  } catch (e) { errors.push({ feed: "booking_shift_cleanup", error: String(e.message || e) }); }
  T.mark("ずれた版の掃除");

  // ブロック使用履歴の恒久保存（追記のみ・消さない）。
  // 目的: オーナー使用ブロック等は iCal から落ちたり掃除で消えると履歴が残らないため、
  //       同期で“見えた”ブロックを毎回 block_history に記録して永続化する。
  // 既存の reservations の挙動には一切影響しない純粋な追加。
  try {
    await sql`create table if not exists block_history (
      property_name text not null, platform text not null,
      check_in date not null, check_out date not null,
      nights int, summary text,
      first_seen timestamptz not null default now(),
      last_seen timestamptz not null default now(),
      primary key (property_name, platform, check_in, check_out))`;
    const blocks = merged.filter((r) => r.type === "block" && okProps.includes(r.propertyName));
    if (blocks.length) {
      const payload = blocks.map((r) => ({
        property_name: r.propertyName, platform: r.platform,
        check_in: r.checkIn.toISOString().slice(0, 10),
        check_out: r.checkOut.toISOString().slice(0, 10),
        nights: r.nights, summary: r.summary || null,
      }));
      await sql`insert into block_history ${sql(payload)}
        on conflict (property_name, platform, check_in, check_out)
        do update set last_seen = now(), nights = excluded.nights, summary = excluded.summary`;
    }
    // 取得成功した物件の現存ブロックも取りこぼさずシード（初回や、過去に取り込めていない分を補完）
    if (okProps.length) {
      await sql`insert into block_history (property_name, platform, check_in, check_out, nights, summary)
        select property_name, platform, check_in, check_out, nights, summary
        from reservations where type = 'block' and property_name in ${sql(okProps)}
        on conflict (property_name, platform, check_in, check_out) do nothing`;
    }
  } catch (e) { errors.push({ feed: "block_history", error: String(e.message || e) }); }
  T.mark("ブロックの履歴");

  // --- Airbnbキャンセル記録 ---
  // 前回まであって今回のiCalから消えたAirbnb予約（区分=予約）を、削除せず status='cancelled' として残す。
  // 民泊実績表のキャンセル率算出用。誤検知防止:
  //  - フィード取得に失敗した物件は判定しない（okAirbnb）。
  //  - res_code をキーにするので、同一予約で日程だけ変わったものは last_seen 更新＝キャンセルにしない。
  //  - チェックアウト日が過ぎて自然に消えたもの（check_out < 今日）は対象外。
  //  - 予約ごとの first_seen_at（最初に見えた日時＝リードタイム用）を保持。
  try {
    await sql`create table if not exists reservation_seen (
      platform text not null, res_code text not null,
      property_name text not null, area text,
      check_in date not null, check_out date not null, nights int,
      first_seen_at timestamptz not null default now(),
      last_seen_at timestamptz not null default now(),
      status text not null default 'active',
      cancelled_detected_at timestamptz,
      primary key (platform, res_code))`;

    const okAirbnb = [...new Set(feeds.filter((f) => f.platform === "airbnb").map((f) => f.propertyName))];
    // 今回のAirbnb予約(res_codeあり)。重複res_codeは1件に寄せる（同一文で二重更新を避ける）。
    const byCode = new Map();
    for (const r of merged) {
      if (r.platform === "airbnb" && r.type === "booking" && r.resCode) byCode.set(r.resCode, r);
    }
    const curList = [...byCode.values()];
    const curCodes = new Set(byCode.keys());

    if (curList.length) {
      const payload = curList.map((r) => ({
        platform: "airbnb", res_code: r.resCode, property_name: r.propertyName, area: r.area || "",
        check_in: r.checkIn.toISOString().slice(0, 10), check_out: r.checkOut.toISOString().slice(0, 10), nights: r.nights,
      }));
      // 既存は last_seen 更新・日程更新・復活時は active に戻す。first_seen_at は保持（更新しない）。
      await sql`insert into reservation_seen ${sql(payload)}
        on conflict (platform, res_code) do update set
          last_seen_at = now(), property_name = excluded.property_name, area = excluded.area,
          check_in = excluded.check_in, check_out = excluded.check_out, nights = excluded.nights,
          status = 'active', cancelled_detected_at = null`;
    }

    // キャンセル判定：Airbnb取得成功物件の active 行のうち、今回 res_code が見えず、check_out >= 今日のもの。
    if (okAirbnb.length) {
      const openRows = await sql`
        select res_code from reservation_seen
        where platform = 'airbnb' and status = 'active'
          and property_name in ${sql(okAirbnb)}
          and check_out >= ${today}::date`;
      const gone = openRows.map((x) => x.res_code).filter((c) => !curCodes.has(c));
      if (gone.length) {
        await sql`update reservation_seen set status = 'cancelled', cancelled_detected_at = now()
          where platform = 'airbnb' and res_code in ${sql(gone)}`;
      }
    }
  } catch (e) { errors.push({ feed: "airbnb_cancellations", error: String(e.message || e) }); }
  T.mark("Airbnbのキャンセル記録");

  // 当日・滞在中のAirbnb予約のキャンセルをボードから外す。
  // チェックイン <= 今日 の行は上の入れ替えの対象外（確定保持）なので、キャンセルされても残っていた。
  // 予約コードが iCal から1時間以上見えない（reservation_seen で cancelled）＆まだチェックアウト前のものだけ消す。
  // 一時的な iCal の欠落では消さない（1時間の猶予）。予約が戻れば次の同期で再登録される。
  let ghostRemoved = 0;
  try {
    const okAirbnb2 = [...new Set(feeds.filter((f) => f.platform === "airbnb").map((f) => f.propertyName))];
    if (okAirbnb2.length) {
      const del = await sql`
        delete from reservations r
        where r.platform = 'airbnb' and r.type = 'booking'
          and r.check_in <= ${today}::date and r.check_out > ${today}::date
          and r.property_name in ${sql(okAirbnb2)}
          and r.res_code is not null
          and exists (select 1 from reservation_seen s
                      where s.platform = 'airbnb' and s.res_code = r.res_code
                        and s.status = 'cancelled' and s.cancelled_detected_at < now() - interval '1 hour')`;
      ghostRemoved = del.count || 0;
    }
  } catch (e) { errors.push({ feed: "ghost_cleanup", error: String(e.message || e) }); }
  T.mark("滞在中のキャンセルの掃除");

  // キャンセル等で予約が消えた🚗を外す。
  // iCalの一時的な欠落で消さないよう、「予約が見えない状態が1時間以上続いた」ものだけ削除する。
  let parkingRemoved = 0;
  if (okProps.length) {
    try {
      await clearStuckParkingDDL(sql);
      await ensureColumn(sql, "parking_status", "orphan_since", "timestamptz");
      const live = () => sql`exists (select 1 from reservations r where r.property_name = p.property_name
                         and r.check_in = p.check_in and r.check_out = p.check_out and r.type = 'booking')`;
      // 予約が戻ってきたものは猶予をリセット
      await sql`update parking_status p set orphan_since = null where orphan_since is not null and ${live()}`;
      // 新たに予約が見えなくなったもの（これから始まる予約のみ）に猶予開始を記録
      await sql`update parking_status p set orphan_since = now()
                where p.parking and p.orphan_since is null and p.check_in > ${today}::date
                  and p.property_name in ${sql(okProps)} and not ${live()}`;
      const del = await sql`delete from parking_status p
                where p.orphan_since < now() - interval '1 hour'
                  and p.property_name in ${sql(okProps)} and not ${live()}`;
      parkingRemoved = del.count || 0;
    } catch (e) { errors.push({ feed: "parking_cleanup", error: String(e.message || e) }); }
  }
  T.mark("駐車場の掃除");

  // ダブルブッキングの可能性を検知し、新規のみ Google Chat へ通知
  let conflictsNew = 0;
  try {
    const fl = await runConflictDetection(sql, today);
    conflictsNew = fl.sent;
    if (fl.failed) errors.push({ feed: "conflict_notify", error: `二重予約の通知 ${fl.failed}件が送れず（次の同期で再送）: ${fl.failedProps.join(", ")}` });
  }
  catch (e) { errors.push({ feed: "conflict_detect", error: String(e.message || e) }); }
  T.mark("二重予約の検知と通知");

  // 同期ログ（異常な大量削除に後から気づけるよう記録）
  try {
    await sql`insert into sync_log (ran_at, deleted, inserted, feeds_ok, feeds_error)
              values (now(), ${deleted}, ${upcoming.length + addedLate}, ${feeds.length}, ${errors.length})`;
  } catch {}

  const [{ count }] = await sql`select count(*)::int as count from reservations`;
  T.mark("記録");
  const timings = { ...T.seconds, 合計: T.total() };
  console.log("[sync] 段ごとの秒数 " + JSON.stringify(timings));
  return { feeds: feedRows.length, reservations: count, updatedUpcoming: upcoming.length, parkingRemoved, ghostRemoved, shiftedRemoved, conflictsNew, errors, timings };
}

// 直前（直近31日の過去）予約の反映。チェックインが「今日以前」でも、iCal に出ている版を DB に入れる。
//  - 予約(booking): 同一(物件・チェックイン・サイト)の過去版を消して現版に更新
//  - Airbnbのブロック: 同一物件で重なる過去ブロックを消して現版に（シフトした予約不可枠の蓄積を防ぐ）
//  - Bookingのブロック(長期): 保守的に、未存在のときだけ追加（実予約の可能性があるため消さない）
//  - Bookingの iCal は滞在中の予約のチェックイン日を「今日」にずらして出す。同じ物件・同じチェックアウトで
//    もっと前に始まった予約が既にあれば同じ滞在なので、ずれた版は入れない（2026-12-25）。
// 以前は1件ずつ delete・select・insert していた（DBとの往復が件数×3回）。2026-12-27 から、
// 関係する行を1回で読み、上の決まりを同じ順で手元で当てはめ、消す行と入れる行をまとめて書く（往復は最大3回）。
// 結果は1件ずつの版と同じになる（scripts/test/sync-speed.mjs で突き合わせる）。戻り値は追加した件数（以前と同じ数え方）。
export async function reconcileRecent(tx, { recentCurrent, okProps, today, floor }) {
  if (!recentCurrent.length || !okProps.length) return 0;
  // 1件ずつの版が触りうる行：今日以前に始まり、直近31日にかかる行（重なり・同じチェックアウト・同じチェックイン）
  const rows = await tx`
    select id, property_name, platform, type, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co
    from reservations
    where property_name in ${tx(okProps)} and check_in <= ${today}::date
      and (check_out > ${floor}::date or check_in >= ${floor}::date)`;
  // Bookingのブロックの「既存があれば触らない」は、反映を始める前の状態で判定する（以前と同じ）
  const seen = new Set(rows.filter((x) => x.ci >= floor).map((x) => `${x.property_name}|${x.ci}|${x.co}`));
  const byProp = new Map();   // 物件 → 今ある行（既存は id あり、今回足す行は id なし）
  for (const x of rows) { if (!byProp.has(x.property_name)) byProp.set(x.property_name, []); byProp.get(x.property_name).push(x); }
  const removeIds = [];
  const drop = (list, pred) => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!pred(list[i])) continue;
      if (list[i].id != null) removeIds.push(list[i].id);
      list.splice(i, 1);
    }
  };
  let added = 0;
  for (const r of recentCurrent) {
    const ci = r.checkIn.toISOString().slice(0, 10);
    const co = r.checkOut.toISOString().slice(0, 10);
    if (!byProp.has(r.propertyName)) byProp.set(r.propertyName, []);
    const list = byProp.get(r.propertyName);
    if (r.type === "block") {
      if (r.platform === "airbnb") {
        drop(list, (x) => x.type === "block" && x.platform === "airbnb" && x.ci <= today && x.ci < co && x.co > ci);
      } else if (seen.has(`${r.propertyName}|${ci}|${co}`)) {
        continue;
      }
    } else {
      if (r.platform === "booking"
          && list.some((x) => x.platform === "booking" && x.type === "booking" && x.co === co && x.ci < ci)) continue;
      drop(list, (x) => x.platform === r.platform && x.type === "booking" && x.ci === ci && x.ci <= today);
    }
    list.push({
      id: null, seq: added, property_name: r.propertyName, platform: r.platform, type: r.type, ci, co,
      row: {
        property_name: r.propertyName, area: r.area || "", platform: r.platform, type: r.type,
        check_in: ci, check_out: co, nights: r.nights,
        res_code: r.resCode || null, res_url: r.resUrl || null, summary: r.summary || null,
      },
    });
    added++;
  }
  if (removeIds.length) await tx`delete from reservations where id in ${tx(removeIds)}`;
  // 入れる順は1件ずつの版と同じ（iCal を並べた順）
  const insert = [];
  for (const list of byProp.values()) for (const x of list) if (x.id == null) insert.push(x);
  insert.sort((a, b) => a.seq - b.seq);
  if (insert.length) await tx`insert into reservations ${tx(insert.map((x) => x.row))}`;
  return added;
}

// ── ダブルブッキング検知（iCal検知 ＋ メール照合）───────────────────────────────
// iCal: 同一物件・両方とも予約(booking)・夜が重なるペア。連動の「予約＋ブロック」や
//       完全同一日程の鏡は mergeFeeds で1件に畳まれるため、iCal単体では拾えない/誤検知しない。
// メール照合: Bookingの予約メール(email_bookings)で「本物の予約」と確定した日程を iCal の
//       該当予約から特定し、同じ物件の Airbnb 予約と重なれば衝突（完全同一日程もここで検知）。
// 新規に見つかった時だけ Chat 通知。重なりが解消したら resolved、再発で再通知。両検知は同一キーで重複排除。
async function runConflictDetection(sql, today) {
  await ensureConflictTable(sql);
  const current = new Set();

  // 1) iCal 検知（Airbnb↔Booking のクロスのみ・夜が重なる・重なりが今日以降）
  //    同一サイト同士(booking×booking 等)の重なりは、日程変更やキャンセルで残った
  //    古い行による“幽霊”がほとんど。連動対象は Airbnb↔Booking なので cross のみ検知する。
  const pairs = await sql`
    select a.property_name,
           a.platform as a_plat, to_char(a.check_in,'YYYY-MM-DD') as a_ci, to_char(a.check_out,'YYYY-MM-DD') as a_co,
           b.platform as b_plat, to_char(b.check_in,'YYYY-MM-DD') as b_ci, to_char(b.check_out,'YYYY-MM-DD') as b_co,
           to_char(greatest(a.check_in,b.check_in),'YYYY-MM-DD') as ov_ci,
           to_char(least(a.check_out,b.check_out),'YYYY-MM-DD') as ov_co
    from reservations a
    join reservations b
      on a.property_name = b.property_name and a.id < b.id
    where a.type = 'booking' and b.type = 'booking'
      and a.platform <> b.platform
      and a.check_in < b.check_out and b.check_in < a.check_out
      and least(a.check_out, b.check_out) > ${today}::date`;
  for (const p of pairs) {
    const r = await recordConflict(sql, {
      property_name: p.property_name,
      A: { platform: p.a_plat, ci: p.a_ci, co: p.a_co },
      B: { platform: p.b_plat, ci: p.b_ci, co: p.b_co },
      overlap: { ci: p.ov_ci, co: p.ov_co },
    });
    current.add(r.key);
  }

  // 2) メール照合検知（Booking予約メール × Airbnb予約）
  const emailConf = await detectEmailConflicts(sql, today);
  for (const c of emailConf) {
    const r = await recordConflict(sql, c);
    current.add(r.key);
  }

  // 3) どちらの検知にも出てこなくなったものは resolved（再発時に再通知できるように）
  //    （1件ずつ update していたのを、まとめて1回にした 2026-12-27）
  const open = await sql`select conflict_key from booking_conflicts where resolved = false`;
  const gone = open.map((o) => o.conflict_key).filter((k) => !current.has(k));
  if (gone.length)
    await sql`update booking_conflicts set resolved = true, resolved_at = now() where conflict_key in ${sql(gone)}`;

  // 4) 通知可能時間帯(JST 9:00–20:00)に、未通知の“現在も有効な”衝突だけ送信。
  //    20時以降に出たものは保留され、翌9時以降の実行で送られる（夜間に自己解決したものは送らない）。
  return await flushPendingAlerts(sql, current);
}
