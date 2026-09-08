import { createClient } from "@supabase/supabase-js";
import { alertWeekday } from "../../src/lib/ops-agent/quiet-hours";
import { dmDeliveryConfigured } from "../../src/lib/ops-agent/chat-dm";
import { runSelfReportNudge } from "../../src/lib/capacity/self-report-nudge-run";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// The self-report nudge, DRY. Same code as the background worker, run
// synchronously with { dry: true }, so the answer comes back in the response:
// who is on the board, who has already answered this week, and for everyone
// else whether Jarvis can reach their DM ("would deliver") or why not
// ("no_dm": they have never opened a chat with Jarvis; "unknown_person": the
// chat directory has no id for that email; "not_configured": no app credential
// on this deploy). Nothing is sent and nothing is stamped, on any day, at any
// hour. Gated by the cron secret because the report names people.
//
//   curl -X POST "$URL/.netlify/functions/capacity-self-report-nudge-dry" \
//        -H "Authorization: Bearer $CRON_SECRET"

function getDb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
    global: { fetch: deadlineFetch(NET_TIMEOUT.standard) },
  });
}

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!dmDeliveryConfigured()) {
    return Response.json(
      { dry: true, configured: false, summary: "DM delivery is not configured: GOOGLE_CHAT_APP_CREDENTIALS is unset on this deploy, so nothing could be sent" },
      { status: 503 }
    );
  }
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL || "";
  // `?to=` narrows the check to named people, mirroring the worker's test send.
  const to = (new URL(req.url).searchParams.get("to") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const report = await runSelfReportNudge(getDb(), { dry: true, weekday: alertWeekday(), baseUrl, only: to });
  return Response.json({ configured: true, ...report });
}
