import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { isWithinAlertWindow, alertDayStartIso } from "../../src/lib/ops-agent/quiet-hours";
import { asanaConfigured, listDueTasks } from "../../src/lib/ops-agent/asana";
import { buildAlertMessage } from "../../src/lib/ops-agent/asana-alert-format";
import { getChatWebhook, postToChatWebhook } from "../../src/lib/ops-agent/chat-webhooks";
import { getAsanaAlertConfig } from "../../src/lib/ops-agent/alert-config";
import { resolveMentions } from "../../src/lib/ops-agent/chat-directory";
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

const SPACE_LABEL = process.env.ASANA_ALERTS_SPACE || "Client Websites";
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
  const webhook = await getChatWebhook(SPACE_LABEL);
  if (!webhook) {
    console.log(`[asana-due-alerts-bg] no webhook configured for "${SPACE_LABEL}" - waiting for setup`);
    return new Response("OK");
  }

  // ONE message per day (per Leshan). The ledger stamps alerted_at on every
  // successful post, so "any row stamped since ET midnight" = already sent
  // today. Post failures stamp nothing, so the next hourly tick retries.
  const db = getDb();
  const { data: sentToday, error: sentErr } = await db
    .from("asana_alert_ledger")
    .select("task_gid")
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

  // Resolve assignee mentions from the self-populating Chat directory.
  const emails = [...new Set(fresh.map((t) => t.assignee?.email).filter((e): e is string => !!e))];
  const mentions = await resolveMentions(emails);
  const mentionByEmail = new Map<string, string>();
  if (mentions.prefix) {
    const tokens = mentions.prefix.split(" ");
    mentions.resolved.forEach((email, i) => mentionByEmail.set(email, tokens[i]));
  }

  // Empty ledger = nothing has ever been posted -> include the one-time guide.
  const { data: anyLedger } = await db.from("asana_alert_ledger").select("task_gid").limit(1);
  const { text, shown } = buildAlertMessage(fresh, mentionByEmail, { includeGuide: (anyLedger ?? []).length === 0 });

  const ok = await postToChatWebhook(webhook, text);
  if (!ok) {
    // Do NOT mark alerted - the next in-window run retries.
    console.error("[asana-due-alerts-bg] webhook post failed - will retry next run");
    return new Response("webhook post failed", { status: 502 });
  }

  // Mark ONLY the shown tasks as alerted. Retried because a swallowed failure
  // here means the same bundle re-posts every hour; the upsert is idempotent.
  const rows = shown.map((t) => ({ task_gid: t.gid, kind: t.kind, due_date: t.dueDate }));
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
    `[asana-due-alerts-bg] alerted ${shown.length}/${fresh.length} fresh task(s) (${due.length} due total, ${mentions.unresolved.length} assignee(s) not yet mentionable)`
  );
  return ledgerFailed
    ? new Response("posted, but ledger write failed - duplicates possible next run", { status: 500 })
    : new Response("OK");
}

export const config: Config = {};
