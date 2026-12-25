// 予約ごとの金額（宿泊料・清掃料・OTA手数料・税金・受取額）と、月別・区分別の宿泊料の集計。
// 金額の出どころ：Airbnb は予約詳細の「ホスティング収入」（1泊ごとの料金まで）、Booking は管理画面の予約一覧。
// 宿泊料＝1泊料金の合計＋清掃料（宿泊税は含めない）。純額＝宿泊料−OTA手数料。月またぎは1泊ごとに按分
// （1泊料金はその日の料金、清掃料・手数料は泊数で均等に割る）。民泊実績表と同じ定義（2026-12-17）。

export async function ensureAmountTables(sql) {
  await sql`create table if not exists reservation_amounts (
    amount_key text primary key,          -- Airbnb: 予約コード / Booking: BK:予約番号
    platform text not null default '',
    res_code text default '',
    property_name text default '',
    check_in date, check_out date,
    nightly jsonb not null default '[]',  -- [["YYYY-MM-DD", 料金], ...]
    accommodation integer not null default 0,
    cleaning_fee integer not null default 0,
    host_fee integer not null default 0,  -- OTA手数料（正の数）
    tax integer not null default 0,       -- 宿泊税
    payout integer,                       -- 受取額（税込）
    status text default '',
    source text default '',
    fetched_at timestamptz not null default now())`;
}

// 運営区分（田村さん 2026-12-25）：自主運営＝タフトまたはフライアーツで運営／管理1＝フライアーツのスタッフが運営・
// フライアーツ管理／管理2＝それ以外の管理。物件ごとに物件の情報の画面で登録する（設定 opGroups {物件名: 区分}）。
// 未登録の物件は、仮に名前で振り分ける（2026-12-17の決め方）。宿泊料タブに「未登録」として出す。
export const GROUPS = ["自主運営", "管理1", "管理2"];
export const GROUP_HELP = { "自主運営": "タフトまたはフライアーツで運営", "管理1": "フライアーツのスタッフが運営・フライアーツ管理", "管理2": "上記以外の管理" };
export const isAssigned = (name, overrides = {}) => GROUPS.includes(overrides[name]);
export function opGroup(name, overrides = {}) {
  if (overrides[name]) return overrides[name];
  const n = String(name || "");
  if (/^(ルーブル|AJITO|オルセー|ブランシャール)/.test(n)) return "自主運営";
  if (/^(W23|ダイナ|洞爺湖|アーキヒルズ)/.test(n)) return "管理1";
  return "管理2";
}

const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const nightsOf = (ci, co) => {
  const out = [];
  for (let t = new Date(ci + "T00:00:00Z"); t < new Date(co + "T00:00:00Z"); t = new Date(+t + DAY)) out.push(iso(t));
  return out;
};

// 1予約を1泊ごとに分ける → [{date, room, clean, fee, tax}]
export function splitNights(r, a) {
  const days = nightsOf(r.check_in, r.check_out);
  if (!days.length) return [];
  const nm = new Map((a.nightly || []).map(([d, p]) => [d, Number(p) || 0]));
  const sumN = [...nm.values()].reduce((s, x) => s + x, 0);
  // 1泊料金が日付で取れないとき（Booking など）は宿泊料を泊数で割る
  const useNightly = nm.size && days.every((d) => nm.has(d));
  const perRoom = (a.accommodation || sumN) / days.length;
  return days.map((d) => ({
    date: d,
    room: useNightly ? nm.get(d) : perRoom,
    clean: (a.cleaning_fee || 0) / days.length,
    fee: (a.host_fee || 0) / days.length,
    tax: (a.tax || 0) / days.length,
  }));
}

export async function loadAmounts(sql) {
  await ensureAmountTables(sql);
  const rows = await sql`select amount_key, platform, res_code, property_name,
    to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out,
    nightly, accommodation, cleaning_fee, host_fee, tax, payout, status, source, fetched_at from reservation_amounts`;
  const byCode = new Map(), byStay = new Map();
  for (const r of rows) {
    if (r.res_code) byCode.set(r.res_code, r);
    if (r.property_name && r.check_in) byStay.set(`${r.property_name}|${r.check_in}|${r.check_out}`, r);
  }
  return { rows, byCode, byStay };
}

export function amountFor(res, A) {
  if (res.res_code && A.byCode.has(res.res_code)) return A.byCode.get(res.res_code);
  return A.byStay.get(`${res.property_name}|${res.check_in}|${res.check_out}`) || null;
}
