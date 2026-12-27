// iCal同期（lib/sync.mjs）の速さと結果を確かめる（R-20261227-2）。
//  A. 直近31日の反映（reconcileRecent）が、以前の1件ずつの版と同じ予約の表になること（ランダムな場面で突き合わせ）。
//  B. 本番に似た量（物件・サイト約60、予約約1,200）で runSync を回し、DBとの往復の数と所要時間を出す。
//     取得に失敗した物件の予約が消えないこと、人が付けた情報（駐車場・メモ・訂正）が消えないことも見る。
// 手元の Postgres を一時的に立てて使う（本番のDBにはつながない）。Postgres が無い環境では「省略」と出して合格にする。
// 環境変数：SYNC_MODULE（別の sync.mjs を試すとき）、DUMP（B の最後の表をファイルに書き出す）、LATENCY_MS（往復の遅れの模擬、既定 5）
// 終了コード：0=合格 / 1=不合格
import { spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const APP = path.join(ROOT, "reservas");
let ng = 0;
const ok = (c, m) => { console.log(`${c ? "OK" : "NG"} ${m}`); if (!c) ng++; };

// ── 手元の Postgres ─────────────────────────────────────────
function pgBin() {
  const base = "/usr/lib/postgresql";
  if (fs.existsSync(base)) {
    for (const v of fs.readdirSync(base).sort().reverse()) {
      const b = path.join(base, v, "bin");
      if (fs.existsSync(path.join(b, "initdb"))) return b;
    }
  }
  const w = spawnSync("sh", ["-c", "command -v initdb"], { encoding: "utf8" });
  return w.status === 0 ? path.dirname(w.stdout.trim()) : null;
}
const BIN = pgBin();
if (!BIN) { console.log("省略：Postgres が無いため 同期の速さ の試験をしなかった"); process.exit(0); }

const asRoot = process.getuid && process.getuid() === 0;
const run = (cmd) => asRoot
  ? execFileSync("su", ["postgres", "-s", "/bin/sh", "-c", cmd], { stdio: "pipe" })
  : execFileSync("sh", ["-c", cmd], { stdio: "pipe" });
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "sync-speed-"));
fs.chmodSync(DIR, 0o777);
const PGPORT = await freePort();
const LOG = path.join(DIR, "pg.log");
run(`${BIN}/initdb -D ${DIR}/data -A trust -U postgres >/dev/null`);
run(`cd ${DIR}/data && openssl req -new -x509 -days 2 -nodes -subj /CN=localhost -keyout server.key -out server.crt 2>/dev/null && chmod 600 server.key`);
run(`${BIN}/pg_ctl -D ${DIR}/data -w -l ${LOG} -o "-p ${PGPORT} -k ${DIR} -c ssl=on -c listen_addresses=127.0.0.1 -c log_min_duration_statement=0 -c fsync=off -c client_min_messages=warning" start >/dev/null`);
const stopPg = () => { try { run(`${BIN}/pg_ctl -D ${DIR}/data -m immediate stop >/dev/null`); } catch {} try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {} };
process.on("exit", stopPg);

// 往復の遅れの模擬（本番は Vercel と DB が離れているため、往復ごとに時間がかかる）
const LAT = Number(process.env.LATENCY_MS ?? 5);
const PROXY = await new Promise((res) => {
  const s = net.createServer((c) => {
    const d = net.connect(PGPORT, "127.0.0.1");
    c.on("data", (b) => d.write(b));
    d.on("data", (b) => setTimeout(() => c.write(b), LAT));
    c.on("error", () => d.destroy()); d.on("error", () => c.destroy());
    c.on("close", () => d.destroy()); d.on("close", () => c.destroy());
  });
  s.listen(0, "127.0.0.1", () => res(s));
});
process.env.DATABASE_URL = `postgres://postgres@127.0.0.1:${PROXY.address().port}/postgres`;
delete process.env.OPS_CHAT_WEBHOOK;   // 本物の通知先を使わない（下で手元だけの受け口にする）

