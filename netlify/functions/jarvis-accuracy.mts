import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";

// Nightly Jarvis accuracy grader: cross-checks what Jarvis SAID against what
// its tools actually RETURNED (the role="tool" audit rows), over the last 24h.
//
// Checks (deliberately conservative - flags are "review this", not verdicts):
//  1. LINK INTEGRITY: every Asana task id in an assistant message must appear
//     somewhere in that session's tool results. A link whose id no tool ever
//     returned is a fabrication (the "maximini 2" failure).
//  2. UNBACKED WRITE CLAIMS: an assistant message claiming created/booked/sent
//     in a session whose audit rows contain no successful write result.
//
// The report is stored under the "jarvis:accuracy-report" ops session (the
// same debug-session pattern as chat-events) - never posted to team spaces.

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

const TASK_ID_RE = /app\.asana\.com\/[^\s)"']*?\/task\/(\d{8,})/g;
const WRITE_CLAIM_RE = /\b(created|i've created|booked|sent it|message sent|task added|now assigned|marked complete|completed the task|moved (it|the task))\b/i;
const WRITE_EVIDENCE_RE = /"(gid|event_id|success|approval_id)"\s*:\s*("?\d{6,}"?|true)/;

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const db = getDb();
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: rows, error } = await db
    .from("ops_messages")
    .select("session_id, role, content, created_at")
    .gte("created_at", since)
    .order("created_at", { ascending: true })
    .limit(5000);
  if (error) throw new Error(error.message);

  const bySession = new Map<string, Array<{ role: string; content: string; created_at: string }>>();
  for (const r of rows ?? []) {
    (bySession.get(r.session_id) ?? bySession.set(r.session_id, []).get(r.session_id)!).push(r);
  }

  let sessions = 0, unauditable = 0, linksChecked = 0, linkViolations = 0, writeClaims = 0, unbackedClaims = 0;
  const flags: string[] = [];
  for (const [sid, msgs] of bySession) {
    const assistant = msgs.filter((m) => m.role === "assistant");
    if (!assistant.length) continue;
    const toolRows = msgs.filter((m) => m.role === "tool");
    if (toolRows.length === 0) { unauditable++; continue; } // predates the audit trail or used no tools - cannot grade fairly
    sessions++;
    const toolBlob = toolRows.map((m) => m.content).join("\n");
    const hasWriteEvidence = WRITE_EVIDENCE_RE.test(toolBlob);
    for (const m of assistant) {
      for (const match of m.content.matchAll(TASK_ID_RE)) {
        linksChecked++;
        if (!toolBlob.includes(match[1])) {
          linkViolations++;
          flags.push(`LINK NOT FROM TOOLS session=${sid} id=${match[1]} at=${m.created_at} text="${m.content.slice(0, 120)}"`);
        }
      }
      if (WRITE_CLAIM_RE.test(m.content)) {
        writeClaims++;
        if (!hasWriteEvidence) {
          unbackedClaims++;
          flags.push(`UNBACKED WRITE CLAIM session=${sid} at=${m.created_at} text="${m.content.slice(0, 120)}"`);
        }
      }
    }
  }

  const summary =
    `${new Date().toISOString().slice(0, 10)} accuracy report: ${sessions} auditable session(s) (${unauditable} skipped, no tool trail), ` +
    `${linksChecked} link(s) checked (${linkViolations} fabricated), ` +
    `${writeClaims} write claim(s) (${unbackedClaims} unbacked). ` +
    (flags.length ? `FLAGS:\n${flags.slice(0, 20).join("\n")}` : "Clean day.");

  // store under the fixed report session
  const KEY = "jarvis:accuracy-report";
  let sid: string | undefined;
  const { data: s } = await db.from("ops_sessions").select("id").eq("title", KEY).limit(1).maybeSingle();
  if (s) sid = s.id;
  else sid = (await db.from("ops_sessions").insert({ title: KEY }).select("id").single()).data?.id;
  if (sid) await db.from("ops_messages").insert({ session_id: sid, role: "user", content: summary.slice(0, 8000) });
  console.log(`[jarvis-accuracy] ${summary.slice(0, 300)}`);
  return new Response("OK");
}

export const config: Config = {};
