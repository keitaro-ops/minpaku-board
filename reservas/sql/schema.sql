-- 物件×サイトの iCal フィード
create table if not exists feeds (
  id            bigserial primary key,
  property_name text not null,
  area          text default '',
  platform      text not null check (platform in ('airbnb','booking')),
  ical_url      text not null,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- 同期で毎回入れ替える予約/ブロック
create table if not exists reservations (
  id            bigserial primary key,
  property_name text not null,
  area          text default '',
  platform      text not null,
  type          text not null,           -- 'booking' | 'block'（自動判定）
  check_in      date not null,
  check_out     date not null,
  nights        int not null,
  res_code      text,
  res_url       text,
  summary       text,
  synced_at     timestamptz not null default now()
);
create index if not exists idx_res_range on reservations (property_name, check_in, check_out);

-- 手動の訂正（例: Booking の手動ブロックを block に直す）。同期で消えない。
create table if not exists overrides (
  property_name text not null,
  check_in      date not null,
  check_out     date not null,
  type          text not null check (type in ('booking','block')),
  primary key (property_name, check_in, check_out)
);

-- 事前チェックイン情報の提出フラグ（未設定=未提出）。同期で消えない。
create table if not exists checkin_status (
  property_name text not null,
  check_in      date not null,
  check_out     date not null,
  submitted     boolean not null default true,
  primary key (property_name, check_in, check_out)
);

-- 清掃ステータス＋メモ（依頼先）。未設定=未依頼。同期で消えない。
create table if not exists cleaning_status (
  property_name text not null,
  check_in      date not null,
  check_out     date not null,
  status        text not null default 'unrequested', -- unrequested|requested|inhouse
  memo          text default '',
  primary key (property_name, check_in, check_out)
);

-- Bookingが連結した予約を手動で分割する境界日（YYYY-MM-DD, カンマ区切り）。同期で消えない。
create table if not exists splits (
  property_name text not null,
  check_in      date not null,
  check_out     date not null,
  boundaries    text not null default '',
  primary key (property_name, check_in, check_out)
);

-- 単独清掃（予約と独立した清掃予定・単一日付）
create table if not exists cleanings (
  id            bigserial primary key,
  property_name text not null,
  date          date not null,
  kind          text not null default 'inhouse',  -- inhouse(自社) | outsourced(外注)
  memo          text default '',
  created_at    timestamptz not null default now()
);
create index if not exists idx_cleanings on cleanings (property_name, date);
-- 清掃は1日1回。(物件名, 日付) を一意にして重複登録を防ぐ。POSTは既存があれば更新。
create unique index if not exists uq_cleanings_prop_date on cleanings (property_name, date);

-- 全員共通の表示設定（タグ・割当・並び順）。1行だけ使う（id=1）。
create table if not exists board_settings (
  id    int primary key default 1,
  data  jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into board_settings (id, data) values (1, '{}'::jsonb) on conflict (id) do nothing;

-- 清掃後の最終チェック（社内確認済み）。予約単位のオン/オフ。
create table if not exists ready_status (
  property_name text not null,
  check_in  date not null,
  check_out date not null,
  ready     boolean not null default false,
  primary key (property_name, check_in, check_out)
);

-- ダブルブッキング検知の記録（同期で検出。新規のみGoogle Chat通知・再発時は再通知）。sync.mjsが自動作成。
create table if not exists booking_conflicts (
  conflict_key text primary key,
  property_name text not null,
  detail text not null default '',
  detected_at timestamptz not null default now(),
  notified_chat boolean not null default false,
  resolved boolean not null default false,
  resolved_at timestamptz
);

-- Bookingの予約メールで確定した「本物の予約」の記録（ダブルブッキングの完全同一日程検知に使用）。
-- inbound(booking_new)が自動作成。check_outは同期時にiCalの該当予約から特定する。
create table if not exists email_bookings (
  res_id text primary key,
  hotel_id text default '',
  property_name text default '',
  listing text default '',
  check_in date not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 日付ベースの清掃チェック（予約に紐づかない。長期空室でも点検/清掃を記録。カレンダーに✓表示）
create table if not exists check_log (
  property_name text not null,
  date date not null,
  memo text default '',
  updated_at timestamptz not null default now(),
  primary key (property_name, date)
);

-- 駐車場マーク（同一建物で駐車場が限られる時、どの予約が使うか印をつける）。予約単位のオン/オフ。同期で消えない。
create table if not exists parking_status (
  property_name text not null,
  check_in  date not null,
  check_out date not null,
  parking   boolean not null default false,
  primary key (property_name, check_in, check_out)
);

-- 予約バーのメモ（アーリーチェックイン等）。予約単位。
create table if not exists memo_status (
  property_name text not null,
  check_in  date not null,
  check_out date not null,
  memo      text not null default '',
  primary key (property_name, check_in, check_out)
);

-- 物件ごとの Google Chat Webhook URL（清掃後チェック通知用）
create table if not exists chat_webhooks (
  property_name text primary key,
  webhook_url   text not null default ''
);

-- 物件ごとの建物メモ（駐車場・鍵の場所など固定情報）
create table if not exists property_notes (
  property_name text primary key,
  note          text not null default ''
);

-- 清掃業者マスタ
create table if not exists vendors (
  id         bigserial primary key,
  name       text not null,
  archived   boolean not null default false,
  created_at timestamptz not null default now()
);

-- 物件×業者の清掃単価（使う組み合わせだけ登録）
create table if not exists vendor_rates (
  property_name text not null,
  vendor_id     bigint not null,
  price         integer not null default 0,
  primary key (property_name, vendor_id)
);

-- 清掃に「業者(vendor_id)」と「承認ステータス」を追加（既存互換のため後付け）
alter table cleanings add column if not exists vendor_id bigint;
alter table cleanings add column if not exists status text not null default 'approved';

-- 清掃業者の並び順
alter table vendors add column if not exists sort_order integer not null default 0;

-- 物件の住所（建物メモとは別欄）
alter table property_notes add column if not exists address text not null default '';

-- 同期ログ（削除/追加件数を記録。異常検知用）
create table if not exists sync_log (
  id          bigserial primary key,
  ran_at      timestamptz not null default now(),
  deleted     integer not null default 0,
  inserted    integer not null default 0,
  feeds_ok    integer not null default 0,
  feeds_error integer not null default 0
);

-- Airbnb予約の人数（メール解析。確認コード HMxxxx で予約と紐付け）
create table if not exists guest_counts (
  res_code   text primary key,          -- Airbnb確認コード（HMxxxx）
  adults     integer not null default 0,
  children   integer not null default 0,
  guest_name text default '',
  updated_at timestamptz not null default now()
);

-- メール処理の重複防止（処理済みメールIDを記録）
create table if not exists inbound_log (
  message_id text primary key,
  kind       text default '',           -- airbnb_booking / booking_new / booking_cancel
  info       text default '',
  created_at timestamptz not null default now()
);

-- Airbnb予約の「変更あり・要確認」フラグ（確認コードで紐付け）
create table if not exists change_flags (
  res_code    text primary key,
  guest_name  text default '',
  flagged_at  timestamptz not null default now(),
  acknowledged boolean not null default false
);

-- 予約単位の人数（手動編集用。物件名+IN+OUTで紐付け。メール由来のguest_countsとは別系統で全予約対応）
create table if not exists guest_manual (
  property_name text not null,
  check_in  date not null,
  check_out date not null,
  adults    integer not null default 0,
  children  integer not null default 0,
  primary key (property_name, check_in, check_out)
);

-- 清掃の請求先（物件ごと）
alter table property_notes add column if not exists billing_to text not null default '';

-- 請求先マスタ
create table if not exists billers (
  id bigserial primary key,
  name text not null,
  archived boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
insert into billers (name, sort_order)
  select 'タフト', 1 where not exists (select 1 from billers)
  union all
  select 'FA', 2 where not exists (select 1 from billers);

-- 物件ごとの請求先（1物件1つ）。property_notes に biller_id を追加。
alter table property_notes add column if not exists biller_id bigint;

-- ブロック使用履歴（恒久保存・追記のみ／同期で見えたブロックを記録）
-- オーナー使用ブロック等が iCal から落ちたり掃除で消えても履歴を残すため。消さない。
create table if not exists block_history (
  property_name text not null,
  platform text not null,
  check_in date not null,
  check_out date not null,
  nights int,
  summary text,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (property_name, platform, check_in, check_out)
);

-- Airbnbキャンセル記録（iCalから消えた予約を status=cancelled として残す）
-- 民泊実績表のキャンセル率算出用。res_code をキーに first_seen/last_seen と状態を保持。
create table if not exists reservation_seen (
  platform text not null,
  res_code text not null,
  property_name text not null,
  area text,
  check_in date not null,
  check_out date not null,
  nights int,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  status text not null default 'active',   -- 'active' | 'cancelled'
  cancelled_detected_at timestamptz,
  primary key (platform, res_code)
);

-- 物件ごとのAirbnbのリスティングのURL（清掃業者にスタンダードの状態を見せるため。全員が見られ、管理者・運用者が入力）2027-01-02
alter table property_notes add column if not exists listing_url text not null default '';
