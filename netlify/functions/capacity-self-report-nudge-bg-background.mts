import { createClient } from "@supabase/supabase-js";
import { isWithinAlertWindow, alertWeekday } from "../../src/lib/ops-agent/quiet-hours";
import { dmDeliveryConfigured } from "../../src/lib/ops-agent/chat-dm";
import { runSelfReportNudge } from "../../src/lib/capacity/self-report-nudge-run";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// Capacity: the self-report nudge, Jarvis asking each account manager in her
// own DM whether the board's reading of her week matches how the week feels.
// Leshan, 7 Sep 2026: "make Jarvis post as yourself", privately, "the Monday
// and Thursday". The words are in src/lib/capacity/self-report-nudge.ts, the
// run in self-report-nudge-run.ts, and the delivery is chat-dm.ts, which posts
// as the Jarvis Chat app and never falls back to a room.
//
// ANTI-NAG BY CONSTRUCTION, the same shape as update-nudges:
//   - Monday and Thursday only, inside the 9:30AM-4:30PM ET window;
//   - one message per person per New York day, enforced by the alert ledger's
//     primary key (task_gid, kind, due_date), so a scheduler retry cannot double;
//   - anyone who has ANSWERED for this week is not asked again this week;
//   - a person who has never opened a DM with Jarvis is reported, not routed
//     anywhere else: a shared room is the wrong envelope for a personal question.
//
// This is a BACKGROUND function: it answers 202 at once and its report goes to
// the function log. To see who a run would reach, call
// capacity-self-report-nudge-dry, which runs the same code in dry mode and
// returns the report.

function getDb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
    global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) },
  });
}

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  // `?to=a@hiddengem.media,b@...` is a TEST SEND to named people, any day, any
  // hour: the first real message goes to one person, not six. It needs the
  // secret like everything else here, and it is the only way past the day and
  // hour gates.
  const to = (new URL(req.url).searchParams.get("to") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const weekday = alertWeekday();
  if (to.length === 0 && !["Mon", "Thu"].includes(weekday)) {
    console.log("[self-report-nudge] not a nudge day (Mon/Thu only) - skipping");
    return new Response("OK");
  }
  if (to.length === 0 && !isWithinAlertWindow()) {
    console.log("[self-report-nudge] outside 9:30AM-4:30PM ET window - skipping");
    return new Response("OK");
  }
  if (!dmDeliveryConfigured()) {
    console.error("[self-report-nudge] DM delivery is not configured (GOOGLE_CHAT_APP_CREDENTIALS is unset) - nothing sent");
    return new Response("DM delivery not configured", { status: 503 });
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  if (!baseUrl) return new Response("URL is not set, so the message cannot link to a page", { status: 500 });

  const report = await runSelfReportNudge(getDb(), { dry: false, weekday, baseUrl, only: to });
  console.log(`[self-report-nudge] ${report.summary}`);
  return Response.json(report);
}
