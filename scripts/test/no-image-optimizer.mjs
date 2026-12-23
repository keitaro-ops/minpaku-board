// 画像最適化の口（/_next/image）が止まっていることを確かめる（R-20261223-1）。
// 前提：reservas で next build 済み。DB は使わない（使う画面は 401/307 で返るところまでだけ見る）。
// 終了コード：0=合格 / 1=不合格
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../reservas");
let ng = 0;
const ok = (c, m) => { console.log(`${c ? "OK" : "NG"} ${m}`); if (!c) ng++; };

// 1) 設定とコード
const req = JSON.parse(fs.readFileSync(path.join(APP, ".next/required-server-files.json"), "utf8"));
ok(req.config?.images?.unoptimized === true, "ビルドの設定で images.unoptimized が true");
const srcs = [];
const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) {
  const p = path.join(d, f.name);
  if (f.isDirectory()) { if (!["node_modules", ".next"].includes(f.name)) walk(p); }
  else if (/\.(m?jsx?|tsx?)$/.test(f.name)) srcs.push(p);
} };
walk(path.join(APP, "app")); walk(path.join(APP, "lib"));
ok(!srcs.some((p) => /from\s+["']next\/image["']|require\(["']next\/image["']\)/.test(fs.readFileSync(p, "utf8"))), "next/image を使っていない");

// 2) 実際に next start して確かめる
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const env = { ...process.env, APP_SECRET: "test-secret", PORT: String(port) };
delete env.VERCEL;
const app = spawn(path.join(APP, "node_modules/.bin/next"), ["start", "-p", String(port)], { cwd: APP, env, stdio: "ignore" });
const BASE = `http://localhost:${port}`;
try {
  for (let i = 0; i < 60; i++) { try { await fetch(`${BASE}/login`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  const hit = async (u, init = {}) => { const r = await fetch(BASE + u, { redirect: "manual", ...init }); return { s: r.status, t: await r.text() }; };
  for (const [u, init] of [
    ["/_next/image?url=%2Ficon.svg&w=64&q=75", {}],
    ["/_next/image?url=%2Flogin&w=64&q=75", {}],
    ["/_next/image?url=https%3A%2F%2Fexample.com%2Fa.png&w=64&q=75", {}],
    ["/_next/image", {}],
    ["/_next/image?url=%2Flogin&w=64&q=75", { method: "HEAD" }],
    ["/_next/image?url=%2Flogin&w=64&q=75", { method: "POST" }],
  ]) {
    const r = await hit(u, init);
    ok(r.s >= 400 && r.s < 500 && !/valid image|parameter is required|upstream/i.test(r.t), `${init.method || "GET"} ${u} は 4xx で最適化に届かない（${r.s}）`);
  }
  // 他の画面と API は変わらない
  ok((await hit("/login")).s === 200, "/login は 200");
  ok((await hit("/")).s === 307, "/ は未ログインで /login へ 307");
  const api = await hit("/api/reservations");
  ok(api.s === 401 && api.t.includes("unauthorized"), "/api/reservations は未ログインで 401");
  ok((await hit("/icon.svg")).s === 307, "/icon.svg は今までどおり（未ログインは 307）");
} finally { app.kill(); }
console.log(ng ? `不合格 ${ng}件` : "画像最適化の口 停止を確認");
process.exit(ng ? 1 : 0);