const { db } = await import(pathToFileURL(path.join(APP, "lib/db.mjs")).href);
const syncPath = process.env.SYNC_MODULE ? path.resolve(process.env.SYNC_MODULE) : path.join(APP, "lib/sync.mjs");
const sync = await import(pathToFileURL(syncPath).href);
const sql = db();
await sql.unsafe(fs.readFileSync(path.join(APP, "sql/schema.sql"), "utf8"));
const statements = () => (fs.readFileSync(LOG, "utf8").match(/duration: /g) || []).length;

// 決まった乱数（毎回同じ場面になるように）
function rng(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const jstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const asDate = (d) => new Date(d + "T12:00:00Z");
const nightsOf = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400e3);
const TODAY = jstToday();
const FLOOR = new Date(Date.now() + 9 * 3600e3 - 31 * 86400e3).toISOString().slice(0, 10);

// ── A. 直近31日の反映：以前の1件ずつの版と突き合わせ ─────────────────
// 以前（2026-12-26 まで）の lib/sync.mjs のループをそのまま写したもの。比べる基準。
async function reconcileRecentSequential(tx, { recentCurrent, okProps, today, floor }) {
  let addedLate = 0;
  if (recentCurrent.length && okProps.length) {
    const existing = await tx`
      select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co
      from reservations
      where check_in <= ${today}::date and check_in >= ${floor}::date and property_name in ${tx(okProps)}`;
    const seen = new Set(existing.map((x) => `${x.property_name}|${x.ci}|${x.co}`));
    for (const r of recentCurrent) {
      const ci = r.checkIn.toISOString().slice(0, 10);
      const co = r.checkOut.toISOString().slice(0, 10);
      if (r.type === "block") {
        if (r.platform === "airbnb") {
          await tx`delete from reservations where property_name = ${r.propertyName}
                   and type = 'block' and platform = 'airbnb'
                   and check_in <= ${today}::date and check_in < ${co}::date and check_out > ${ci}::date`;
        } else if (seen.has(`${r.propertyName}|${ci}|${co}`)) {
          continue;
        }
      } else {
        if (r.platform === "booking") {
          const same = await tx`select 1 from reservations where property_name = ${r.propertyName}
                   and platform = 'booking' and type = 'booking' and check_out = ${co}::date and check_in < ${ci}::date limit 1`;
          if (same.length) continue;
        }
        await tx`delete from reservations where property_name = ${r.propertyName}
                 and platform = ${r.platform} and type = 'booking'
                 and check_in = ${ci}::date and check_in <= ${today}::date`;
      }
      await tx`insert into reservations ${tx([{
        property_name: r.propertyName, area: r.area || "", platform: r.platform, type: r.type,
        check_in: ci, check_out: co, nights: r.nights,
        res_code: r.resCode || null, res_url: r.resUrl || null, summary: r.summary || null,
      }])}`;
      addedLate++;
    }
  }
  return addedLate;
}

const COLS = "property_name, area, platform, type, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co, nights, res_code, res_url, summary";
const tableOf = async (q) => (await q.unsafe(`select ${COLS} from reservations`)).map((r) => JSON.stringify(r)).sort();
class Rollback extends Error {}
async function inRollback(fn) {
  let out;
  try { await sql.begin(async (tx) => { out = await fn(tx); throw new Rollback(); }); }
  catch (e) { if (!(e instanceof Rollback)) throw e; }
  return out;
}

