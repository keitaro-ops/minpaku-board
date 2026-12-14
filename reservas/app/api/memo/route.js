import { NextResponse } from "next/server";
import { db } from "../../../lib/db.mjs";
export const runtime = "nodejs";

const MAX = 500;
const jstMD = () => { const d = new Date(Date.now() + 9 * 3600e3); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };

// 予約メモの保存。
//  - 通常（画面）：memo 全体を置き換える。空なら削除。
//  - 追記（append: true）：Airbnbメッセージの定期タスクなどが使う。既存のメモを消さずに末尾に
//    「[自動 12/15] 本文」を足す。予約は res_code（Airbnbの予約コード）か 物件+IN+OUT で指定。
//    source_ref（元メッセージの識別子）が同じものは二度書かない。500字を超えるときは書かずに 409 を返す。
export async function POST(req) {
  const b = await req.json().catch(() => ({}));
  const sql = db();

  if (b.append) {
    const text = String(b.text || "").trim().replace(/\s+/g, " ");
    if (!text) return NextResponse.json({ error: "text が空" }, { status: 400 });
    let p = b.property_name, ci = b.check_in, co = b.check_out;
    if (b.res_code) {
      const rows = await sql`select property_name, to_char(check_in,'YYYY-MM-DD') as ci, to_char(check_out,'YYYY-MM-DD') as co
        from reservations where res_code = ${b.res_code} and type = 'booking' order by check_in desc limit 1`;
      if (!rows.length) return NextResponse.json({ error: "予約コードが見つからない", res_code: b.res_code }, { status: 404 });
      ({ property_name: p, ci, co } = rows[0]);
    }
    if (!p || !ci || !co) return NextResponse.json({ error: "res_code か 物件・IN・OUT が必要" }, { status: 400 });

    await sql`create table if not exists memo_append_log (
      source_ref text primary key, property_name text, check_in date, check_out date, text text,
      created_at timestamptz not null default now())`;
    if (b.source_ref) {
      const [dup] = await sql`select 1 from memo_append_log where source_ref = ${b.source_ref}`;
      if (dup) return NextResponse.json({ ok: true, duplicate: true, property_name: p, check_in: ci, check_out: co });
    }
    const [cur] = await sql`select memo from memo_status where property_name=${p} and check_in=${ci} and check_out=${co}`;
    const add = `[自動 ${jstMD()}] ${text}`;
    const next = cur?.memo ? `${cur.memo} / ${add}` : add;
    if (next.length > MAX)
      return NextResponse.json({ error: `メモが${MAX}字を超えるため追記しない`, property_name: p, check_in: ci, check_out: co }, { status: 409 });
    await sql`insert into memo_status (property_name, check_in, check_out, memo) values (${p}, ${ci}, ${co}, ${next})
      on conflict (property_name, check_in, check_out) do update set memo = excluded.memo`;
    if (b.source_ref)
      await sql`insert into memo_append_log (source_ref, property_name, check_in, check_out, text)
        values (${b.source_ref}, ${p}, ${ci}, ${co}, ${text}) on conflict do nothing`;
    return NextResponse.json({ ok: true, property_name: p, check_in: ci, check_out: co, memo: next });
  }

  if (!b.property_name || !b.check_in || !b.check_out)
    return NextResponse.json({ error: "必須項目が不足" }, { status: 400 });
  const memo = (b.memo || "").slice(0, MAX);
  if (!memo) {
    await sql`delete from memo_status where property_name=${b.property_name} and check_in=${b.check_in} and check_out=${b.check_out}`;
    return NextResponse.json({ ok: true, cleared: true });
  }
  await sql`
    insert into memo_status (property_name, check_in, check_out, memo)
    values (${b.property_name}, ${b.check_in}, ${b.check_out}, ${memo})
    on conflict (property_name, check_in, check_out) do update set memo = excluded.memo`;
  return NextResponse.json({ ok: true });
}
