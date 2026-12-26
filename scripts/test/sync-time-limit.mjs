// 同期の時間の上限と、同時実行を防ぐ鍵の期限の関係を確かめる（鍵が先に切れると、同期が2本重なる）。
// 前提：reservas で next build 済み。終了コード：0=合格 / 1=不合格
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../reservas");
let ng = 0;
const ok = (c, m) => { console.log(`${c ? "OK" : "NG"} ${m}`); if (!c) ng++; };
const num = (f, re) => Number((fs.readFileSync(path.join(APP, f), "utf8").match(re) || [])[1]);
const lock = num("lib/sync.mjs", /const LOCK_SECONDS = (\d+)/);
for (const f of ["app/api/cron/route.js", "app/api/sync/route.js"]) {
  const d = num(f, /export const maxDuration = (\d+)/);
  ok(d === 300, `${f} の上限は 300秒（${d}）`);
  ok(lock > d, `鍵の期限（${lock}秒）は上限（${d}秒）より長い`);
}
console.log(ng ? `不合格 ${ng}件` : "同期の時間の上限 を確認");
process.exit(ng ? 1 : 0);
