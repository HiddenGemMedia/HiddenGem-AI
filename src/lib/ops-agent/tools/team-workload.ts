import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";

export const teamWorkloadTool: Tool = {
  name: "team_workload",
  description:
    "Summarize the team's current task workload: open, overdue, and due-today task counts per assignee. Use for daily briefs, standups, spotting who is at capacity, and suggesting rebalancing.",
  input_schema: { type: "object" as const, properties: {} },
};

export async function executeTeamWorkload() {
  const db = getOpsDb();
  const today = new Date().toISOString().slice(0, 10);

  const { data, error } = await db
    .from("ops_tasks")
    .select("assignee, status, due_date")
    .in("status", ["todo", "in_progress"]);
  if (error) throw new Error(error.message);

  const map = new Map<string, { assignee: string; open: number; overdue: number; due_today: number }>();
  for (const t of data ?? []) {
    const who = (t.assignee as string | null)?.trim() || "Unassigned";
    if (!map.has(who)) map.set(who, { assignee: who, open: 0, overdue: 0, due_today: 0 });
    const e = map.get(who)!;
    e.open++;
    if (t.due_date && t.due_date < today) e.overdue++;
    if (t.due_date === today) e.due_today++;
  }

  const team = [...map.values()].sort((a, b) => b.open - a.open);
  return { as_of: today, total_open: (data ?? []).length, team };
}
