// LINE公式アカウント（FlyArts @457erela）の Messaging API。
// 秘密情報は Vercel の環境変数だけ：LINE_CHANNEL_SECRET（Webhookの署名確認）、LINE_CHANNEL_ACCESS_TOKEN（送信）。
import crypto from "node:crypto";

export async function ensureLineTables(sql) {
  await sql`create table if not exists line_groups (
    group_id text primary key, joined_at timestamptz not null default now(),
    last_event_at timestamptz not null default now(), left_at timestamptz, note text)`;
  await sql`alter table line_groups add column if not exists group_name text`;
  await sql`create table if not exists line_push_log (
    kind text not null, date date not null, group_id text not null, count int, status int, sent_at timestamptz not null default now(),
    primary key (kind, date, group_id))`;
}

export function verifySignature(rawBody, signature) {
  const secret = process.env.LINE_CHANNEL_SECRET;
  if (!secret || !signature) return false;
  const mac = crypto.createHmac("sha256", secret).update(rawBody).digest("base64");
  const a = Buffer.from(mac), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function callLine(path, body) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return { status: 0, error: "LINE_CHANNEL_ACCESS_TOKEN が未設定" };
  const base = process.env.LINE_API_BASE || "https://api.line.me"; // 試験用に差し替え可（通常は未設定）
  const res = await fetch(base + "/v2/bot/message/" + path, {
    cache: "no-store", // Next.js 14 は GET の中の fetch を既定でキャッシュするため、必ず送る
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, error: res.ok ? null : (await res.text()).slice(0, 300) };
}
export const replyText = (replyToken, text) => callLine("reply", { replyToken, messages: [{ type: "text", text }] });
export const pushText = (to, text) => callLine("push", { to, messages: [{ type: "text", text: text.slice(0, 4900) }] });

// 送り先のグループ名（この名前のグループにだけ送る。田村さんの指定「タフト 民泊清掃」2026-12-15。LINE上の実際の名前は「タフト様 民泊清掃」）。
// 変えるときは環境変数 LINE_TARGET_GROUP。
export const targetGroupName = () => process.env.LINE_TARGET_GROUP || "タフト様 民泊清掃";
const normName = (s) => String(s || "").normalize("NFKC").replace(/\s+/g, "");
export const isTargetName = (name) => !!name && normName(name) === normName(targetGroupName());

// グループ名を LINE から取る（グループの概要 API）。
export async function fetchGroupName(groupId) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return null;
  const base = process.env.LINE_API_BASE || "https://api.line.me";
  try {
    const res = await fetch(`${base}/v2/bot/group/${encodeURIComponent(groupId)}/summary`, {
      cache: "no-store", headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    return (await res.json()).groupName || null;
  } catch { return null; }
}

// 送り先：いま公式アカウントが入っているグループのうち、名前が送り先のグループ名と一致するもの（空白・全角半角の違いは無視）
export async function activeGroups(sql) {
  const rows = await sql`select group_id, group_name from line_groups where left_at is null order by joined_at`;
  for (const r of rows) {
    if (!r.group_name) {
      r.group_name = await fetchGroupName(r.group_id);
      if (r.group_name) await sql`update line_groups set group_name = ${r.group_name} where group_id = ${r.group_id}`;
    }
  }
  return rows.filter((r) => isTargetName(r.group_name)).map((r) => r.group_id);
}