if (typeof sync.reconcileRecent !== "function") {
  ok(false, "lib/sync.mjs が reconcileRecent を出していない");
} else {
  const R = rng(20261227);
  const pick = (a) => a[Math.floor(R() * a.length)];
  const PROPS = ["試A", "試B", "試C"];
  let same = 0, scenarios = 300, firstDiff = "";
  for (let n = 0; n < scenarios; n++) {
    // 既存の行（31日より前から今日の少し先まで）と、iCal に出ている直近の行をランダムに作る。
    // 同じ日程・重なり・同じチェックアウト・ずれたチェックインが起きやすいよう、日付を狭い範囲から選ぶ。
    const day = () => addDays(TODAY, -Math.floor(R() * 38));
    const existing = [];
    for (let i = 0, k = 5 + Math.floor(R() * 20); i < k; i++) {
      const ci = R() < 0.15 ? addDays(TODAY, 1 + Math.floor(R() * 5)) : day();
      const co = addDays(ci, 1 + Math.floor(R() * (R() < 0.1 ? 70 : 6)));
      existing.push({ property_name: pick(PROPS), area: "", platform: pick(["airbnb", "booking"]), type: pick(["booking", "booking", "block"]),
        check_in: ci, check_out: co, nights: nightsOf(ci, co), res_code: R() < 0.5 ? `E${n}-${i}` : null, res_url: null, summary: "既存" });
    }
    const recent = [];
    for (let i = 0, k = Math.floor(R() * 15); i < k; i++) {
      let ci = day(), co = addDays(ci, 1 + Math.floor(R() * 6));
      if (R() < 0.3 && existing.length) { const e = pick(existing); co = e.check_out; ci = R() < 0.5 ? e.check_in : addDays(e.check_in, Math.floor(R() * 3) - 1); if (ci > TODAY) ci = TODAY; if (co <= ci) co = addDays(ci, 1); }
      if (ci < FLOOR) ci = FLOOR;
      if (co <= ci) co = addDays(ci, 1 + Math.floor(R() * 3));   // iCal の行はいつもチェックアウト > チェックイン
      recent.push({ propertyName: pick(PROPS), area: "", platform: pick(["airbnb", "booking"]), type: pick(["booking", "booking", "block"]),
        checkIn: asDate(ci), checkOut: asDate(co), nights: nightsOf(ci, co), resCode: R() < 0.5 ? `N${n}-${i}` : null, resUrl: null, summary: "今回" });
    }
    const okProps = PROPS.filter(() => R() < 0.9);
    const recentOk = recent.filter((r) => okProps.includes(r.propertyName));
    const prepare = async (tx) => { await tx`delete from reservations`; if (existing.length) await tx`insert into reservations ${tx(existing)}`; };
    const a = await inRollback(async (tx) => { await prepare(tx); const c = await reconcileRecentSequential(tx, { recentCurrent: recentOk, okProps, today: TODAY, floor: FLOOR }); return { c, t: await tableOf(tx) }; });
    const b = await inRollback(async (tx) => { await prepare(tx); const c = await sync.reconcileRecent(tx, { recentCurrent: recentOk, okProps, today: TODAY, floor: FLOOR }); return { c, t: await tableOf(tx) }; });
    if (a.c === b.c && JSON.stringify(a.t) === JSON.stringify(b.t)) same++;
    else if (!firstDiff) firstDiff = `場面${n}: 件数 ${a.c}/${b.c}`;
  }
  ok(same === scenarios, `直近31日の反映：以前の1件ずつの版と同じ表（${same}/${scenarios} 場面）${firstDiff ? " 最初の違い " + firstDiff : ""}`);
}

