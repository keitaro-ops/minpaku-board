// MCP サーバー（SDK 1.32 を直接使う。セッションなし・JSON 応答）。道具は読むだけの4つ。
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { logAccess } from "./oauth.mjs";
import { checkRange, validDate, fetchReservations, reservationsText, fetchParking, parkingText,
  fetchTurnovers, turnoversText, fetchConflicts, conflictsText } from "./tools.mjs";

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const err = (text) => ({ isError: true, content: [{ type: "text", text }] });
const ok = (text, structured) => ({ content: [{ type: "text", text }], structuredContent: structured });
// 中の失敗は理由を出さない（接続文字列などが混じらないように）。ログにも種類だけ。
const guard = (name, fn) => async (args) => {
  try { return await fn(args || {}); } catch (e) { console.error(`mcp ${name}`, e?.code || e?.name || "error"); return err("ボードのデータを読めませんでした（時間をおいて再度お試しください）"); }
};

export function buildServer(sql, who) {
  const server = new McpServer({ name: "minpaku-board", version: "1.0.0" },
    { instructions: "民泊の予約統合ボードを読むだけの道具です。日付は YYYY-MM-DD（日本時間）。期間は最大62日。ゲスト名は返しません。" });
  const range = { from: z.string().describe("開始日 YYYY-MM-DD"), to: z.string().describe("終了日 YYYY-MM-DD（含む・最大62日）") };

  server.registerTool("list_reservations", {
    title: "予約一覧", description: "期間に重なる予約とブロックの一覧（物件・サイト・IN/OUT・泊数・予約コード・人数・🚗・清掃状態・確認済み・変更あり・メモと追記メモ）。キャンセルは含まない。ゲスト名は返さない。",
    inputSchema: { ...range, property: z.string().optional().describe("物件名（完全一致・任意）") }, annotations: { title: "予約一覧", ...RO },
  }, guard("list_reservations", async ({ from, to, property }) => {
    const e = checkRange(from, to); if (e) return err(e);
    await logAccess(sql, who, "list_reservations", { from, to, property });
    const list = await fetchReservations(sql, { from, to, property });
    return ok(reservationsText(list, from, to), { from, to, count: list.length, reservations: list });
  }));

  server.registerTool("get_parking", {
    title: "駐車場", description: "駐車場を共有する建物ごとの🚗の割り当て・日ごとの台数・ゲストの連絡の判定（必要/不要/質問のみ/連絡なし）。メッセージ本文は返さない。",
    inputSchema: range, annotations: { title: "駐車場", ...RO },
  }, guard("get_parking", async ({ from, to }) => {
    const e = checkRange(from, to); if (e) return err(e);
    await logAccess(sql, who, "get_parking", { from, to });
    const p = await fetchParking(sql, { from, to });
    return ok(parkingText(p), p);
  }));

  server.registerTool("list_turnovers", {
    title: "清掃・チェックインの予定", description: "日ごとの OUT→IN（当日入れ替え）・清掃予定・点検・未完了の準備（アーリーチェックイン等）。date（1日）か from/to を指定。",
    inputSchema: { date: z.string().optional().describe("1日だけ YYYY-MM-DD"), from: z.string().optional(), to: z.string().optional() },
    annotations: { title: "清掃・チェックインの予定", ...RO },
  }, guard("list_turnovers", async ({ date, from, to }) => {
    if (date !== undefined) { if (!validDate(date)) return err("date は YYYY-MM-DD で指定してください"); from = to = date; }
    const e = checkRange(from, to); if (e) return err(e);
    await logAccess(sql, who, "list_turnovers", { from, to });
    const t = await fetchTurnovers(sql, { from, to });
    return ok(turnoversText(t), t);
  }));

  server.registerTool("list_conflicts", {
    title: "ダブルブッキング", description: "未解決のダブルブッキングの疑い（物件・2つの予約のサイトと日程・検知日時）。",
    inputSchema: {}, annotations: { title: "ダブルブッキング", ...RO },
  }, guard("list_conflicts", async () => {
    await logAccess(sql, who, "list_conflicts", {});
    const list = await fetchConflicts(sql);
    return ok(conflictsText(list), { count: list.length, conflicts: list });
  }));
  return server;
}
