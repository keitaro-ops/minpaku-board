// 通知先URL・iCal の URL を返す口（/api/webhooks・/api/feeds）と設定ページが、管理者だけに開くことを確かめる。
// 前提：reservas で next build 済み。DB にはつながない（管理者は「権限で止まらない」ことだけを見る）。
// 終了コード：0=合格 / 1=不合格
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../reservas");
let ng = 0;
const ok = (c, m) => { console.log(`${c ? "OK" : "NG"} ${m}`); if (!c) ng++; };
const SECRET = "test-secret";
const token = (r) => crypto.createHash("sha256").update(`${r}::${SECRET}`).digest("hex");
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const env = { ...process.env, APP_SECRET: SECRET, PORT: String(port), DATABASE_URL: "postgres://x:x@127.0.0.1:1/x" };
const app = spawn(path.join(APP, "node_modules/.bin/next"), ["start", "-p", String(port)], { cwd: APP, env, stdio: "ignore" });
const BASE = `http://localhost:${port}`;
const hit = async (u, role, method = "GET") => {
  try {
    const r = await fetch(BASE + u, { method, redirect: "manual", signal: AbortSignal.timeout(8000), headers: role ? { cookie: `rb_auth=${token(role)}` } : {} });
    return { s: r.status, loc: r.headers.get("location") || "" };
  } catch { return { s: 0, loc: "" }; } // 権限を通ったあと、DB待ちで返らないとき
};
try {
  for (let i = 0; i < 60; i++) { try { await fetch(`${BASE}/login`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  for (const u of ["/api/webhooks", "/api/feeds"]) {
    for (const role of ["staff", "cleanlead", "viewer"]) {
      ok((await hit(u, role)).s === 403, `${role} の GET ${u} は 403`);
      ok((await hit(u, role, "POST")).s === 403, `${role} の POST ${u} は 403`);
    }
    ok((await hit(u, null)).s === 401, `未ログインの GET ${u} は 401`);
    ok(![401, 403].includes((await hit(u, "admin")).s), `admin の GET ${u} は権限で止まらない`);
  }
  for (const role of ["staff", "cleanlead", "viewer"]) {
    const r = await hit("/settings", role);
    ok(r.s === 307 && new URL(r.loc, BASE).pathname === "/", `${role} の /settings は / へ戻す`);
    ok((await hit("/", role)).s === 200, `${role} の / は今までどおり 200`);
    ok((await hit("/api/settings", role)).s !== 403, `${role} の GET /api/settings（表示の設定）は今までどおり読める`);
  }
  ok((await hit("/settings", "admin")).s === 200, "admin の /settings は 200");
} finally { app.kill(); }
console.log(ng ? `不合格 ${ng}件` : "管理者だけの口 を確認");
process.exit(ng ? 1 : 0);
