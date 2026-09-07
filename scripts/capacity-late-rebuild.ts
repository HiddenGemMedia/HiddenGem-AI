/**
 * CAPACITY LATE REBUILD - fills late_tasks (migration 00097) on every stored week
 * from Asana's own task history, under the rule in src/lib/capacity/lateness.ts,
 * and seeds the first-seen due date ledger from the same history.
 *
 * WHY THIS EXISTS. The weekly rows the ceilings are calibrated from stored one
 * lateness figure, overdue_tasks: tasks due before the capture day, by their current
 * due date, frozen by the last sweep on Sunday night. Measured 6 Sep 2026 that
 * reading was made of unticked Friday routines and of due dates that had been moved
 * (the header of lateness.ts has the numbers). The board now reads late_tasks: due
 * before the Monday of the week and still open, judged by the earliest due date the
 * task ever carried. The sweep writes that column from now on. This script writes it
 * for the weeks that came before, so the calibration window and the trend line do
 * not start again from zero on the day the rule changed.
 *
 * WHAT IT READS FROM ASANA. For every unarchived project: every task open now or
 * completed since the earliest stored week (completed_since), with assignee,
 * created_at, completed_at, due_on and memberships. Then, for every task assigned
 * to a registered person that existed before the last freeze, its stories, keeping
 * only due_date_changed with old_dates/new_dates. That is the exact due-date history
 * Asana holds, so the date a task carried at any past instant is replayed rather
 * than guessed: this is what the June-August backfill could not do, and why its own
 * header calls its overdue shares "a FLOOR".
 *
 * WHAT IT COMPUTES, per stored week W and person P:
 *   open at freeze   created_at <= freeze(W) and (completed_at null or > freeze(W)),
 *                    where freeze(W) is Monday(W+1) 00:00 America/New_York, the
 *                    instant the sweep's last write of the week describes;
 *   judged due date  the earliest due_on the task carried at any instant <= freeze(W)
 *                    (the ledger's "first seen" rule applied to history);
 *   dated            judged due date is not null;
 *   late             judged due date < W (the Monday).
 * late_tasks is written; open_tasks, dated_tasks and overdue_tasks are NOT touched
 * (they are what the sweep measured live, and the reconstruction's own open count is
 * printed beside them as the accuracy check).
 *
 * KNOWN BIASES, disclosed: the CURRENT assignee is used for every week (Asana's
 * assignment history is not read), so a task reassigned since counts under its new
 * owner throughout; boards archived since are not enumerated. Both are the backfill's
 * biases too, and both are visible in the accuracy check.
 *
 * WHAT IT WRITES (only with --apply):
 *   capacity_person_weeks.late_tasks   for every (week, person) row whose late_tasks
 *                                      is null (or every row, with --force);
 *   capacity_client_weeks.late_tasks   for every client row of those weeks whose key
 *                                      the tasks resolve to (resolveClientKey's rule:
 *                                      mapped project first, else asana:<lowest gid>);
 *                                      rows the tasks never reach get 0 when the row
 *                                      says open_tasks = 0 and are otherwise left null
 *                                      and counted;
 *   capacity_task_due_dates             for every task open now: first_due_date set
 *                                      to the earliest date it ever carried when the
 *                                      ledger has none or a later one. Never later.
 *
 *   npx tsx scripts/capacity-late-rebuild.ts            # dry run, prints everything
 *   npx tsx scripts/capacity-late-rebuild.ts --apply    # write
 *   npx tsx scripts/capacity-late-rebuild.ts --apply --force   # rewrite weeks already filled
 *   --save <file>   after reading Asana, write the tasks and their histories to <file>
 *   --load <file>   read them from <file> instead of Asana (a dry run and the apply
 *                   that follows it then work from the same picture, in seconds)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { effectiveDueDate, isLate } from "../src/lib/capacity/lateness";

for (const line of readFileSync(".env", "utf8").split("\n")) {
  const t = line.trim();
  if (!t || t.startsWith("#") || !t.includes("=")) continue;
  const i = t.indexOf("=");
  const k = t.slice(0, i).trim();
  if (!process.env[k]) process.env[k] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
}

const APPLY = process.argv.includes("--apply");
const FORCE = process.argv.includes("--force");
const argAfter = (flag: string): string | null => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const SAVE = argAfter("--save");
const LOAD = argAfter("--load");

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

const ASANA = "https://app.asana.com/api/1.0";
const token = process.env.ASANA_ACCESS_TOKEN;
if (!token) throw new Error("ASANA_ACCESS_TOKEN not set");

// ── Asana, paced ──────────────────────────────────────────────────────────────────
// 150 requests a minute is the documented per-token ceiling for this tier. The bucket
// keeps us under it rather than discovering it through 429s.
const RPM = 140;
const stamps: number[] = [];
async function pace(): Promise<void> {
  for (;;) {
    const cutoff = Date.now() - 60_000;
    while (stamps.length && stamps[0] <= cutoff) stamps.shift();
    if (stamps.length < RPM) {
      stamps.push(Date.now());
      return;
    }
    await new Promise((r) => setTimeout(r, Math.max(50, stamps[0] - cutoff)));
  }
}
let calls = 0;
async function asana(path: string): Promise<{ data?: unknown[]; next_page?: { offset?: string } | null }> {
  for (let attempt = 1; ; attempt++) {
    await pace();
    calls++;
    let res: Response;
    try {
      // Bounded: a connection that neither answers nor drops would otherwise hold a
      // worker for ever, and the run has four.
      res = await fetch(`${ASANA}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      // A dropped connection is retried, with a pause that grows. The first dry run
      // (6 Sep 2026) lost a few dozen story fetches to "fetch failed" while the
      // machine was also running the proof battery, and each loss silently judged
      // that task by its current date, which is the floor this script exists to
      // rise above.
      if (attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      const wait = res.status === 429 ? Number(res.headers.get("Retry-After")) || 10 : 2 * attempt;
      await new Promise((r) => setTimeout(r, Math.min(wait, 60) * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`Asana ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as { data?: unknown[]; next_page?: { offset?: string } | null };
  }
}
async function asanaAll(base: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let offset: string | undefined;
  for (;;) {
    const page = await asana(offset ? `${base}&offset=${encodeURIComponent(offset)}` : base);
    out.push(...((page.data ?? []) as Record<string, unknown>[]));
    offset = page.next_page?.offset;
    if (!offset) break;
  }
  return out;
}

// ── New York instants ─────────────────────────────────────────────────────────────
/** The UTC epoch of `day`T`hh:mm:ss` in America/New_York, DST-correct. */
function nyInstant(day: string, time = "00:00:00"): number {
  // Guess the offset from the zone at UTC noon of that day, then correct once.
  const guess = Date.parse(`${day}T${time}Z`);
  const offsetMinutes = (at: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(at));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    return (asUtc - at) / 60_000; // NY minus UTC, e.g. -240 in summer
  };
  const first = guess - offsetMinutes(guess) * 60_000;
  // A second pass catches an instant that lands on the other side of a DST change.
  return guess - offsetMinutes(first) * 60_000;
}
function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** The instant the stored row for week `monday` describes: the following Monday,
 *  00:00 New York, one millisecond before. */
