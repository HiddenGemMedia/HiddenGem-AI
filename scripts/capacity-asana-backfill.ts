/**
 * CAPACITY HISTORY BACKFILL - reconstructs per-person weekly snapshots from
 * Asana's task history, so ceiling calibration can start now instead of
 * waiting until late September for live sweeps to accrue.
 *
 * Authorized by Leshan, 25 Aug 2026: "turn the ceiling on now, use previous
 * data in Asana if needed for calibration", scoped to "work actually assigned
 * to the AM in Asana". That scoping is what makes this reconstructable at all:
 * an assigned task's created_at / completed_at / due_on are stored by Asana,
 * so "open, dated, overdue at the end of week W" can be recomputed for past
 * weeks. The book-weight proxy cannot be reconstructed and is not attempted.
 *
 * WHAT IT WRITES: capacity_person_weeks rows for Mondays before the first
 * platform-swept week (2026-08-10), source='asana-backfill', upserted on
 * (week_start, person_email). Platform-swept rows are NEVER touched: the
 * script refuses to write any week_start >= FIRST_PLATFORM_WEEK.
 *
 * KNOWN BIASES, disclosed rather than hidden. The reconstruction reads each
 * task's CURRENT assignee and CURRENT due date, because Asana does not expose
 * their history without per-task story fetches:
 *   - a task reassigned since June counts under its new owner for all weeks;
 *   - a due date moved after a task ran late erases that lateness, so
 *     reconstructed overdue shares are a FLOOR, not an exact reading;
 *   - boards archived since June are not enumerated, so their tasks vanish.
 * The dry run measures the total effect of all three by reconstructing the
 * weeks the sweep DID record (2026-08-10 onward) and diffing against the
 * stored truth. Read that diff before trusting --apply.
 *
 *   npx tsx scripts/capacity-asana-backfill.ts            # dry run + accuracy check
 *   npx tsx scripts/capacity-asana-backfill.ts --apply    # write the pre-platform weeks
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

for (const line of readFileSync(".env", "utf8").split("\n")) {
  const t = line.trim();
  if (!t || t.startsWith("#") || !t.includes("=")) continue;
  const i = t.indexOf("=");
  const k = t.slice(0, i).trim();
  if (!process.env[k]) process.env[k] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
}

const APPLY = process.argv.includes("--apply");
const FIRST_PLATFORM_WEEK = "2026-08-10";
// Ten Mondays before the platform record starts: enough to fill the 12-week
// calibration window (10 backfilled + 3 platform, window keeps the newest 12).
const BACKFILL_MONDAYS = [
  "2026-06-01", "2026-06-08", "2026-06-15", "2026-06-22", "2026-06-29",
  "2026-07-06", "2026-07-13", "2026-07-20", "2026-07-27", "2026-08-03",
];
// Also reconstructed, NEVER written: the platform weeks, as the accuracy check.
const VALIDATION_MONDAYS = ["2026-08-10", "2026-08-17"];

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

const ASANA = "https://app.asana.com/api/1.0";
const token = process.env.ASANA_ACCESS_TOKEN;
if (!token) throw new Error("ASANA_ACCESS_TOKEN not set");

let calls = 0;
async function asana(path: string): Promise<{ data?: unknown[]; next_page?: { offset?: string } }> {
  // Modest pacing: ~240 requests/min keeps far inside Asana's limits.
  calls++;
  await new Promise((r) => setTimeout(r, 250));
  const res = await fetch(`${ASANA}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 429) {
    const wait = Number(res.headers.get("Retry-After") ?? 30);
    console.log(`   rate limited, waiting ${wait}s`);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return asana(path);
  }
  if (!res.ok) throw new Error(`Asana ${res.status} on ${path.slice(0, 80)}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as { data?: unknown[]; next_page?: { offset?: string } };
}

async function asanaAll(base: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let offset: string | undefined;
  for (let page = 0; page < 50; page++) {
    const res = await asana(offset ? `${base}&offset=${encodeURIComponent(offset)}` : base);
    out.push(...((res.data ?? []) as Record<string, unknown>[]));
    offset = res.next_page?.offset;
    if (!offset) break;
  }
  return out;
}

/** End-of-week snapshot moment: Sunday 23:59:59 New York time, expressed as a
 *  UTC epoch. The sweep's last run of a week lands Sunday evening ET, so this
 *  is the moment the stored platform rows effectively describe. */
