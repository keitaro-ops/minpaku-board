// 予約ごとの追記メモ（reservation_notes）。既存の memo_status（画面の1行メモ）とは別表。
//  - 追記のみ（本文は書き換えない）。削除は論理削除（deleted_at）。
//  - 予約との結び方：res_code があれば res_code 優先、無ければ 物件+IN+OUT。日程変更でも Airbnb は外れない。
//  - 本文にゲスト名・連絡先は書かない（呼び出し側の約束。300字まで）。
export const NOTE_KINDS = ["memo", "early_checkin", "late_checkout", "amenity", "other"];
export const NOTE_MAX = 300;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

let ensured = false;
export async function ensureNotesTable(sql) {
  if (ensured) return;
  await sql`create table if not exists reservation_notes (
    id bigserial primary key,
    property_name text not null,
    check_in date not null,
    check_out date not null,
    res_code text,
    kind text not null default 'memo',
    body text not null,
    task_status text not null default 'none',
    author text not null,
    source text not null default 'manual',
    source_ref text,
    created_at timestamptz not null default now(),
    done_at timestamptz,
    done_by text,
    deleted_at timestamptz)`;
  await sql`create index if not exists idx_rnotes_key on reservation_notes (property_name, check_in, check_out)`;
  await sql`create index if not exists idx_rnotes_code on reservation_notes (res_code) where res_code is not null`;
  await sql`create unique index if not exists uq_rnotes_src on reservation_notes (source, source_ref) where source_ref is not null`;
  ensured = true;
}

// 入力をそろえる。res_code だけ来たら reservations から物件・IN・OUT を引く。
export async function resolveTarget(sql, b) {
  let p = b.property_name, ci = b.check_in, co = b.check_out, code = b.res_code ? String(b.res_code).slice(0, 40) : null;
  if (code && (!p || !ci || !co)) {
    const rows = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co
      from reservations where res_code = ${code} and type = 'booking' order by check_in desc limit 1`;
    if (!rows.length) return { error: "予約コードが見つからない", status: 404 };
    ({ property_name: p, ci, co } = rows[0]);
  }
  if (!p || !DATE_RE.test(ci || "") || !DATE_RE.test(co || "")) return { error: "res_code か 物件・IN・OUT が必要", status: 400 };
  return { property_name: String(p).slice(0, 120), check_in: ci, check_out: co, res_code: code };
}

export async function addNote(sql, b, author, source) {
  const body = String(b.body || b.text || "").trim().replace(/\s+/g, " ");
  if (!body) return { error: "本文が空", status: 400 };
  if (body.length > NOTE_MAX) return { error: `本文が${NOTE_MAX}字を超える`, status: 400 };
  const kind = NOTE_KINDS.includes(b.kind_note || b.note_kind) ? (b.kind_note || b.note_kind) : (NOTE_KINDS.includes(b.kind) ? b.kind : "memo");
  // 準備が要る種類は、既定で「未完了の準備」にする（task:false で付けない）
  const task = b.task === false ? "none" : (b.task === true || kind !== "memo" ? "open" : "none");
  const t = await resolveTarget(sql, b);
  if (t.error) return t;
  await ensureNotesTable(sql);
  const ref = b.source_ref ? String(b.source_ref).slice(0, 200) : null;
  const rows = await sql`insert into reservation_notes
      (property_name, check_in, check_out, res_code, kind, body, task_status, author, source, source_ref)
    values (${t.property_name}, ${t.check_in}, ${t.check_out}, ${t.res_code}, ${kind}, ${body}, ${task}, ${author}, ${source}, ${ref})
    on conflict (source, source_ref) where source_ref is not null do nothing
    returning id`;
  if (!rows.length) return { ok: true, duplicate: true, ...t };
  return { ok: true, id: Number(rows[0].id), ...t, kind, task_status: task };
}

// 予約1件分のメモ（res_code で結んだ分も含む）。新しい順ではなく時系列。
export async function listNotes(sql, { property_name, check_in, check_out, res_code }) {
  await ensureNotesTable(sql);
  return sql`select id, kind, body, task_status, author, source,
      to_char(created_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as created_at,
      to_char(done_at at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI') as done_at, done_by
    from reservation_notes
    where deleted_at is null and (
      (property_name = ${property_name} and check_in = ${check_in} and check_out = ${check_out})
      or (${res_code || null}::text is not null and res_code = ${res_code || null}))
    order by created_at, id`;
}

// 一覧用の件数（物件+IN+OUT と res_code の両方のキーで引けるように返す）
export async function noteCounts(sql) {
  await ensureNotesTable(sql);
  return sql`select property_name, to_char(check_in,'YYYY-MM-DD') as check_in, to_char(check_out,'YYYY-MM-DD') as check_out, res_code,
      count(*)::int as n, count(*) filter (where task_status = 'open')::int as open
    from reservation_notes where deleted_at is null
    group by property_name, check_in, check_out, res_code`;
}
