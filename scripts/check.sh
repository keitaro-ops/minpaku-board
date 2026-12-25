#!/usr/bin/env bash
# scripts/check.sh — ビルドと受け入れテストをまとめて回す（R-20261209-3 ③）
#   bash scripts/check.sh                       … ビルド＋静的チェック＋単体テスト＋結合テスト（ローカルDB・偽Google）
#   BASE_URL=https://<preview> [TEST_TOKEN=...] bash scripts/check.sh … 上に加えて実URLの受け入れテスト
# 終了コード：0=合格 / 2=不合格（Stop hook で Claude に差し戻す）
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/reservas" || exit 2
fail() { echo "NG: $*" >&2; exit 2; }
LOG="$(mktemp -d)"

npm ci --no-audit --no-fund >"$LOG/ci.log" 2>&1 || { tail -20 "$LOG/ci.log" >&2; fail "npm ci"; }
npm run build >"$LOG/build.log" 2>&1 || { tail -40 "$LOG/build.log" >&2; fail "next build（Next 14）"; }
echo "OK: npm ci・next build"

# middleware の OPEN に足してよいのは /api/mcp・/.well-known・/api/oauth だけ（D2）
node -e '
const s=require("fs").readFileSync("middleware.js","utf8");
const m=s.match(/const OPEN = \[([^\]]*)\]/); if(!m) process.exit(1);
const open=[...m[1].matchAll(/"([^"]+)"/g)].map(x=>x[1]);
const base=["/login","/api/login","/api/cron","/api/inbound","/api/cancellations","/api/today","/api/line/webhook","/api/line/morning","/api/amounts/stage"];
const extra=open.filter(p=>!base.includes(p));
const ok=extra.every(p=>p==="/api/mcp"||p==="/.well-known"||p==="/api/oauth");
if(!ok||!base.every(p=>open.includes(p))){console.error("OPENが想定と違う:",extra);process.exit(1)}' || fail "middleware の OPEN"
echo "OK: middleware の OPEN"

# 秘密の値をコードに直書きしていない（B4）
if grep -RInE '(GOCSPX-[A-Za-z0-9_-]{10,}|postgres(ql)?://[^"$ ]+:[^"$ ]+@)' app lib middleware.js >/dev/null; then fail "秘密の直書き"; fi
echo "OK: 秘密の直書きなし"

cd "$ROOT"
node --test scripts/test/unit.test.mjs >"$LOG/unit.log" 2>&1 || { tail -40 "$LOG/unit.log" >&2; fail "単体テスト"; }
echo "OK: 単体テスト"

node scripts/test/integration.mjs >"$LOG/it.log" 2>&1; rc=$?
if [ $rc -eq 3 ] && [ -n "${CI:-}" ]; then fail "結合テストが未実行（CI では PostgreSQL が要る）"
elif [ $rc -eq 3 ]; then echo "未実行: 結合テスト（PostgreSQL のサーバーが無い）。合格ではなく『結合テスト未実行』として報告すること"
elif [ $rc -ne 0 ]; then grep -E '^NG' "$LOG/it.log" >&2; tail -3 "$LOG/it.log" >&2; fail "結合テスト"
else tail -1 "$LOG/it.log"; fi

# 画像最適化の口（/_next/image）が止まっていること（R-20261223-1）
node scripts/test/no-image-optimizer.mjs >"$LOG/img.log" 2>&1 || { grep -E '^NG' "$LOG/img.log" >&2; fail "画像最適化の口"; }
tail -1 "$LOG/img.log"

if [ -n "${BASE_URL:-}" ]; then
  node scripts/accept-mcp.mjs || fail "受け入れテスト（実URL）"
fi
echo "OK: check.sh 合格"
