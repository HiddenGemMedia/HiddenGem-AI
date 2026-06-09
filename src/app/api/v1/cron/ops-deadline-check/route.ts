import { NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { sendOpsEmail } from "@/lib/google-ops/gmail";
import { isOpsGoogleConnected } from "@/lib/google-ops/oauth";

export const runtime = "nodejs";

// Called by Netlify Scheduled Function every hour
export async function POST(req: Request) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const opsEmail = process.env.OPS_MANAGER_EMAIL;
  if (!opsEmail) return NextResponse.json({ skipped: "OPS_MANAGER_EMAIL not set" });

  const connected = await isOpsGoogleConnected().catch(() => false);
  if (!connected) return NextResponse.json({ skipped: "Google not connected" });

  const db = getOpsDb();
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  const today = now.toISOString().split("T")[0];

  const { data: upcoming } = await db
    .from("ops_tasks")
    .select("*")
    .in("status", ["todo", "in_progress"])
    .gte("due_date", today)
    .lte("due_date", in24h);

  if (!upcoming?.length) return NextResponse.json({ skipped: "no upcoming deadlines" });

  const taskList = upcoming
    .map((t) => `- ${t.title} (due ${t.due_date}${t.assignee ? `, assigned: ${t.assignee}` : ""})`)
    .join("\n");

  await sendOpsEmail(
    opsEmail,
    `Deadline Reminder — ${upcoming.length} task${upcoming.length > 1 ? "s" : ""} due within 24h`,
    `The following tasks are due within the next 24 hours:\n\n${taskList}\n\nLog in to HiddenGem AI to take action.`
  );

  return NextResponse.json({ sent: true, count: upcoming.length });
}
