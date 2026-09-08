import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { isWithinAlertWindow, alertWeekday } from "../../src/lib/ops-agent/quiet-hours";
import { nyToday } from "../../src/lib/ops-agent/asana";
import { dmDeliveryConfigured, postDirectMessage, resolveDirectMessage, summarise, type DmOutcome } from "../../src/lib/ops-agent/chat-dm";
import { buildSelfReportNudge, nudgeLedgerRow } from "../../src/lib/capacity/self-report-nudge";
import { isoWeekStart } from "../../src/lib/capacity/week";
import { assignSlugs } from "../../src/components/capacity/read";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// Capacity: the self-report nudge, Jarvis asking each account manager in her
// own DM whether the board's reading of her week matches how the week feels.
// Leshan, 7 Sep 2026: "make Jarvis post as yourself", privately, "the Monday
// and Thursday". The words are in src/lib/capacity/self-report-nudge.ts; the
// delivery is chat-dm.ts, which posts as the Jarvis Chat app and never falls
// back to a room.
//
// ANTI-NAG BY CONSTRUCTION, the same shape as update-nudges:
//   - Monday and Thursday only, inside the 9:30AM-4:30PM ET window;
//   - one message per person per New York day, enforced by the alert ledger's
//     primary key (task_gid, kind, due_date), so a scheduler retry cannot double;
//   - anyone who has ANSWERED for this week is not asked again this week;
//   - a person who has never opened a DM with Jarvis is reported, not routed
//     anywhere else: a shared room is the wrong envelope for a personal question.
//
// `?dry=1` resolves every recipient's DM and reports what a real run would do,
// sending nothing and stamping nothing. It is how this was verified against
// production before its first Monday.

const KIND = "capacity-self-report";

function getDb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
    global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) },
  });
}

type Report = {
  day: string;
  weekStart: string;
  dry: boolean;
  recipients: Array<{ email: string; outcome: string }>;
  skipped: { answeredThisWeek: string[]; alreadyNudgedToday: string[] };
};

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") === "1";
  const weekday = alertWeekday();
  if (!dry && !["Mon", "Thu"].includes(weekday)) {
    console.log("[self-report-nudge] not a nudge day (Mon/Thu only) - skipping");
    return new Response("OK");
  }
  if (!dry && !isWithinAlertWindow()) {
    console.log("[self-report-nudge] outside 9:30AM-4:30PM ET window - skipping");
    return new Response("OK");
  }
  if (!dmDeliveryConfigured()) {
    console.error("[self-report-nudge] DM delivery is not configured (GOOGLE_CHAT_APP_CREDENTIALS is unset) - nothing sent");
    return new Response("DM delivery not configured", { status: 503 });
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  if (!baseUrl) return new Response("URL is not set, so the message cannot link to a page", { status: 500 });

  const db = getDb();
  const day = nyToday();
  const weekStart = isoWeekStart(day);
  const report: Report = { day, weekStart, dry, recipients: [], skipped: { answeredThisWeek: [], alreadyNudgedToday: [] } };

  // Who is on the board. The registry, not the alert config: this question is
  // for the people whose weeks the board measures.
  const { data: people, error: peopleErr } = await db
    .from("capacity_people")
    .select("email, display_name")
    .eq("active", true)
    .eq("on_capacity_board", true);
  if (peopleErr) throw new Error(`capacity_people read failed: ${peopleErr.message}`);
  const roster = ((people ?? []) as Array<{ email: string; display_name: string | null }>)
    .map((p) => ({ email: p.email.trim().toLowerCase(), name: (p.display_name ?? p.email).trim() }))
    .filter((p) => p.email.includes("@"));
  if (roster.length === 0) return Response.json(report);
  // The same slugs the pages use, so the link lands where the person's week is.
  const slugs = assignSlugs(roster);

  const emails = roster.map((p) => p.email);
  const [{ data: answered }, { data: nudged }, { data: weeks }] = await Promise.all([
    db.from("capacity_self_reports").select("person_email").eq("week_start", weekStart).in("person_email", emails),
    db.from("asana_alert_ledger").select("task_gid").eq("kind", KIND).eq("due_date", day),
    db.from("capacity_person_weeks").select("person_email, open_tasks, dated_tasks, late_tasks").eq("week_start", weekStart).in("person_email", emails),
  ]);
  const answeredSet = new Set(((answered ?? []) as Array<{ person_email: string }>).map((r) => r.person_email.toLowerCase()));
  const nudgedSet = new Set(((nudged ?? []) as Array<{ task_gid: string }>).map((r) => r.task_gid));
  const weekByEmail = new Map(
    ((weeks ?? []) as Array<{ person_email: string; open_tasks: number; dated_tasks: number; late_tasks: number | null }>).map((w) => [
      w.person_email.toLowerCase(),
      { open: w.open_tasks, dated: w.dated_tasks, late: w.late_tasks ?? 0 },
    ])
  );

  const results = new Map<string, DmOutcome>();
  const ledgerRows: Array<{ task_gid: string; kind: string; due_date: string }> = [];
  for (const p of roster) {
    if (answeredSet.has(p.email)) {
      report.skipped.answeredThisWeek.push(p.email);
      continue;
    }
    const row = nudgeLedgerRow(p.email, day);
    if (nudgedSet.has(row.task_gid)) {
      report.skipped.alreadyNudgedToday.push(p.email);
      continue;
    }
    const text = buildSelfReportNudge({
      name: p.name,
      slug: slugs.get(p.email) ?? p.email.split("@")[0],
      baseUrl,
      week: weekByEmail.get(p.email) ?? null,
      weekday: weekday === "Thu" ? "Thu" : "Mon",
    });
    const outcome = dry ? await resolveDirectMessage(p.email) : await postDirectMessage(p.email, text);
    results.set(p.email, outcome);
    report.recipients.push({ email: p.email, outcome: outcome.ok ? (dry ? "would deliver" : "delivered") : outcome.reason });
    if (outcome.ok && !dry) ledgerRows.push(row);
  }

  // Stamped only for messages that were actually delivered, so a failed send is
  // asked again on the next tick rather than recorded as done.
  if (ledgerRows.length > 0) {
    const { error } = await db.from("asana_alert_ledger").upsert(ledgerRows, { onConflict: "task_gid,kind,due_date", ignoreDuplicates: true });
    if (error) console.error(`[self-report-nudge] ledger write failed: ${error.message}`);
  }

  console.log(
    `[self-report-nudge] ${dry ? "DRY RUN " : ""}${weekday} ${day}: ${summarise(results)}; ` +
      `${report.skipped.answeredThisWeek.length} already answered this week, ${report.skipped.alreadyNudgedToday.length} already asked today`
  );
  return Response.json(report);
}

export const config: Config = {
  // Background: 15 minutes rather than a scheduled function's 30 seconds. The
  // scheduled stub capacity-self-report-nudge.mts dispatches here.
};