function snapshotEpoch(monday: string): number {
  const sunday = new Date(new Date(`${monday}T00:00:00Z`).getTime() + 6 * 86400000)
    .toISOString().split("T")[0];
  // ET is UTC-4 in summer: Sunday 23:59:59 ET = Monday 03:59:59 UTC.
  return Date.parse(`${sunday}T23:59:59-04:00`);
}
/** The Sunday date string for the overdue comparison: the sweep marks a task
 *  overdue when due_on < today (NY), and on the week's last run today is the
 *  Sunday. Strictly-before, so due-on-Sunday is not overdue. */
function sundayOf(monday: string): string {
  return new Date(new Date(`${monday}T00:00:00Z`).getTime() + 6 * 86400000).toISOString().split("T")[0];
}

type Task = { assignee: string; created: number; completed: number | null; dueOn: string | null };

async function main() {
  console.log(`${APPLY ? "APPLY" : "DRY RUN"} - reconstructing assigned-task weeks from Asana`);

  // Same enumeration the sweep uses: every unarchived project in the workspace.
  const wsRes = await asana("/workspaces?limit=10");
  const ws = String((wsRes.data as Record<string, unknown>[] | undefined)?.[0]?.gid ?? "");
  if (!ws) throw new Error("no Asana workspace visible to this token");
  const projects = await asanaAll(`/workspaces/${ws}/projects?archived=false&opt_fields=name&limit=100`);
  console.log(`projects: ${projects.length}`);

  // Every task open now OR completed since the backfill horizon, with the four
  // fields the reconstruction needs. completed_since returns incomplete tasks
  // plus recently-completed ones in a single query per project.
  const tasks: Task[] = [];
  const seen = new Set<string>();
  let projDone = 0;
  for (const p of projects) {
    const rows = await asanaAll(
      `/projects/${p.gid}/tasks?completed_since=${BACKFILL_MONDAYS[0]}T00:00:00Z` +
        `&opt_fields=assignee.email,created_at,completed_at,due_on&limit=100`
    );
    for (const r of rows) {
      const gid = String(r.gid ?? "");
      if (!gid || seen.has(gid)) continue; // tasks multi-homed across boards count once
      seen.add(gid);
      const email = String((r.assignee as Record<string, unknown> | null)?.email ?? "").toLowerCase();
      if (!email.endsWith("@hiddengem.media")) continue;
      const created = Date.parse(String(r.created_at ?? ""));
      if (!Number.isFinite(created)) continue;
      const completedRaw = r.completed_at ? Date.parse(String(r.completed_at)) : NaN;
      tasks.push({
        assignee: email,
        created,
        completed: Number.isFinite(completedRaw) ? completedRaw : null,
        dueOn: r.due_on ? String(r.due_on) : null,
      });
    }
    projDone++;
    if (projDone % 50 === 0) console.log(`   ${projDone}/${projects.length} projects, ${tasks.length} assigned tasks, ${calls} calls`);
  }
  console.log(`assigned tasks with history: ${tasks.length} (${calls} Asana calls)`);

  // Reconstruct each week: open at snapshot = created before it and not yet
  // completed; overdue = open, dated, and due strictly before the Sunday.
  type WeekRow = { open: number; dated: number; overdue: number };
  const weeks = [...BACKFILL_MONDAYS, ...VALIDATION_MONDAYS];
  const byWeek = new Map<string, Map<string, WeekRow>>();
  for (const monday of weeks) {
    const snap = snapshotEpoch(monday);
    const sunday = sundayOf(monday);
    const people = new Map<string, WeekRow>();
    for (const t of tasks) {
      if (t.created > snap) continue;
      if (t.completed !== null && t.completed <= snap) continue;
      const row = people.get(t.assignee) ?? { open: 0, dated: 0, overdue: 0 };
      row.open++;
      if (t.dueOn) {
        row.dated++;
        if (t.dueOn < sunday) row.overdue++;
      }
      people.set(t.assignee, row);
    }
    byWeek.set(monday, people);
  }

  // ── ACCURACY CHECK: reconstruction vs the sweep's stored truth ─────────────
  console.log("\n=== accuracy check: reconstructed vs platform-swept (per person) ===");
  const { data: stored } = await db
    .from("capacity_person_weeks")
    .select("week_start, person_email, open_tasks, dated_tasks, overdue_tasks")
    .in("week_start", VALIDATION_MONDAYS);
  let comparisons = 0, openErrSum = 0, shareErrSum = 0;
  for (const s of stored ?? []) {
    const rec = byWeek.get(String(s.week_start))?.get(String(s.person_email).toLowerCase());
    if (!rec) { console.log(`  ${s.week_start} ${s.person_email}: NOT RECONSTRUCTED (stored open=${s.open_tasks})`); continue; }
    const sShare = s.dated_tasks ? s.overdue_tasks / s.dated_tasks : 0;
    const rShare = rec.dated ? rec.overdue / rec.dated : 0;
    comparisons++;
    openErrSum += Math.abs(rec.open - Number(s.open_tasks));
    shareErrSum += Math.abs(rShare - sShare);
    console.log(
      `  ${s.week_start} ${String(s.person_email).split("@")[0].padEnd(10)} ` +
        `open ${String(s.open_tasks).padStart(3)} -> ${String(rec.open).padStart(3)}  ` +
        `overdue% ${(sShare * 100).toFixed(0).padStart(3)} -> ${(rShare * 100).toFixed(0).padStart(3)}`
    );
  }
  if (comparisons > 0) {
    console.log(`  mean |open error| ${(openErrSum / comparisons).toFixed(1)} tasks, mean |share error| ${((shareErrSum / comparisons) * 100).toFixed(1)} pts over ${comparisons} person-weeks`);
  }

  // ── the rows that would be written ─────────────────────────────────────────
  console.log("\n=== backfill rows (pre-platform weeks only) ===");
  let written = 0;
  for (const monday of BACKFILL_MONDAYS) {
    if (monday >= FIRST_PLATFORM_WEEK) throw new Error(`refusing to touch platform week ${monday}`);
    const people = byWeek.get(monday)!;
    for (const [email, r] of [...people.entries()].sort()) {
      if (r.open === 0) continue; // a week with no open assigned work is ABSENT, never a zero row
      if (!APPLY) { written++; continue; }
      const { error } = await db.from("capacity_person_weeks").upsert(
        {
          week_start: monday,
          person_email: email,
          person_name: email.split("@")[0],
          person_asana_gid: "",
          open_tasks: r.open,
          dated_tasks: r.dated,
          overdue_tasks: r.overdue,
          unattributed_open_tasks: 0,
          task_type_mix: {},
          // All three estimate fields null TOGETHER: the estimate_stamped check
          // constraint demands it, and it is also the truth - this backfill never
          // read Asana's Estimated time field, so a zero would be a claim.
          estimates_read_at: null,
          estimated_minutes: null,
          estimated_minutes_tasks: null,
          clients_swept: 0,
          clients_on_management_tab: 0,
          clients_off_management_tab: 0,
          sweep_complete: true,
          sweep_projects_seen: projects.length,
          sweep_projects_total: projects.length,
          source: "asana-backfill",
          captured_at: new Date(snapshotEpoch(monday)).toISOString(),
          last_confirmed_at: new Date(snapshotEpoch(monday)).toISOString(),
        },
        { onConflict: "week_start,person_email", ignoreDuplicates: true }
      );
      if (error) throw new Error(`upsert ${monday} ${email}: ${error.message}`);
      written++;
    }
    const count = [...people.values()].filter((r) => r.open > 0).length;
    console.log(`  ${monday}: ${count} people`);
  }
  console.log(`\n${APPLY ? "wrote" : "would write"} ${written} person-week rows`);
  console.log("names/gids on backfilled rows are placeholders; the board renders names from the registry, never from these rows.");
}

main().catch((e) => { console.error(e); process.exit(1); });
