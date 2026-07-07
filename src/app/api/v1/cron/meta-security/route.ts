import { NextResponse } from "next/server";
import { scanMetaSecurity } from "@/lib/meta/security-monitor";

// ~50+ ad accounts x a few Graph calls each (bounded concurrency) needs more
// than the default 10s budget.
export const runtime = "nodejs";
export const maxDuration = 120;

// Invoked on a schedule by Netlify (netlify/functions/meta-security-monitor.mts).
// Self-authed with CRON_SECRET (route lives under the /api/v1/cron allowlist).
// Pass ?dry=1 (still CRON_SECRET-gated) to scan without writing or alerting.
export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dryRun = new URL(req.url).searchParams.get("dry") === "1";
  const result = await scanMetaSecurity({ dryRun }).catch((err) => {
    console.error("[cron/meta-security]", err instanceof Error ? err.message : err);
    return null;
  });
  if (!result) return NextResponse.json({ error: "scan failed" }, { status: 500 });
  return NextResponse.json(result);
}