function freezeOf(monday: string): number {
  return nyInstant(addDaysIso(monday, 7)) - 1;
}

// ── types ─────────────────────────────────────────────────────────────────────────
type DueState = { from: number; due: string | null };
type Task = {
  gid: string;
  assignee: string;
  created: number;
  completed: number | null;
  dueNow: string | null;
  projects: string[];
  /** Due-date history, oldest first. states[0].from is the creation instant. */
  states: DueState[];
};

function isoDay(v: unknown): string | null {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

/** The earliest due date the task carried at any instant <= at. */
function judgedDueAt(t: Task, at: number): string | null {
  let earliest: string | null = null;
  for (const s of t.states) {
    if (s.from > at) break;
    earliest = effectiveDueDate(earliest, s.due);
  }
  return earliest;
}

function resolveClientKey(projectGids: string[], map: Map<string, string>): string | null {
  if (projectGids.length === 0) return null;
  const sorted = [...new Set(projectGids)].sort();
  for (const gid of sorted) {
    const hit = map.get(gid);
    if (hit) return hit;
  }
  return `asana:${sorted[0]}`;
}

async function main() {
  console.log(`${APPLY ? "APPLY" : "DRY RUN"}${FORCE ? " + FORCE" : ""} - rebuilding late_tasks from Asana history`);

  // ── the weeks and the people on record ───────────────────────────────────────
  const { data: weekRows, error: weekErr } = await db
    .from("capacity_person_weeks")
    .select("week_start, person_email, open_tasks, dated_tasks, overdue_tasks, late_tasks, source");
  if (weekErr) throw new Error(`capacity_person_weeks read failed: ${weekErr.message}`);
  const stored = (weekRows ?? []) as Array<{
    week_start: string; person_email: string; open_tasks: number; dated_tasks: number;
    overdue_tasks: number; late_tasks: number | null; source: string;
  }>;
  if (stored.length === 0) throw new Error("no weekly rows on record; nothing to rebuild");
  const weeks = [...new Set(stored.map((r) => r.week_start))].sort();
  // THE PEOPLE ON THE BOARD, by default. The weekly tables also hold rows for
  // registered staff who are not on the capacity board (assistants, engineering,
  // management: eighteen people in all on 6 Sep 2026), written by the backfill and by
  // the first live week before on_capacity_board was set. Nothing calibrates them,
  // nothing draws them, and the sweep writes them no new rows, so their late_tasks
  // stays null and their history reads as unmeasured, which it is. Rebuilding them
  // would triple the Asana calls for figures nobody reads. --everyone includes them.
  const everyone = process.argv.includes("--everyone");
  const { data: boardRows, error: boardErr } = await db
    .from("capacity_people")
    .select("email, on_capacity_board")
    .eq("on_capacity_board", true);
  if (boardErr) throw new Error(`capacity_people read failed: ${boardErr.message}`);
  const onBoard = new Set(((boardRows ?? []) as Array<{ email: string }>).map((r) => r.email.toLowerCase()));
  const people = new Set(
    stored.map((r) => r.person_email.toLowerCase()).filter((e) => everyone || onBoard.has(e))
  );
  const earliest = weeks[0];
  const lastFreeze = freezeOf(weeks[weeks.length - 1]);
  console.log(
    `weeks ${earliest} .. ${weeks[weeks.length - 1]} (${weeks.length}), people ${people.size}` +
      `${everyone ? " (everyone)" : ` on the board (${stored.filter((r) => !people.has(r.person_email.toLowerCase())).length} rows of others left as they are)`}`
  );

  // The SAME key the sweep stores client rows under: loadCapacityInputs
  // (asana-sweep.ts) takes tenant_id when it is set and client_key otherwise. Every
  // production row today carries both, equal; a row with only one of them would
  // still resolve here the way it resolved there.
  const { data: mapRows, error: mapErr } = await db
    .from("capacity_client_map")
    .select("asana_project_gid, tenant_id, client_key");
  if (mapErr) throw new Error(`capacity_client_map read failed: ${mapErr.message}`);
  const projectToClient = new Map<string, string>();
  for (const r of (mapRows ?? []) as Array<{ asana_project_gid: string; tenant_id: string | null; client_key: string | null }>) {
    const key = r.tenant_id ? String(r.tenant_id) : r.client_key ? String(r.client_key) : null;
    if (r.asana_project_gid && key) projectToClient.set(String(r.asana_project_gid), key);
  }

  // ── every task that could have been open in any stored week ──────────────────
  const tasks = new Map<string, Task>();
  let storyFailures = 0;
  if (LOAD) {
    const saved = JSON.parse(readFileSync(LOAD, "utf8")) as { tasks: Task[]; storyFailures?: number };
    for (const t of saved.tasks) tasks.set(t.gid, t);
    storyFailures = saved.storyFailures ?? 0;
    console.log(`loaded ${tasks.size} tasks with histories from ${LOAD} (${storyFailures} story failures recorded at save time)`);
  } else {
    await readAsana();
  }
  const list = [...tasks.values()];
  if (SAVE && !LOAD) {
    writeFileSync(SAVE, JSON.stringify({ tasks: list, storyFailures }));
    console.log(`saved ${list.length} tasks with histories to ${SAVE}`);
  }

  async function readAsana(): Promise<void> {
  const wsRes = await asana("/workspaces?limit=10");
  const ws = String((wsRes.data as Record<string, unknown>[] | undefined)?.[0]?.gid ?? "");
  if (!ws) throw new Error("no Asana workspace visible to this token");
  const projects = await asanaAll(`/workspaces/${ws}/projects?archived=false&opt_fields=name&limit=100`);
  console.log(`projects: ${projects.length}`);

  let projDone = 0;
  for (const p of projects) {
    const rows = await asanaAll(
      `/projects/${p.gid}/tasks?completed_since=${earliest}T00:00:00Z` +
        `&opt_fields=assignee.email,created_at,completed_at,due_on,memberships.project.gid&limit=100`
    );
    for (const r of rows) {
      const gid = String(r.gid ?? "");
      if (!gid) continue;
      const email = String((r.assignee as Record<string, unknown> | null)?.email ?? "").toLowerCase();
      if (!people.has(email)) continue;
      const created = Date.parse(String(r.created_at ?? ""));
      if (!Number.isFinite(created) || created > lastFreeze) continue;
      const completedRaw = r.completed_at ? Date.parse(String(r.completed_at)) : NaN;
      const memberships = Array.isArray(r.memberships) ? (r.memberships as Array<{ project?: { gid?: unknown } }>) : [];
      const projectGids = memberships.map((m) => String(m.project?.gid ?? "")).filter(Boolean);
      const existing = tasks.get(gid);
      if (existing) {
        for (const g of projectGids) if (!existing.projects.includes(g)) existing.projects.push(g);
        if (!existing.projects.includes(String(p.gid))) existing.projects.push(String(p.gid));
        continue;
      }
      tasks.set(gid, {
        gid,
        assignee: email,
        created,
        completed: Number.isFinite(completedRaw) ? completedRaw : null,
        dueNow: isoDay(r.due_on),
        projects: projectGids.length ? projectGids : [String(p.gid)],
        states: [],
      });
    }
    projDone++;
    if (projDone % 50 === 0) console.log(`   ${projDone}/${projects.length} projects, ${tasks.size} tasks of registered people, ${calls} calls`);
  }
  console.log(`tasks of registered people with history in range: ${tasks.size} (${calls} Asana calls)`);

  // ── the due-date history of every one of them ────────────────────────────────
  // stories?opt_fields=old_dates,new_dates gives the exact before and after of each
  // due-date change with its instant. The state before the first change is the
  // first change's old_dates; a task with no change carried its current date from
  // creation. Fetched with four workers under the shared pacer.
  const pending = [...tasks.values()];
  let idx = 0;
  async function worker() {
    while (idx < pending.length) {
      const t = pending[idx++];
      let changes: Array<{ at: number; oldDue: string | null; newDue: string | null }> = [];
      try {
        const stories = await asanaAll(
          `/tasks/${t.gid}/stories?opt_fields=created_at,resource_subtype,old_dates.due_on,new_dates.due_on&limit=100`
        );
        changes = stories
          .filter((s) => s.resource_subtype === "due_date_changed")
          .map((s) => ({
            at: Date.parse(String(s.created_at ?? "")),
            oldDue: isoDay((s.old_dates as Record<string, unknown> | null)?.due_on),
            newDue: isoDay((s.new_dates as Record<string, unknown> | null)?.due_on),
          }))
          .filter((c) => Number.isFinite(c.at))
          .sort((a, b) => a.at - b.at);
      } catch (e) {
        storyFailures++;
        console.warn(`   stories for ${t.gid} failed: ${(e as Error).message}; using its current date throughout`);
      }
      const initial = changes.length ? changes[0].oldDue : t.dueNow;
      t.states = [{ from: t.created, due: initial }, ...changes.map((c) => ({ from: c.at, due: c.newDue }))];
      if ((idx % 250) === 0) console.log(`   histories ${idx}/${pending.length}, ${calls} calls`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  console.log(`histories read (${calls} Asana calls, ${storyFailures} failures)`);
  }

  // ── reconstruct every stored week ────────────────────────────────────────────
  // Per client, BOTH the open count and the late count are kept, so a client whose
  // tasks were all reached and none late is told apart from a client the
  // reconstruction never saw: the first is written 0, the second is left null.
  type PersonRecon = { open: number; dated: number; late: number; byClient: Map<string, { open: number; late: number }> };
  const recon = new Map<string, Map<string, PersonRecon>>(); // week -> email -> figures
  for (const monday of weeks) {
    const freeze = freezeOf(monday);
    const byPerson = new Map<string, PersonRecon>();
    for (const t of list) {
      if (t.created > freeze) continue;
      if (t.completed !== null && t.completed <= freeze) continue;
      const row = byPerson.get(t.assignee) ?? { open: 0, dated: 0, late: 0, byClient: new Map() };
      row.open++;
      const judged = judgedDueAt(t, freeze);
      if (judged !== null) row.dated++;
      // isLate takes the capture day; the freeze is the last instant of the week,
      // so its Sunday is the day, and Monday(W) is its week start.
      const late = isLate(judged, addDaysIso(monday, 6));
      if (late) row.late++;
      const key = resolveClientKey(t.projects, projectToClient);
      if (key) {
        const c = row.byClient.get(key) ?? { open: 0, late: 0 };
        c.open++;
        if (late) c.late++;
        row.byClient.set(key, c);
      }
      byPerson.set(t.assignee, row);
    }
    recon.set(monday, byPerson);
  }

  // ── the person rows: comparison and writes ───────────────────────────────────
  console.log("\n=== person weeks: stored open / reconstructed open | old overdue -> new late (of dated) ===");
  let personWrites = 0;
  let personEligible = 0;
  let personUnreached = 0;
  let skipped = 0;
  let openErr = 0;
  let compared = 0;
  const seedWeeks = new Set<string>();
  for (const r of [...stored].sort((a, b) => a.week_start.localeCompare(b.week_start) || a.person_email.localeCompare(b.person_email))) {
    const email = r.person_email.toLowerCase();
    if (!people.has(email)) continue; // not rebuilt: see the note where `people` is chosen
    // A WEEK THAT HAS NOT ENDED BELONGS TO THE SWEEP. Its row is rewritten every
    // thirty minutes from live tasks, and its freeze is in the future, so a
    // reconstruction of it would be a guess about tasks still moving. The first dry
    // run (7 Sep 2026, 00:20 New York) listed the week that had begun twenty
    // minutes earlier as writable because the pre-deploy sweep had left its
    // late_tasks null; this guard is what stops that.
    if (freezeOf(r.week_start) > Date.now()) {
      console.log(`  ${r.week_start} ${email.split("@")[0].padEnd(10)} [week not ended, the sweep writes it]`);
      continue;
    }
    const rec = recon.get(r.week_start)?.get(email);
    const already = r.late_tasks !== null && r.late_tasks !== undefined;
    const write = !already || FORCE;
    // A WEEK THE RECONSTRUCTION NEVER REACHED IS LEFT NULL, NOT WRITTEN 0. The stored
    // row says she had work; the reconstruction found none of it (boards archived
    // since, tasks reassigned since: the header's own biases). 0 would enter the
    // calibration as a clean week at her full stored load; null reads as
    // unmeasured, which it is. Same rule the client rows follow below.
    if ((rec === undefined || rec.open === 0) && r.open_tasks > 0) {
      console.log(
        `  ${r.week_start} ${email.split("@")[0].padEnd(10)} open ${String(r.open_tasks).padStart(3)}/  0` +
          `  overdue ${String(r.overdue_tasks).padStart(3)} -> late   ? of ${String(r.dated_tasks).padStart(3)}  [not reached, left null]`
      );
      personUnreached++;
      continue;
    }
    const figures = rec ?? { open: 0, dated: 0, late: 0, byClient: new Map() };
    compared++;
    openErr += Math.abs(figures.open - r.open_tasks);
    // late_tasks may not exceed the stored dated_tasks (00097's check). The
    // reconstruction's judged-date rule can count a task dated that the sweep saw
    // undated; the stored denominator wins, and the clamp is reported.
    const late = Math.min(figures.late, r.dated_tasks);
    console.log(
      `  ${r.week_start} ${email.split("@")[0].padEnd(10)} open ${String(r.open_tasks).padStart(3)}/${String(figures.open).padStart(3)}` +
        `  overdue ${String(r.overdue_tasks).padStart(3)} -> late ${String(late).padStart(3)} of ${String(r.dated_tasks).padStart(3)}` +
        `${late !== figures.late ? ` (clamped from ${figures.late})` : ""}${already ? (FORCE ? "  [rewrite]" : "  [already filled, kept]") : ""}${r.source === "asana-backfill" ? "  backfill" : ""}`
    );
    if (!write) {
      skipped++;
      continue;
    }
    seedWeeks.add(r.week_start);
    personEligible++;
    if (!APPLY) continue;
    const { error } = await db
      .from("capacity_person_weeks")
      .update({ late_tasks: late })
      .eq("week_start", r.week_start)
      .eq("person_email", r.person_email);
    if (error) throw new Error(`person week ${r.week_start} ${email}: ${error.message}`);
    personWrites++;
  }
  console.log(
    `  mean |open error| ${(openErr / Math.max(1, compared)).toFixed(1)} tasks over ${compared} person-weeks; ` +
      `${skipped} rows already filled and kept; ${personUnreached} rows not reached and left null`
  );

  // ── the client rows of the weeks being written ───────────────────────────────
  const { data: clientRows, error: clientErr } = await db
    .from("capacity_client_weeks")
    .select("week_start, person_email, client_key, open_tasks, dated_tasks, late_tasks")
    .in("week_start", [...seedWeeks]);
  if (clientErr) throw new Error(`capacity_client_weeks read failed: ${clientErr.message}`);
  let clientWrites = 0;
  let clientUnreached = 0;
  let clientLateDropped = 0;
  for (const c of (clientRows ?? []) as Array<{
    week_start: string; person_email: string; client_key: string; open_tasks: number; dated_tasks: number; late_tasks: number | null;
  }>) {
    if (c.late_tasks !== null && c.late_tasks !== undefined && !FORCE) continue;
    // Client rows of people outside the rebuild's scope are not "unreached", they
    // are out of scope, and they are not counted as anything here.
    if (!people.has(c.person_email.toLowerCase())) continue;
    if (freezeOf(c.week_start) > Date.now()) continue; // the sweep writes the live week
    const rec = recon.get(c.week_start)?.get(c.person_email.toLowerCase());
    const reached = rec?.byClient.get(c.client_key);
    let value: number | null;
    if (reached !== undefined) value = Math.min(reached.late, c.dated_tasks);
    else if (c.open_tasks === 0) value = 0;
    else {
      // The row has work the reconstruction never reached (a task reassigned since,
      // a board since archived). Left null rather than written 0: 0 would be a
      // claim, null is "not measured", and the reader treats null as such. A client
      // whose tasks WERE all reached and none late has an entry above with late 0
      // and is written 0, which is the finding.
      clientUnreached++;
      continue;
    }
    if (reached !== undefined && value !== reached.late) clientLateDropped += reached.late - value;
    if (!APPLY) {
      clientWrites++;
      continue;
    }
    const { error } = await db
      .from("capacity_client_weeks")
      .update({ late_tasks: value })
      .eq("week_start", c.week_start)
      .eq("person_email", c.person_email)
      .eq("client_key", c.client_key);
    if (error) throw new Error(`client week ${c.week_start} ${c.person_email} ${c.client_key}: ${error.message}`);
    clientWrites++;
  }
  console.log(
    `\nclient rows: ${clientWrites} ${APPLY ? "written" : "would be written"}, ${clientUnreached} left null (work the reconstruction never reached)` +
      `${clientLateDropped > 0 ? `, ${clientLateDropped} late counts clamped to the row's dated_tasks` : ""}`
  );

  // ── the ledger: the earliest date every OPEN task ever carried ───────────────
  // Only tasks open now: the ledger describes tasks the sweep still sees. Earlier
  // than what the ledger holds, never later; a row the ledger lacks is inserted with
  // this script named as the sweep that first saw it.
  const openNow = list.filter((t) => t.completed === null);
  const earliestOf = (t: Task) => t.states.reduce<string | null>((e, s) => effectiveDueDate(e, s.due), null);
  const gids = openNow.map((t) => t.gid);
  const existing = new Map<string, string | null>();
  // A ledger that could not be read in full is not seeded at all. Seeding against a
  // partial read would insert rows the sweep already holds (harmless) and, worse,
  // skip every earlier-date correction, then report the seed as done.
  let ledgerReadable = true;
  for (let i = 0; i < gids.length; i += 500) {
    const { data, error } = await db
      .from("capacity_task_due_dates")
      .select("task_gid, first_due_date")
      .in("task_gid", gids.slice(i, i + 500));
    if (error) {
      console.warn(`ledger read failed (${error.message}); is migration 00097 applied? The ledger seed is skipped.`);
      ledgerReadable = false;
      break;
    }
    for (const r of (data ?? []) as Array<{ task_gid: string; first_due_date: string | null }>) existing.set(r.task_gid, r.first_due_date);
  }
  let inserts = 0;
  let earlierUpdates = 0;
  const now = new Date().toISOString();
  const toInsert: Record<string, unknown>[] = [];
  const toUpdate: Array<{ gid: string; first: string }> = [];
  for (const t of ledgerReadable ? openNow : []) {
    const first = earliestOf(t);
    if (!existing.has(t.gid)) {
      toInsert.push({
        task_gid: t.gid, first_due_date: first, first_seen_at: now, first_seen_sweep: "capacity-late-rebuild",
        last_due_date: t.dueNow, last_seen_at: now, moves: 0, moved_later: 0,
      });
    } else {
      const held = existing.get(t.gid) ?? null;
      if (first !== null && (held === null || first < held)) toUpdate.push({ gid: t.gid, first });
    }
  }
  console.log(
    ledgerReadable
      ? `\nledger: ${toInsert.length} tasks to insert, ${toUpdate.length} first dates to move earlier, of ${openNow.length} open tasks`
      : `\nledger: NOT SEEDED (unreadable), ${openNow.length} open tasks untouched`
  );
  if (APPLY && ledgerReadable && (toInsert.length || toUpdate.length)) {
    for (let i = 0; i < toInsert.length; i += 500) {
      const { error } = await db
        .from("capacity_task_due_dates")
        .upsert(toInsert.slice(i, i + 500), { onConflict: "task_gid", ignoreDuplicates: true });
      if (error) throw new Error(`ledger insert: ${error.message}`);
      inserts += Math.min(500, toInsert.length - i);
    }
    for (const u of toUpdate) {
      const { error } = await db.from("capacity_task_due_dates").update({ first_due_date: u.first }).eq("task_gid", u.gid);
      if (error) throw new Error(`ledger update ${u.gid}: ${error.message}`);
      earlierUpdates++;
    }
  }

  console.log(
    `\n${APPLY ? "WROTE" : "WOULD WRITE"}: ${APPLY ? personWrites : personEligible} person weeks (${personUnreached} left null as not reached), ` +
      `${clientWrites} client rows (${clientUnreached} left null), ledger ${
        ledgerReadable ? (APPLY ? `${inserts} inserted / ${earlierUpdates} moved earlier` : `${toInsert.length} / ${toUpdate.length}`) : "not seeded"
      }. ${calls} Asana calls.`
  );
  if (!APPLY) console.log("Dry run. Re-run with --apply to write.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
