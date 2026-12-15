// 前日夜の人数の読み直し（Airbnb）。田村さんの指定 2026-12-15「Airbnbは変わるケースが多いから、前日に各予約のリンクに飛んで人数が変わっていないかを確かめて」。
// 定期タスク（PCのChrome）が翌日チェックインのAirbnb予約の画面を開いて人数を読み、POST /api/guests/recheck で送る。
export async function ensureRecheckTable(sql) {
  await sql`create table if not exists guest_rechecks (
    res_code text primary key, checked_at timestamptz not null default now(),
    adults int, children int, prev_adults int, prev_children int, changed boolean not null default false, note text)`;
}
