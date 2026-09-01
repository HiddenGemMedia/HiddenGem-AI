import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { isWithinAlertWindow, alertDayStartIso } from "../../src/lib/ops-agent/quiet-hours";
import { asanaConfigured, asanaFetch, listQuietTasks, nyToday, addDays } from "../../src/lib/ops-agent/asana";
import { buildNudgeMessage } from "../../src/lib/ops-agent/nudge-format";
import { dmDeliveryConfigured, postDirectMessage, summarise, groupByAssignee, type DmOutcome } from "../../src/lib/ops-agent/chat-dm";
import { getAsanaAlertConfig } from "../../src/lib/ops-agent/alert-config";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// Jarvis's quiet-ticket follow-up (per Gillian): when a web-team ticket has
// gone silent - especially one waiting on a third party - nudge the assignee
// for a one-line status so AMs stop hand-chasing. ANTI-NAG BY CONSTRUCTION:
//  - runs only Monday & Thursday, inside 9:30AM-4:30PM ET, at most ONE
//    bundled message per day (ledger-checked, so a webhook retry can't double)
//  - a nudged ticket gets a 7-day cooldown before it can be nudged again
//  - ANY activity on the ticket (comment, edit) resets its quiet clock and it
//    drops out on its own - people who respond are never re-pinged
//  - caps: 3 tickets per person, 12 per message; overflow is named, not spammed
//  - nothing qualifies -> no message at all
// Only tickets that were actually SHOWN get cooldown-stamped.

const QUIET_DAYS = 5;       // untouched this long = quiet
const COOLDOWN_DAYS = 7;    // min days between nudges for the same ticket
const DUE_HORIZON_DAYS = 14;

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

function etWeekday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(now);
}

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!["Mon", "Thu"].includes(etWeekday())) {
    console.log("[update-nudges-bg] not a nudge day (Mon/Thu only) - skipping");
    return new Response("OK");
  }
  if (!isWithinAlertWindow()) {
    console.log("[update-nudges-bg] outside 9:30AM-4:30PM ET window - skipping");
    return new Response("OK");
  }
  if (!asanaConfigured()) return new Response("OK");
  // Nudges go to the assignee's own Jarvis DM. A nudge is a request for a
  // status update from one named person; a shared room was always the wrong
  // envelope for it, and with no app credential this sends nothing rather than
  // putting it back in one.
  if (!dmDeliveryConfigured()) {
    console.error("[update-nudges-bg] DM delivery is not configured (GOOGLE_CHAT_APP_CREDENTIALS is unset) - nothing sent, no cooldowns stamped");
    return new Response("DM delivery not configured", { status: 503 });
  }

  const db = getDb();
  // One message per day, even across retry ticks
  const { data: sentToday, error: sentErr } = await db
    .from("asana_alert_ledger").select("task_gid")
    .eq("kind", "nudge").gte("alerted_at", alertDayStartIso()).limit(1);
  if (sentErr) throw new Error(`daily check failed: ${sentErr.message}`);
  if ((sentToday ?? []).length > 0) {
    console.log("[update-nudges-bg] already nudged today - staying quiet");
    return new Response("OK");
  }

  const { assigneeEmails } = await getAsanaAlertConfig();
  if (assigneeEmails.length === 0) {
    console.log("[update-nudges-bg] no focus assignees configured - refusing to nudge everyone");
    return new Response("OK");
  }

  const { tasks: quiet, truncated } = await listQuietTasks({
    assigneeEmails, quietDays: QUIET_DAYS, dueHorizonDays: DUE_HORIZON_DAYS,
  });
  if (truncated) console.warn("[update-nudges-bg] sweep incomplete - nudging only what was seen");
  if (quiet.length === 0) {
    console.log("[update-nudges-bg] nothing quiet - no message");
    return new Response("OK");
  }

  // Cooldown: skip anything nudged in the last COOLDOWN_DAYS
  const cooldownFloor = addDays(nyToday(), -COOLDOWN_DAYS);
  const gids = quiet.map((t) => t.gid);
  const onCooldown = new Set<string>();
  for (let i = 0; i < gids.length; i += 200) {
    const { data, error } = await db
      .from("asana_alert_ledger").select("task_gid, due_date")
      .eq("kind", "nudge").in("task_gid", gids.slice(i, i + 200)).gt("due_date", cooldownFloor);
    if (error) throw new Error(`cooldown read failed: ${error.message}`);
    for (const r of data ?? []) onCooldown.add(r.task_gid);
  }
  let fresh = quiet.filter((t) => !onCooldown.has(t.gid));
  if (fresh.length === 0) {
    console.log(`[update-nudges-bg] ${quiet.length} quiet ticket(s), all inside cooldown - no message`);
    return new Response("OK");
  }

  // Fairness double-check on the tickets that could actually be nudged: a very
  // recent comment means the person already spoke up - modified_at should have
  // caught it, but a story check is the ground truth. Bounded to 20 lookups.
  const candidates = fresh.slice(0, 20);
  const recentCut = Date.now() - QUIET_DAYS * 86400000;
  const spoke = new Set<string>();
  for (const t of candidates) {
    const st = await asanaFetch(`/tasks/${t.gid}/stories?opt_fields=type,created_at&limit=100`);
    if (!st.ok) continue;
    const stories = (st.body?.data ?? []) as Array<{ type?: string; created_at?: string }>;
    if (stories.some((s) => s.type === "comment" && s.created_at && new Date(s.created_at).getTime() > recentCut)) {
      spoke.add(t.gid);
    }
  }
  fresh = fresh.filter((t) => !spoke.has(t.gid));
  if (fresh.length === 0) {
    console.log("[update-nudges-bg] everyone already commented recently - no message");
    return new Response("OK");
  }

  // One DM per assignee. No @mentions: the DM already has exactly one reader.
  // Unlike the due alerts there is no fallback recipient here - listQuietTasks
  // only ever returns tickets belonging to the configured focus assignees, so
  // an unowned ticket cannot reach this point.
  const { byPerson } = groupByAssignee(fresh, null);

  const results = new Map<string, DmOutcome>();
  const delivered: typeof fresh = [];
  for (const [email, tasks] of byPerson) {
    const built = buildNudgeMessage(tasks, new Map());
    const outcome = await postDirectMessage(email, built.text);
    results.set(email, outcome);
    if (outcome.ok) delivered.push(...built.shown);
  }

  if (delivered.length === 0) {
    // No cooldown is stamped, so nobody is skipped because of a failed send.
    console.error(`[update-nudges-bg] no DM delivered - ${summarise(results)}`);
    return new Response("no DM delivered", { status: 502 });
  }

  const today = nyToday();
  const rows = delivered.map((t) => ({ task_gid: t.gid, kind: "nudge", due_date: today }));
  const { error: ledgerErr } = await db
    .from("asana_alert_ledger")
    .upsert(rows, { onConflict: "task_gid,kind,due_date", ignoreDuplicates: true });
  if (ledgerErr) console.error(`[update-nudges-bg] cooldown write failed: ${ledgerErr.message}`);

  console.log(`[update-nudges-bg] nudged ${delivered.length}/${fresh.length} ticket(s) across ${byPerson.size} DM(s) (${quiet.length} quiet, ${onCooldown.size} on cooldown, ${spoke.size} already replied) - ${summarise(results)}`);
  return new Response("OK");
}

export const config: Config = {};
