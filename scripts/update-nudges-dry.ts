// The quiet-ticket update nudge, DRY, from this machine against production data.
// Same code as the Monday/Thursday worker with { dry: true }: the Asana sweep,
// the cooldown, the recent-comment check, and for every person the DM lookup a
// real send would make. Nothing is sent and nothing is stamped.
//
//   npx tsx scripts/update-nudges-dry.ts                 # the configured focus list
//   npx tsx scripts/update-nudges-dry.ts a@x.com,b@x.com # named people only
//
// Reads .env for Supabase and Asana. The Chat app credential is not in .env
// (it lives on Netlify only); pass it for this run as
//   GOOGLE_CHAT_APP_CREDENTIALS="$(base64 -i <key.json>)" npx tsx scripts/update-nudges-dry.ts
// or without it the DM column reads "not_configured" and the sweep half still
// runs. Why a script and not a URL: the sweep visits every active Asana board
// and takes longer than a synchronous Netlify function is allowed.
//
// EXITS NON-ZERO if the run throws.

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { runUpdateNudges, parseNudgeRecipients } from "../src/lib/ops-agent/update-nudges-run";

for (const line of readFileSync(".env", "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}

const rawOnly = process.argv[2] ?? "";
const only = parseNudgeRecipients(rawOnly);
if (rawOnly.trim() !== "" && only.length === 0) {
  console.error(`no valid address in "${rawOnly}" - pass comma-separated emails, or nothing for the configured focus list`);
  process.exit(1);
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

runUpdateNudges(db, { dry: true, only })
  .then((report) => {
    console.log(JSON.stringify(report, null, 2));
  })
  .catch((e) => {
    console.error(`dry run failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
