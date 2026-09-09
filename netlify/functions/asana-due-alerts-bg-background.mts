import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { isWithinAlertWindow, alertDayStartIso } from "../../src/lib/ops-agent/quiet-hours";
import { asanaConfigured, listDueTasks } from "../../src/lib/ops-agent/asana";
import { buildAlertMessage } from "../../src/lib/ops-agent/asana-alert-format";
import { dmDeliveryConfigured, postDirectMessage, summarise, groupByAssignee, type DmOutcome } from "../../src/lib/ops-agent/chat-dm";
import { getAsanaAlertConfig } from "../../src/lib/ops-agent/alert-config";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// Jarvis's Asana upcoming-ticket alerts: hourly sweep for tickets due today or
// due tomorrow (per Leshan: UPCOMING tickets only - the overdue backlog never
// alerts; it stays visible on demand via the asana_tasks tool). Posts ONE
// bundled message to the configured Chat space via its Jarvis webhook - AT
// MOST ONE per day, and only when there is something NEW to say. The ledger dedupes on
// (task, kind, due_date): a rescheduled or recurring task re-alerts for its
// new deadline, an unchanged one alerts once per kind. Only tasks actually
// SHOWN in the message are marked alerted - overflow drains in later runs.
//
// Hard rules:
// - Quiet hours: nothing posts outside 9:30AM-4:30PM America/New_York. Checked in
//   the scheduled stub AND here; out-of-window runs exit WITHOUT marking
//   anything alerted, so the first in-window run delivers.
// - Silent until configured: no webhook in app_config -> no-op (per Leshan:
//   wait for the webhook rather than posting as a user).
// - Webhook URLs and tokens are never logged.

