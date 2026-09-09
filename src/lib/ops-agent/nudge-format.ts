// Pure message builder for the quiet-ticket update nudge. The anti-nag caps
// live HERE so they are unit-testable: at most MAX_PER_PERSON tickets per
// assignee, MAX_TOTAL overall, one message, char budget under Chat's 4096.
// `shown` is authoritative for the cooldown ledger - only nudged tasks get a
// cooldown stamp; hidden overflow stays eligible for the next run.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import type { QuietTask } from "./asana";

export const MAX_PER_PERSON = 3;
export const MAX_TOTAL = 12;
export const CHAR_BUDGET = 3800;
const NAME_MAX = 70;

function fmtDue(d: string | null): string {
  if (!d) return "no due date";
  const dt = new Date(`${d}T12:00:00Z`);
  return `due ${dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}

function line(t: QuietTask): string {
  const name = t.name.length > NAME_MAX ? `${t.name.slice(0, NAME_MAX - 1)}…` : t.name;
  const link = t.permalink_url ? `<${t.permalink_url}|${name}>` : name;
  const waiting = t.waitingTag ? " - ⏳ waiting on 3rd party" : "";
  return `• ${link} - ${fmtDue(t.dueDate)}${waiting} - quiet ${t.quietDays}d`;
}

export function buildNudgeMessage(
  tasks: QuietTask[],
  mentionByEmail: Map<string, string>,
  opts: {
    /**
     * Put each person's name (or @mention) above their tickets. True was the
     * shared-room shape, where the name picked a face out of the crowd. In a
     * person's own DM there is exactly one reader, so the worker passes false
     * and the tickets follow the intro directly.
     */
    nameHeader?: boolean;
  } = {}
): { text: string; shown: QuietTask[] } {
  const nameHeader = opts.nameHeader ?? true;
  const byPerson = new Map<string, QuietTask[]>();
  for (const t of tasks) {
    const email = t.assignee?.email?.toLowerCase();
    if (!email) continue;
    (byPerson.get(email) ?? byPerson.set(email, []).get(email)!).push(t);
  }

  const lines: string[] = [
    "*Jarvis - quiet tickets check-in*",
    "_A one-line status on each keeps your AM out of chase mode - reply here or comment on the task._",
  ];
  let total = lines.reduce((n, l) => n + l.length + 1, 0);
  const shown: QuietTask[] = [];
  let hiddenCount = 0;

  for (const [email, personTasks] of byPerson) {
    if (shown.length >= MAX_TOTAL) { hiddenCount += personTasks.length; continue; }
    const take = personTasks.slice(0, Math.min(MAX_PER_PERSON, MAX_TOTAL - shown.length));
    hiddenCount += personTasks.length - take.length;
    const who = mentionByEmail.get(email) ?? `*${take[0].assignee?.name ?? email}*`;
    const block = [...(nameHeader ? [who] : []), ...take.map(line)];
    const blockChars = block.reduce((n, l) => n + l.length + 1, 0);
    if (total + blockChars > CHAR_BUDGET) { hiddenCount += take.length; continue; }
    lines.push(...block);
    total += blockChars;
    shown.push(...take);
  }

  if (hiddenCount > 0) lines.push(`_...and ${hiddenCount} more quiet ticket(s) - ask me for the full list._`);
  return { text: lines.join("\n"), shown };
}
