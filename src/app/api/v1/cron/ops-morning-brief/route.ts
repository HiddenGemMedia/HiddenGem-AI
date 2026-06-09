import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import Anthropic from "@anthropic-ai/sdk";
import { sendOpsEmail } from "@/lib/google-ops/gmail";
import { listCalendarEvents } from "@/lib/google-ops/calendar";
import { isOpsGoogleConnected } from "@/lib/google-ops/oauth";

export const runtime = "nodejs";
export const maxDuration = 30;

// Called by Netlify Scheduled Function at 8:30am Mon-Fri
export async function POST(req: Request) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getOpsDb();
  const today = new Date().toISOString().split("T")[0];
  const opsEmail = process.env.OPS_MANAGER_EMAIL;
  if (!opsEmail) return NextResponse.json({ skipped: "OPS_MANAGER_EMAIL not set" });

  // Load overdue and today's tasks
  const [overdueRes, todayRes] = await Promise.all([
    db.from("ops_tasks").select("*").in("status", ["todo", "in_progress"]).lt("due_date", today),
    db.from("ops_tasks").select("*").in("status", ["todo", "in_progress"]).eq("due_date", today),
  ]);

  const overdue = overdueRes.data ?? [];
  const todayTasks = todayRes.data ?? [];

  // Load today's calendar events (if Google connected)
  let calendarSummary = "Google Calendar not connected.";
  try {
    if (await isOpsGoogleConnected()) {
      const events = await listCalendarEvents(`${today}T00:00:00Z`, `${today}T23:59:59Z`, 10);
      if (events.length) {
        calendarSummary = events.map((e) => {
          const start = e.start?.dateTime ? new Date(e.start.dateTime).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }) : "All day";
          return `  - ${e.summary ?? "(No title)"} at ${start}`;
        }).join("\n");
      } else {
        calendarSummary = "No meetings scheduled.";
      }
    }
  } catch { /* skip if token expired */ }

  // Build brief using Claude
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const prompt = `Generate a concise morning briefing for the Operations Manager. Use plain text (no markdown).

Date: ${today}

OVERDUE TASKS (${overdue.length}):
${overdue.length ? overdue.map((t) => `- ${t.title} (due ${t.due_date}${t.assignee ? `, ${t.assignee}` : ""})`).join("\n") : "None"}

TODAY'S TASKS (${todayTasks.length}):
${todayTasks.length ? todayTasks.map((t) => `- ${t.title}${t.assignee ? ` → ${t.assignee}` : ""}${t.priority === "urgent" ? " [URGENT]" : ""}`).join("\n") : "None"}

TODAY'S MEETINGS:
${calendarSummary}

Write a brief, friendly morning briefing covering: overdue items needing attention, today's priorities, and meetings. Keep it under 200 words.`;

  const res = await anthropic.messages.create({
    model: process.env.CLAUDE_MODEL ?? "claude-sonnet-4-6",
    max_tokens: 512,
    messages: [{ role: "user", content: prompt }],
  });

  const brief = res.content.find((b) => b.type === "text")?.text ?? "Good morning! Your daily brief is ready.";

  // Send email
  try {
    await sendOpsEmail(opsEmail, `Morning Brief — ${today}`, brief);
    return NextResponse.json({ sent: true, tasks: todayTasks.length, overdue: overdue.length });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