// 0 = alert on nothing that is already overdue, only what is coming up.
const OVERDUE_LOOKBACK_DAYS = 0;

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!isWithinAlertWindow()) {
    console.log("[asana-due-alerts-bg] outside 9:30AM-4:30PM ET window - skipping (nothing marked alerted)");
    return new Response("OK");
  }
  if (!asanaConfigured()) {
    console.log("[asana-due-alerts-bg] ASANA_ACCESS_TOKEN not set - skipping");
    return new Response("OK");
  }
  // These alerts now go to each person's own Jarvis DM rather than to a shared
  // room. If the app credential is missing, NOTHING is sent and nothing is
  // marked: falling back to a room would put private ticket lists back in front
  // of the whole team, which is the exact thing this delivery change undid.
  if (!dmDeliveryConfigured()) {
    console.error(
      "[asana-due-alerts-bg] DM delivery is not configured (GOOGLE_CHAT_APP_CREDENTIALS is unset), so nothing was sent " +
      "and nothing was marked as alerted. This run will repeat harmlessly until the credential exists."
    );
    return new Response("DM delivery not configured", { status: 503 });
  }

  // ONE message per day (per Leshan). The ledger stamps alerted_at on every
  // successful post, so "any row stamped since ET midnight" = already sent
  // today. Post failures stamp nothing, so the next hourly tick retries.
  // Only THIS alert's rows count: the ledger is shared with the update nudge
  // (kind "nudge" and its day marker), and until 8 Sep 2026 any row stamped
  // today, whatever wrote it, read here as "already sent", so a Monday nudge at
  // 11:07 silenced the due alerts for the rest of that day.
  const db = getDb();
  const { data: sentToday, error: sentErr } = await db
    .from("asana_alert_ledger")
    .select("task_gid")
    .in("kind", ["overdue", "due_today", "due_soon"])
    .gte("alerted_at", alertDayStartIso())
    .limit(1);
  if (sentErr) throw new Error(`daily-limit check failed: ${sentErr.message}`);
  if ((sentToday ?? []).length > 0) {
    console.log("[asana-due-alerts-bg] already sent today - staying quiet until tomorrow");
    return new Response("OK");
  }

  const { tasks: swept, truncated } = await listDueTasks(1, { overdueLookbackDays: OVERDUE_LOOKBACK_DAYS });
  if (truncated) console.warn("[asana-due-alerts-bg] sweep hit its deadline - working from a partial task list");

  // Focus filter: when asana_alert_config lists assignee emails, only their
  // tickets alert (currently Leshan, AnhTuan, Brandon, Kyle). Empty = everyone.
  const { assigneeEmails } = await getAsanaAlertConfig();
  const due =
    assigneeEmails.length === 0
      ? swept
      : swept.filter((t) => t.assignee?.email && assigneeEmails.includes(t.assignee.email.toLowerCase()));
  if (due.length === 0) {
    console.log(`[asana-due-alerts-bg] nothing due${assigneeEmails.length ? " for the focus assignees" : ""} - staying quiet`);
    return new Response("OK");
  }

  // Ledger: alert once per (task, kind, due_date).
  const gids = [...new Set(due.map((t) => t.gid))];
  const already = new Set<string>();
  for (let i = 0; i < gids.length; i += 200) {
    const { data, error } = await db
      .from("asana_alert_ledger")
      .select("task_gid, kind, due_date")
      .in("task_gid", gids.slice(i, i + 200));
    if (error) throw new Error(`ledger read failed: ${error.message}`);
    for (const r of data ?? []) already.add(`${r.task_gid}:${r.kind}:${r.due_date}`);
  }
  const fresh = due.filter((t) => !already.has(`${t.gid}:${t.kind}:${t.dueDate}`));
  if (fresh.length === 0) {
    console.log(`[asana-due-alerts-bg] ${due.length} due task(s), all already alerted - staying quiet`);
    return new Response("OK");
  }

  // Empty ledger = nothing has ever been posted -> include the one-time guide.
  const { data: anyLedger } = await db.from("asana_alert_ledger").select("task_gid").limit(1);
  const includeGuide = (anyLedger ?? []).length === 0;

  // ── ONE MESSAGE PER PERSON, EACH IN THEIR OWN DM ─────────────────────────
  // Nobody is @mentioned any more: a DM already has exactly one reader, and the
  // mention existed only to pick a face out of a shared room.
  //
  // A ticket with no assignee cannot be sent to its owner, so it goes to
  // OPS_MANAGER_EMAIL. Without that, unowned tickets would be the one class of
  // work this alert silently stopped covering the day it moved to DMs.
  const fallback = (process.env.OPS_MANAGER_EMAIL ?? "").trim().toLowerCase() || null;
  const { byPerson, unowned } = groupByAssignee(fresh, fallback);
  if (unowned.length > 0 && !fallback) {
    console.error(`[asana-due-alerts-bg] ${unowned.length} unassigned ticket(s) have nowhere to go - set OPS_MANAGER_EMAIL`);
  }

  // Delivered per person, so one unreachable recipient cannot retire another
  // person's tickets from the ledger.
  const results = new Map<string, DmOutcome>();
  const delivered: typeof fresh = [];
  for (const [email, tasks] of byPerson) {
    const built = buildAlertMessage(tasks, new Map(), { includeGuide });
    const outcome = await postDirectMessage(email, built.text);
    results.set(email, outcome);
    if (outcome.ok) delivered.push(...built.shown);
  }

  if (delivered.length === 0) {
    // Nothing reached anybody: mark nothing, let the next in-window run retry.
    console.error(`[asana-due-alerts-bg] no DM delivered - ${summarise(results)}`);
    return new Response("no DM delivered", { status: 502 });
  }

  // Mark ONLY what actually landed in somebody's DM. Retried because a
  // swallowed failure here means the same bundle re-sends every hour; the
  // upsert is idempotent.
  const rows = delivered.map((t) => ({ task_gid: t.gid, kind: t.kind, due_date: t.dueDate }));
  let ledgerFailed = false;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    let lastError: string | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error } = await db
        .from("asana_alert_ledger")
        .upsert(chunk, { onConflict: "task_gid,kind,due_date", ignoreDuplicates: true });
      lastError = error?.message ?? null;
      if (!error) break;
      await sleep(1500);
    }
    if (lastError) {
      ledgerFailed = true;
      console.error(`[asana-due-alerts-bg] ledger write failed after retries: ${lastError}`);
    }
  }

  console.log(
    `[asana-due-alerts-bg] alerted ${delivered.length}/${fresh.length} fresh task(s) across ${byPerson.size} DM(s) ` +
    `(${due.length} due total) - ${summarise(results)}`
  );
  return ledgerFailed
    ? new Response("posted, but ledger write failed - duplicates possible next run", { status: 500 })
    : new Response("OK");
}

export const config: Config = {};
