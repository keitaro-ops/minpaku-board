import { NextResponse } from "next/server";
import { runSync } from "../../../lib/sync.mjs";
export const runtime = "nodejs";
export const maxDuration = 300; // 60秒では後半（二重予約の検知など）が打ち切られていた（2026-12-26）。sync.mjs の LOCK_SECONDS はこれより長くする
export async function POST() {
  try { return NextResponse.json(await runSync()); }
  catch (e) { return NextResponse.json({ error: String(e.message || e) }, { status: 500 }); }
}