// ── B. 本番に似た量で runSync ────────────────────────────────
// 物件35（うち25は Airbnb と Booking の両方）＝フィード60。予約は1年先まで。名前・番号は作り物。
function buildFeeds(version) {
  const R = rng(1227);
  const feeds = [];
  for (let p = 1; p <= 35; p++) {
    const name = `試験物件${String(p).padStart(2, "0")}`;
    const air = [], bk = [];
    let d = addDays(TODAY, -45 + Math.floor(R() * 4));
    let i = 0;
    while (d < addDays(TODAY, 330)) {
      const n = 1 + Math.floor(R() * 4), co = addDays(d, n), kind = R();
      const code = `HMTEST${p}X${i++}`;
      if (kind < 0.55) air.push({ ci: d, co, summary: "Reserved", desc: `https://www.airbnb.com/hosting/reservations/details/${code}` });
      else if (kind < 0.62) air.push({ ci: d, co, summary: "Airbnb (Not available)" });
      else if (p <= 25) {
        // Booking の予約。滞在中のものは2回目にチェックイン日を今日へずらして出す（Booking の iCal の癖）。
        let ci = d;
        if (version >= 2 && d < TODAY && co > TODAY) ci = TODAY;
        bk.push({ ci, co, summary: "CLOSED - Not available" });
        air.push({ ci: d, co, summary: "Airbnb (Not available)" });    // 連動で Airbnb 側にも出る
      }
      d = addDays(co, Math.floor(R() * 15));
    }
    // 重なる手動ブロック（過去）と、Booking の長期ブロック
    air.push({ ci: addDays(TODAY, -20), co: addDays(TODAY, -17), summary: "Airbnb (Not available)" });
    if (version >= 2) air.push({ ci: addDays(TODAY, -19), co: addDays(TODAY, -16), summary: "Airbnb (Not available)" });
    // 二重予約（Airbnb と Booking が重なる）。2回目には Booking 側が消えて解消する。
    if (p === 3) { air.push({ ci: addDays(TODAY, 340), co: addDays(TODAY, 343), summary: "Reserved", desc: "https://www.airbnb.com/hosting/reservations/details/HMTESTDUP1" });
      if (version === 1) bk.push({ ci: addDays(TODAY, 341), co: addDays(TODAY, 344), summary: "CLOSED - Not available" }); }
    if (p === 4) { air.push({ ci: addDays(TODAY, 340), co: addDays(TODAY, 343), summary: "Reserved", desc: "https://www.airbnb.com/hosting/reservations/details/HMTESTDUP2" });
      bk.push({ ci: addDays(TODAY, 342), co: addDays(TODAY, 345), summary: "CLOSED - Not available" }); }
    if (p <= 25 && p % 5 === 0) bk.push({ ci: addDays(TODAY, -25), co: addDays(TODAY, 80), summary: "CLOSED - Not available" });
    // 2回目：いくつかキャンセル・日程変更
    const edit = (list) => version >= 2 ? list.filter((_, k) => k % 17 !== 3).map((e, k) => (k % 23 === 5 && e.ci > TODAY ? { ...e, co: addDays(e.co, 1) } : e)) : list;
    feeds.push({ name, platform: "airbnb", events: edit(air) });
    if (p <= 25) feeds.push({ name, platform: "booking", events: edit(bk) });
  }
  return feeds;
}
const ics = (events) => "BEGIN:VCALENDAR\r\n" + events.map((e, k) =>
  `BEGIN:VEVENT\r\nUID:${k}@test\r\nDTSTART;VALUE=DATE:${e.ci.replace(/-/g, "")}\r\nDTEND;VALUE=DATE:${e.co.replace(/-/g, "")}\r\nSUMMARY:${e.summary}\r\n` +
  (e.desc ? `DESCRIPTION:${e.desc}\r\n` : "") + "END:VEVENT\r\n").join("") + "END:VCALENDAR\r\n";
let current = [], failName = null;
const icalServer = await new Promise((res) => {
  const s = http.createServer((req, rsp) => {
    const k = Number(req.url.split("/").pop());
    const f = current[k];
    if (!f || f.name === failName) { rsp.writeHead(500); rsp.end(); return; }
    rsp.writeHead(200, { "Content-Type": "text/calendar" }); rsp.end(ics(f.events));
  });
  s.listen(0, "127.0.0.1", () => res(s));
});
const icalBase = `http://127.0.0.1:${icalServer.address().port}/feed/`;
// 二重予約の通知は 9:00〜20:00（JST）だけ送られる。昼に回しても夜に回しても結果が変わらないよう、手元だけの受け口に送らせる。
const chatServer = await new Promise((res) => {
  const s = http.createServer((req, rsp) => { req.resume(); req.on("end", () => { rsp.writeHead(200); rsp.end("ok"); }); });
  s.listen(0, "127.0.0.1", () => res(s));
});
process.env.OPS_CHAT_WEBHOOK = `http://127.0.0.1:${chatServer.address().port}/`;

await sql`delete from reservations`;
current = buildFeeds(1);
for (const [k, f] of current.entries())
  await sql`insert into feeds (property_name, area, platform, ical_url) values (${f.name}, ${"試験"}, ${f.platform}, ${icalBase + k})`;
ok(current.length === 60, `フィード ${current.length}`);
const timed = async (label) => {
  const s0 = statements(), t0 = Date.now();
  const r = await sync.runSync();
  const sec = (Date.now() - t0) / 1000, q = statements() - s0;
  console.log(`  ${label}：DBへの問い合わせ ${q}回・${sec.toFixed(1)}秒（往復の遅れ ${LAT}ms の模擬）・予約 ${r.reservations}件`);
  return { r, q, sec };
};
const r1 = await timed("1回目（空のDBへ）");
ok(!r1.r.errors?.length, `1回目にエラーなし（${JSON.stringify(r1.r.errors || [])}）`);
const total1 = r1.r.reservations;
ok(total1 >= 1000 && total1 <= 1500, `予約の件数が本番に近い（${total1}）`);

