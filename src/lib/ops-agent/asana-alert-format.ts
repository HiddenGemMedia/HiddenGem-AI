// Pure message builder for the Asana due-ticket alert - split out so the
// truncation rules are unit-testable. Google Chat rejects messages over 4096
// chars, so the budget caps both line count AND characters, and `shown` is the
// authoritative list of tasks actually rendered: ONLY those may be marked
// alerted in the ledger (unshown overflow must stay fresh for the next run).
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import type { DueTask, DueKind } from "./asana";

export const MAX_LINES = 25;
export const CHAR_BUDGET = 3800; // headroom under Chat's 4096 for the overflow trailer
const NAME_MAX = 80;

const SECTIONS: Array<{ kind: DueKind; title: string }> = [
  { kind: "overdue", title: "Overdue" },
  { kind: "due_today", title: "Due today" },
  { kind: "due_soon", title: "Due tomorrow" },
];

function fmtDate(d: string): string {
  const dt = new Date(`${d}T12:00:00Z`);
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function taskLine(t: DueTask, mention: string | null): string {
  const who = mention ?? (t.assignee?.name ? `*${t.assignee.name}*` : "_unassigned_");
  const name = t.name.length > NAME_MAX ? `${t.name.slice(0, NAME_MAX - 1)}…` : t.name;
  const link = t.permalink_url ? `<${t.permalink_url}|${name}>` : name;
  return `• ${link} - ${who} - due ${fmtDate(t.dueDate)}`;
}

// Prepended to the FIRST alert ever posted in a space (empty ledger) so the
// team learns the feature from the message itself. Never repeated.
const GUIDE_LINES = [
  "_First time seeing this? Quick guide:_",
  "• I post tickets due today or tomorrow for the focus team, between 9 AM and 5 PM ET - only when something is actually due. Each ticket alerts once per deadline, so no spam.",
  "• Ask me things right here: *@Jarvis what's due for me this week* / *what's overdue for AnhTuan*",
  "• Update Asana from chat: *@Jarvis mark <task> complete* / *move <task> to Friday* / *reassign it to Kyle* / *create a task for...*  (I always show the change and ask before saving)",
  "• Send me one message - even just *@Jarvis hi* - so future alerts can @mention you directly instead of just showing your name.",
  "",
];

export function buildAlertMessage(
  fresh: DueTask[],
  mentionByEmail: Map<string, string>,
  opts: { includeGuide?: boolean } = {}
): { text: string; shown: DueTask[] } {
  const lines: string[] = ["*Jarvis - upcoming Asana tickets*"];
  if (opts.includeGuide) lines.push(...GUIDE_LINES);
  let total = lines.reduce((n, l) => n + l.length + 1, 0);
  const shown: DueTask[] = [];
  let stopped = false;

  for (const s of SECTIONS) {
    if (stopped || shown.length >= MAX_LINES) break;
    const group = fresh.filter((t) => t.kind === s.kind);
    if (group.length === 0) continue;

    // A header only goes in if at least one of its task lines fits under it.
    const header = `*${s.title} (${group.length})*`;
    const pendingLines: string[] = [];
    const pendingTasks: DueTask[] = [];
    let pendingTotal = header.length + 1;
    for (const t of group) {
      if (shown.length + pendingTasks.length >= MAX_LINES) break;
      const email = t.assignee?.email?.toLowerCase();
      const line = taskLine(t, email ? mentionByEmail.get(email) ?? null : null);
      if (total + pendingTotal + line.length + 1 > CHAR_BUDGET) {
        stopped = true;
        break;
      }
      pendingLines.push(line);
      pendingTasks.push(t);
      pendingTotal += line.length + 1;
    }
    if (pendingTasks.length === 0) {
      stopped = true;
      break;
    }
    lines.push(header, ...pendingLines);
    total += pendingTotal;
    shown.push(...pendingTasks);
  }

  if (fresh.length > shown.length) {
    lines.push(`_...and ${fresh.length - shown.length} more - they'll follow in later runs; ask Jarvis for the full list._`);
  }
  return { text: lines.join("\n"), shown };
}
