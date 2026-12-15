// LINE公式アカウント（FlyArts @457erela）の Messaging API。
// 秘密情報は Vercel の環境変数だけ：LINE_CHANNEL_SECRET（Webhookの署名確認）、LINE_CHANNEL_ACCESS_TOKEN（送信）。
import crypto from "node:crypto";

export async function ensureLineTables(sql) {
  await sql`create table if not exists line_groups (
    group_id text primary key, joined_at timestamptz not null default now(),
    last_event_at timestamptz not null default now(), left_at timestamptz, note text)`;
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

// 送り先：いま公式アカウントが入っているグループ（退会していないもの）
export async function activeGroups(sql) {
  return (await sql`select group_id from line_groups where left_at is null order by joined_at`).map((r) => r.group_id);
}