// 人が付けた情報（同期では消えないはず）
const failProp = "試験物件07";
await sql.unsafe(`insert into parking_status (property_name, check_in, check_out, parking)
  select property_name, check_in, check_out, true from reservations where type = 'booking' and check_in > '${TODAY}' order by property_name, check_in limit 30`);
await sql.unsafe(`insert into memo_status (property_name, check_in, check_out, memo)
  select property_name, check_in, check_out, 'メモ' from reservations where type = 'booking' order by property_name, check_in limit 40 on conflict do nothing`).catch(() => {});
await sql.unsafe(`insert into overrides (property_name, check_in, check_out, type)
  select property_name, check_in, check_out, 'block' from reservations where platform = 'booking' order by property_name, check_in limit 10 on conflict do nothing`);
const human = async () => JSON.stringify(await sql.unsafe(`select (select count(*) from parking_status where parking)::int p,
  (select count(*) from memo_status)::int m, (select count(*) from overrides)::int o`));
const human0 = await human();
const failRows0 = await tableOf({ unsafe: (q) => sql.unsafe(q.replace("from reservations", `from reservations where property_name = '${failProp}'`)) });

current = buildFeeds(2); failName = failProp;     // 2回目：変更あり・1物件は取得に失敗
const r2 = await timed("2回目（変更あり・1物件は取得失敗）");
ok((r2.r.errors || []).length === 2 && r2.r.errors.every((e) => e.feed.startsWith(failProp)), `取得に失敗したのは決めた物件だけ（${(r2.r.errors || []).length}件）`);
const failRows1 = await tableOf({ unsafe: (q) => sql.unsafe(q.replace("from reservations", `from reservations where property_name = '${failProp}'`)) });
ok(JSON.stringify(failRows0) === JSON.stringify(failRows1), `取得に失敗した物件の予約は触らない（${failRows1.length}件）`);
ok(await human() === human0, `人が付けた情報（駐車場・メモ・訂正）は消えない ${human0}`);
const r3 = await timed("3回目（変更なし・いつもの1時間ごとの回）");
const before3 = r2.r.reservations;
ok(r3.r.reservations === before3, `変更なしの回で件数が変わらない（${before3}→${r3.r.reservations}）`);
// 以前の版は、この量で直近31日分を1件ずつ処理して問い合わせが数百回あった。まとめた版は件数によらず少ない。
ok(r3.q <= 120, `3回目の問い合わせが120回以下（${r3.q}回）`);
ok(r3.r.timings && typeof r3.r.timings.合計 === "number", `段ごとの秒数を返す ${JSON.stringify(r3.r.timings || {})}`);

if (process.env.DUMP) {
  const dump = {
    reservations: await tableOf(sql),
    block_history: (await sql`select property_name, platform, to_char(check_in,'YYYY-MM-DD') ci, to_char(check_out,'YYYY-MM-DD') co, nights, summary from block_history`).map((x) => JSON.stringify(x)).sort(),
    reservation_seen: (await sql`select platform, res_code, property_name, to_char(check_in,'YYYY-MM-DD') ci, to_char(check_out,'YYYY-MM-DD') co, status from reservation_seen`).map((x) => JSON.stringify(x)).sort(),
    booking_conflicts: (await sql`select conflict_key, resolved, notified_chat from booking_conflicts`).map((x) => JSON.stringify(x)).sort(),
    parking_status: (await sql`select property_name, to_char(check_in,'YYYY-MM-DD') ci, parking, orphan_since is null as live from parking_status`).map((x) => JSON.stringify(x)).sort(),
    results: [r1.r, r2.r, r3.r].map(({ timings, ...x }) => x),
  };
  fs.writeFileSync(process.env.DUMP, JSON.stringify(dump, null, 1));
}

await sql.end({ timeout: 2 });
icalServer.close(); PROXY.close();
console.log(ng ? `不合格 ${ng}件` : "同期の速さ を確認");
process.exit(ng ? 1 : 0);

function freePort() { return new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }); }
