import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { canSeeAllCapacity } from "@/lib/capacity-access";
import { resolveCapacityViewer } from "@/components/capacity/access";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

// Capacity sweep control surface (PLAN 8a, 8e).
//
//   GET  -> freshness of the last sweep. This is what lets the page header say
//           "as of 12 minutes ago" and, when it matters, say the picture is
//           PARTIAL. Any verified INTERNAL user may read it: an account manager
//           who only ever sees her own week still has to be told when the data
//           behind it is incomplete.
//   POST -> dispatch a sweep now. Cron (CRON_SECRET) or management only.
//
// "Internal" is resolveCapacityViewer, the same gate /capacity itself uses, and
// it is not a synonym for "signed in". This route used to admit anybody with a
// non-null verified email, and every client login is a real Supabase session
// that clears the middleware with a real verified email. The body below is the
// agency's entire internal workload - total open tasks, per-board failures, the
// raw truncation strings - so a tenant login reading it is not a smaller version
// of the same disclosure, it is the whole thing. access.ts states the rule in
// one place ("client logins are real Supabase sessions that clear the
// middleware. The domain check is what keeps a client off it"); a second,
// weaker copy of a security check here is how the two drift.
//
// This route NEVER runs the sweep in-process. A sweep measured 14.2s against
// the live workspace and the page must never wait on Asana at all, so the work
// happens in capacity-sweep-bg-background and this route only starts it. That
// is also why there is no "@/" import inside the Netlify function: this file is
// built by Next, that one is bundled by esbuild with no alias config.
//
// Per 8e the page gate is not the boundary. This route re-checks the
// middleware-verified header itself and fails CLOSED.

export const dynamic = "force-dynamic";

type SweepRow = {
  sweep_id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  truncated: boolean;
  truncation_reasons: string[] | null;
  projects_total: number | null;
  projects_swept: number | null;
  projects_failed: number | null;
  open_tasks: number | null;
  assigned_open_tasks: number | null;
  assigned_with_estimate: number | null;
  assigned_estimate_coverage: number | null;
  estimate_read_at: string | null;
};

/** A run that never reported back is a failed run, not a running one. */
const RUNNING_ROW_IS_DEAD_AFTER_MS = 15 * 60 * 1000;

function isCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  return !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET() {
  // Fails CLOSED, and returns the same 404 the page gate does rather than a 401:
  // a caller who may not read this may not learn it exists either.
  const viewer = await resolveCapacityViewer();
  if (!viewer) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // getOpsDb, not getServiceClient: capacity_* is not in the generated
  // Database type until someone re-runs `supabase gen types` after applying
  // the migration by hand. Same reason the site-command routes use it.
  const db = getOpsDb();
  const { data, error } = await db
    .from("capacity_sweeps")
    .select(
      "sweep_id, started_at, finished_at, status, truncated, truncation_reasons, projects_total, projects_swept, projects_failed, open_tasks, assigned_open_tasks, assigned_with_estimate, assigned_estimate_coverage, estimate_read_at"
    )
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle<SweepRow>();

  if (error) {
    // We could not establish freshness. Report the picture as unknown and
    // partial - never as current, which is the reading that would let a stale
    // board pass for a live one.
    //
    // The Postgres text goes to the server log, not into the response. It names
    // tables, columns and schema-cache state, and the caller here cannot act on
    // any of it; the person who can is reading the function log.
    console.error(`[capacity/sweep] ledger read failed for ${viewer.email}: ${error.code ?? "?"} ${error.message}`);
    return NextResponse.json(
      { ok: false, stale: true, truncated: true, reasons: ["the sweep ledger could not be read"] },
      { status: 503 }
    );
  }
  if (!data) {
    return NextResponse.json({ ok: true, everRun: false, stale: true, truncated: true, reasons: ["no sweep has run yet"] });
  }

  const ageMs = Date.now() - new Date(data.started_at).getTime();
  const abandoned = data.status === "running" && ageMs > RUNNING_ROW_IS_DEAD_AFTER_MS;
  const reasons = [...(data.truncation_reasons ?? [])];
  if (abandoned) reasons.push("the last sweep started but never finished");

  return NextResponse.json({
    ok: true,
    everRun: true,
    sweepId: data.sweep_id,
    startedAt: data.started_at,
    finishedAt: data.finished_at,
    ageMinutes: Math.floor(ageMs / 60000),
    status: abandoned ? "failed" : data.status,
    // Anything other than a clean, complete, recent run reads as partial. The
    // page renders this verbatim; PLAN 8a's failure case is a partial sweep
    // that looks like a healthy team, so every uncertain state resolves to true.
    truncated: data.truncated || abandoned || data.status === "failed",
    reasons,
    projectsTotal: data.projects_total,
    projectsSwept: data.projects_swept,
    projectsFailed: data.projects_failed,
    openTasks: data.open_tasks,
    assignedOpenTasks: data.assigned_open_tasks,
    assignedWithEstimate: data.assigned_with_estimate,
    assignedEstimateCoverage: data.assigned_estimate_coverage,
    estimateReadAt: data.estimate_read_at,
  });
}

export async function POST(req: NextRequest) {
  if (!isCron(req)) {
    const { email } = await getVerifiedIdentity();
    // Fails closed: no verified email, or no capacity_access row granting the
    // team view, and the sweep is not yours to trigger. Awaited - the predicate
    // reads a table now (migration 00092), and an un-awaited Promise is truthy,
    // so dropping the await would open this to every signed-in address.
    if (!(await canSeeAllCapacity(email))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const baseUrl = process.env.URL ?? process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    return NextResponse.json({ error: "URL or CRON_SECRET is not configured" }, { status: 500 });
  }

  // Fire and forget: the background function answers 202 immediately and runs
  // for up to 900s behind it, so nothing here waits on Asana.
  const res = await fetch(`${baseUrl}/.netlify/functions/capacity-sweep-bg-background`, withDeadline({
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }, NET_TIMEOUT.interactive)).catch((err) => {
    console.error("[capacity/sweep] dispatch failed:", err);
    return null;
  });

  if (!res || !res.ok) {
    return NextResponse.json({ error: "Could not start the sweep", status: res?.status ?? 0 }, { status: 502 });
  }
  return NextResponse.json({ started: true }, { status: 202 });
}
