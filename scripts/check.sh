#!/usr/bin/env bash
# scripts/check.sh — ビルドとテストをまとめて回す
#   R-20261223-1：画像最適化の口（/_next/image）が止まっていること
#   ※ PR #1（R-20261209-3）にも check.sh がある。後に入れる方で、この「画像最適化の口」の段を PR #1 の check.sh に足して1つにする。
# 終了コード：0=合格 / 2=不合格
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/reservas" || exit 2
fail() { echo "NG: $*" >&2; exit 2; }
LOG="$(mktemp -d)"

npm ci --no-audit --no-fund >"$LOG/ci.log" 2>&1 || { tail -20 "$LOG/ci.log" >&2; fail "npm ci"; }
npm run build >"$LOG/build.log" 2>&1 || { tail -40 "$LOG/build.log" >&2; fail "next build（Next 14）"; }
echo "OK: npm ci・next build"

cd "$ROOT"
node scripts/test/no-image-optimizer.mjs >"$LOG/img.log" 2>&1 || { grep -E '^NG' "$LOG/img.log" >&2; fail "画像最適化の口"; }
tail -1 "$LOG/img.log"
node scripts/test/admin-only-urls.mjs >"$LOG/adm.log" 2>&1 || { grep -E '^NG' "$LOG/adm.log" >&2; fail "管理者だけの口"; }
tail -1 "$LOG/adm.log"
node scripts/test/sync-time-limit.mjs >"$LOG/lim.log" 2>&1 || { grep -E '^NG' "$LOG/lim.log" >&2; fail "同期の時間の上限"; }
tail -1 "$LOG/lim.log"
node scripts/test/sync-speed.mjs >"$LOG/spd.log" 2>&1 || { grep -E '^NG' "$LOG/spd.log" >&2; fail "同期の速さと結果"; }
grep -E '回目|^省略' "$LOG/spd.log"; tail -1 "$LOG/spd.log"
echo "OK: check.sh 合格"
