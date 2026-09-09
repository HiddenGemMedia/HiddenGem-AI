import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { isWithinAlertWindow, alertWeekday } from "../../src/lib/ops-agent/quiet-hours";
import { asanaConfigured } from "../../src/lib/ops-agent/asana";
import { dmDeliveryConfigured } from "../../src/lib/ops-agent/chat-dm";
import { runUpdateNudges, parseNudgeRecipients, runMarkerRow, RUN_MARKER_KIND } from "../../src/lib/ops-agent/update-nudges-run";
import { nyToday } from "../../src/lib/ops-agent/asana";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// Jarvis's quiet-ticket follow-up (per Gillian): when a ticket has gone silent,
// especially one waiting on a third party, ask the assignee for a one-line
// status in their own Jarvis DM, as Jarvis. Monday and Thursday, inside the
// 9:30AM-4:30PM ET window, at most one send per day (ledger-checked, so a
// scheduler retry cannot double). The sweep, the anti-nag rules and the stamp
// live in src/lib/ops-agent/update-nudges-run.ts, shared with the dry-run
// script, so what a dry run shows is what this sends.
//
// This is a BACKGROUND function: it answers 202 at once and its report goes to
// the function log. To see who a run would reach without sending, run
// `npx tsx scripts/update-nudges-dry.ts` (the sweep takes longer than a
// synchronous function is allowed).

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  // `?to=a@hiddengem.media,b@...` is a TEST SEND to named people, any day, any
  // hour: their quiet tickets are swept and only they are messaged. It needs
  // the secret like everything else here, and it is the only way past the day,
  // hour and once-a-day gates. The per-ticket cooldown still applies, and a
  // test send never writes the day marker, so it cannot cancel that day's
  // scheduled team send. The list is parsed by the same function the run
  // uses, and a list that names nobody valid is refused here rather than
  // opening the gates for a run that would then widen to the whole focus list.
  const toRaw = new URL(req.url).searchParams.get("to");
  const to = parseNudgeRecipients(toRaw);
  if (toRaw !== null && toRaw.trim() !== "" && to.length === 0) {
    return new Response("to: no valid addresses", { status: 400 });
  }
  if (to.length === 0 && !["Mon", "Thu"].includes(alertWeekday())) {
    console.log("[update-nudges-bg] not a nudge day (Mon/Thu only) - skipping");
    return new Response("OK");
  }
  if (to.length === 0 && !isWithinAlertWindow()) {
    console.log("[update-nudges-bg] outside 9:30AM-4:30PM ET window - skipping");
    return new Response("OK");
  }
  if (!asanaConfigured()) {
    console.log("[update-nudges-bg] ASANA_ACCESS_TOKEN not set - skipping");
    return new Response("OK");
  }
  // Nudges go to the assignee's own Jarvis DM. A nudge is a request for a
  // status update from one named person; a shared room was always the wrong
  // envelope for it, and with no app credential this sends nothing rather than
  // putting it back in one.
  if (!dmDeliveryConfigured()) {
    console.error("[update-nudges-bg] DM delivery is not configured (GOOGLE_CHAT_APP_CREDENTIALS is unset) - nothing sent, no cooldowns stamped");
    return new Response("DM delivery not configured", { status: 503 });
  }

  const db = getDb();
  const day = nyToday();
  if (to.length === 0) {
    // One scheduled send per day, even across retry ticks: the marker is
    // written below only by a scheduled run that delivered something.
    const { data: sentToday, error: sentErr } = await db
      .from("asana_alert_ledger").select("task_gid")
      .eq("kind", RUN_MARKER_KIND).eq("due_date", day).limit(1);
    if (sentErr) throw new Error(`daily check failed: ${sentErr.message}`);
    if ((sentToday ?? []).length > 0) {
      console.log("[update-nudges-bg] already nudged today - staying quiet");
      return new Response("OK");
    }
  }

  const report = await runUpdateNudges(db, { dry: false, only: to });
  const delivered = report.recipients.filter((r) => r.outcome === "delivered").length;
  if (to.length === 0 && delivered > 0) {
    const { error } = await db
      .from("asana_alert_ledger")
      .upsert([runMarkerRow(day)], { onConflict: "task_gid,kind,due_date", ignoreDuplicates: true });
    if (error) console.error(`[update-nudges-bg] day marker write failed (the second tick may resend to people with more quiet tickets): ${error.message}`);
  }
  if (report.truncated) console.warn("[update-nudges-bg] sweep incomplete - nudged only what was seen");
  if (report.ledgerError) console.error(`[update-nudges-bg] cooldown write failed: ${report.ledgerError}`);
  if (report.recipients.length > 0 && delivered === 0) {
    // No cooldown is stamped, so nobody is skipped because of a failed send.
    console.error(`[update-nudges-bg] no DM delivered - ${report.summary}`);
    return new Response("no DM delivered", { status: 502 });
  }
  console.log(`[update-nudges-bg] ${report.summary}`);
  return Response.json(report);
}

export const config: Config = {};
