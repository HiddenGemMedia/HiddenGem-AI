import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { nyToday } from "../../src/lib/ops-agent/asana";
import { resolveDirectMessage } from "../../src/lib/ops-agent/chat-dm";
import { getAsanaAlertConfig } from "../../src/lib/ops-agent/alert-config";
import { NET_TIMEOUT, deadlineFetch, withDeadline } from "../../src/lib/net/timeout";

// ONE-OFF: the quiet-ticket check-in, to everyone who has a Jarvis DM, at
// 9:30 New York on Wednesday 9 September 2026 (THE_DAY below).
//
// Leshan, late on Tue 8 Sep 2026: "For everyone with a jarvis DM, send the checkin tomorrow
// at 9:30 AM then continue with the regular schedule afterwards." The first real
// check-in went out on the Tuesday evening in wording he then asked to be
// rewritten, so this sends the rewritten one at a civil hour to everybody
// reachable, once.
//
// SELF-EXPIRING. It refuses on every date except THE_DAY, so if this file is
// still here next Wednesday it does nothing at all. Delete it after it has run.
//
// It does not touch the Monday and Thursday schedule, which continues
// untouched: Wednesday is not a nudge day, so there is nothing to collide with
// and no day marker to write.
//
// WHO. Not the alert focus list, which is four fixed names, but everyone in
// ops_chat_directory whose DM actually resolves right now. So anybody who opens
// a chat with Jarvis before 9:30 is included without anybody editing a list,
// and anybody who has not is left out rather than failing.
//
// TWO DIFFERENT MESSAGES. Anyone listed as an operations manager gets the
// whole-board health update instead of a personal check-in, because asking a
// manager for a status on her own stalled tickets is the wrong message for the
// job (Leshan, 9 Sep 2026). Everyone else gets the check-in.

const THE_DAY = "2026-09-09";

export default async function handler() {
  const today = nyToday();
  if (today !== THE_DAY) {
    console.log(`[update-nudges-once] today is ${today}, this only runs on ${THE_DAY} - doing nothing`);
    return;
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) {
    console.error("[update-nudges-once] missing URL or CRON_SECRET");
    return;
  }

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
    global: { fetch: deadlineFetch(NET_TIMEOUT.standard) },
  });
  const { data, error } = await db.from("ops_chat_directory").select("email");
  if (error) {
    console.error(`[update-nudges-once] directory read failed: ${error.message}`);
    return;
  }

  const reachable: string[] = [];
  for (const row of (data ?? []) as Array<{ email: string }>) {
    const email = String(row.email).trim().toLowerCase();
    if (!email.includes("@")) continue;
    const dm = await resolveDirectMessage(email);
    if (dm.ok) reachable.push(email);
    else console.log(`[update-nudges-once] ${email}: ${dm.reason}, not included`);
  }
  if (reachable.length === 0) {
    console.error("[update-nudges-once] nobody has an open Jarvis DM - nothing dispatched");
    return;
  }

  const { opsManagerEmails } = await getAsanaAlertConfig();
  const managers = new Set(opsManagerEmails);
  const forHealth = reachable.filter((e) => managers.has(e));
  const forNudge = reachable.filter((e) => !managers.has(e));

  // Both sweeps visit every active Asana board, which outlasts a scheduled
  // function, so the work happens in the background workers as it does on a
  // normal nudge day. `to=` is their targeted path: these people and nobody else.
  const send = async (fn: string, who: string[]) => {
    if (who.length === 0) return "nobody";
    const res = await fetch(
      `${baseUrl}/.netlify/functions/${fn}?to=${encodeURIComponent(who.join(","))}`,
      withDeadline({ method: "POST", headers: { Authorization: `Bearer ${secret}` } }, NET_TIMEOUT.interactive)
    );
    return `${who.length} (${who.join(", ")}) status=${res.status}`;
  };
  console.log(`[update-nudges-once] check-ins: ${await send("update-nudges-bg-background", forNudge)}`);
  console.log(`[update-nudges-once] health updates: ${await send("asana-health-update-bg-background", forHealth)}`);
}

export const config: Config = { schedule: "30 13 * * 3" };
