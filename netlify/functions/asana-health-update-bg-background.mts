import { createClient } from "@supabase/supabase-js";
import { isWithinAlertWindow, alertWeekday } from "../../src/lib/ops-agent/quiet-hours";
import { asanaConfigured } from "../../src/lib/ops-agent/asana";
import { dmDeliveryConfigured } from "../../src/lib/ops-agent/chat-dm";
import { runHealthUpdate } from "../../src/lib/ops-agent/health-update-run";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// The Asana health update: the whole board's state, twice a week, to whoever is
// listed as an operations manager in asana_alert_config.ops_manager_emails.
// Leshan, 9 Sep 2026: "Gillian is the Operations Manager, instead of nudges can
// we provide her with Asana health updates."
//
// It runs in the same Monday and Thursday slot as the quiet-ticket check-ins,
// deliberately: she sees the shape of the board at the moment her team is being
// asked about it. Unlike the check-in this message NAMES PEOPLE, which is the
// point of it and the reason the audience is a configured list rather than
// anybody who happens to be reachable.
//
// A BACKGROUND function: it answers 202 at once and its report goes to the log.
// To see what it would send, run `npx tsx scripts/asana-health-dry.ts`.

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
  // `?to=` sends to named people on any day at any hour, for a first look.
  const to = (new URL(req.url).searchParams.get("to") ?? "").split(",").map((s) => s.trim()).filter((s) => s.includes("@"));
  if (to.length === 0 && !["Mon", "Thu"].includes(alertWeekday())) {
    console.log("[asana-health] not a health-update day (Mon/Thu only) - skipping");
    return new Response("OK");
  }
  if (to.length === 0 && !isWithinAlertWindow()) {
    console.log("[asana-health] outside 9:30AM-4:30PM ET window - skipping");
    return new Response("OK");
  }
  if (!asanaConfigured()) {
    console.log("[asana-health] ASANA_ACCESS_TOKEN not set - skipping");
    return new Response("OK");
  }
  if (!dmDeliveryConfigured()) {
    console.error("[asana-health] DM delivery is not configured (GOOGLE_CHAT_APP_CREDENTIALS is unset) - nothing sent");
    return new Response("DM delivery not configured", { status: 503 });
  }

  const report = await runHealthUpdate(getDb(), { dry: false, only: to });
  if (!report.complete) console.warn("[asana-health] the Asana sweep did not finish - counts reported as a floor, no trend, no snapshot stored");
  console.log(`[asana-health] ${report.summary}`);
  return Response.json(report);
}
