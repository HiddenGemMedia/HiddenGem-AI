// The Asana health update, DRY, from this machine against production data.
// Sweeps the boards, builds the message, resolves each manager's DM, and prints
// the message. Nothing is sent and no snapshot is stored.
//
//   npx tsx scripts/asana-health-dry.ts                    # the configured managers
//   npx tsx scripts/asana-health-dry.ts a@x.com            # named people instead
//
// The Chat credential is not in .env; pass it for the run to see delivery:
//   GOOGLE_CHAT_APP_CREDENTIALS="$(base64 -i <key.json>)" npx tsx scripts/asana-health-dry.ts

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { runHealthUpdate } from "../src/lib/ops-agent/health-update-run";

for (const line of readFileSync(".env", "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}

const only = (process.argv[2] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

runHealthUpdate(db, { dry: true, only })
  .then((r) => {
    console.log(r.summary);
    console.log(`\nrecipients: ${r.recipients.map((x) => `${x.email} -> ${x.outcome}`).join("; ") || "(none)"}`);
    console.log(`\n--- the message ---\n${r.preview || "(none built)"}`);
  })
  .catch((e) => {
    console.error(`dry run failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
