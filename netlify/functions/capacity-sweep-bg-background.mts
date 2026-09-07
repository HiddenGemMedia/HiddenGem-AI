import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import {
  sweepAsanaCapacity,
  rememberDueDates,
  persistSweep,
  recordSweepFailure,
  recordSnapshotFailure,
  loadCapacityInputs,
  buildSnapshotInputFromSweep,
  unmappedProjectClients,
} from "../../src/lib/capacity/asana-sweep";
import { buildSnapshot, persistSnapshot, type SnapshotDb } from "../../src/lib/capacity/snapshot";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// Capacity: the 30-minute Asana sweep worker (PLAN 8a).
//
// Runs as a BACKGROUND function (900s budget) rather than a scheduled one
// (30s budget, per SYNCHRONOUS_FUNCTION_TIMEOUT in @netlify/functions). A full
// sweep measured 14.2s against the live workspace on 13 Aug, which would fit
// inside 30s today and would not fit after one slow Asana morning or one more
// hundred boards. Same stub -> background shape as pms-sync, site-health,
// asana-due-alerts and update-nudges; the scheduled stub is capacity-sweep.mts.
//
// IMPORTS ARE RELATIVE ON PURPOSE. esbuild bundles this file with no tsconfig
// path alias config, so an "@/lib/..." import typechecks locally and throws at
// runtime in production only. Everything reachable from here - asana-sweep.ts
// and ops-agent/asana.ts - is relative all the way down.

function getDb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
    global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) },
  });
}

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  // One id for the run, so a mid-write crash updates this run's ledger row to
  // "failed" rather than leaving a second, older-looking row behind it.
  const startedAt = new Date().toISOString();
  const db = getDb();

  try {
    const result = await sweepAsanaCapacity({ sweepId: startedAt });

    // The sweep reports its own partial states rather than throwing, so a
    // failed slice still writes the rows it did get - with truncated=true on
    // every one of them. Fewer late tasks than exist is the failure PLAN 8a
    // singles out, so this path never silently narrows the picture.
    // `truncated` and `reasons` come back from the WRITER, not from the sweep.
    // The sweep only knows about the failures it experienced; the writer also
    // knows the ones that look like success - a workspace that quietly got
    // smaller, a complete run that returned nothing. Logging result.truncated
    // here would print "healthy" for exactly the runs worth reading about.
    // The first-seen due dates, applied to the tasks and the per-person counts
    // BEFORE anything is written, so the task rows, the load table and the
    // weekly rows below all judge late the same way. A failure here is logged
    // and the run continues on the current-date judgement (see rememberDueDates).
    const memory = await rememberDueDates(db, result);
    if (memory.failed) {
      // NOT A LOG LINE ONLY. The page states the rule it judged by ("judged against
      // the first due date the platform saw"), and a run that could not reach the
      // ledger judged by a weaker one. Marking the run truncated, with the reason in
      // words, is what puts the banner on the page and 'partial' in the ledger, so a
      // reader cannot take the weaker reading for the stated one. PLAN 8a: an
      // incomplete read that looks like good news is the worst thing this system can
      // produce, and "we forgot the dates you moved" is exactly that.
      console.warn(`[capacity-sweep-bg] due-date ledger unavailable, late judged by current dates only: ${memory.failed}`);
      result.truncated = true;
      result.truncationReasons.push(
        `the due-date ledger could not be reached (${memory.failed}), so late work was judged by current due dates only, not the first date seen`
      );
    }

    const persistedSweep = await persistSweep(db, result);

    console.log(
      `[capacity-sweep-bg] ${result.projectsSwept}/${result.projectsTotal} projects, ` +
        `${result.openTasks} open tasks (${result.unassignedTasks} unassigned), ${result.people.length} people, ` +
        `${result.asanaCalls} Asana calls in ${result.durationMs}ms, ` +
        `estimates ${result.assignedWithEstimate}/${result.assignedOpenTasks} assigned ` +
        `(${(result.assignedEstimateCoverage * 100).toFixed(1)}%), pruned ${persistedSweep.deletedStale} stale` +
        (persistedSweep.retainedStale > 0 ? `, kept ${persistedSweep.retainedStale} unconfirmed` : "") +
        (persistedSweep.truncated ? ` | TRUNCATED: ${persistedSweep.reasons.join("; ")}` : "")
    );

    // ── THE WEEKLY HISTORY, WHICH HAD NO CALLER AT ALL BEFORE THIS ──────────────
    //
    // Everything above is CURRENT STATE: overwritten every thirty minutes, pruned,
    // and calibrated against by nothing. Everything below is the week, and it is the
    // only thing that is not recoverable later. PLAN 4f defers calibration by eight
    // weeks on the explicit promise that the history accrues in the meantime, and
    // that promise was not being kept: src/lib/capacity/snapshot.ts was imported by
    // its own proof script and by nothing else, so both weekly tables would have
    // stayed empty for those eight weeks and the deferral would have bought nothing.
    //
    // IT RUNS IN ITS OWN try, AND THAT IS THE POINT. The live rows above are already
    // written and correct. A weekly write that fails must not roll them back, must
    // not stamp the ledger 'failed' when the sweep succeeded, and must not pass
    // silently either. 'partial' with the reason in words is the only true reading.
    let weekly = "";
    try {
      const inputs = await loadCapacityInputs(db);
      const built = buildSnapshot({
        // The writer's verdict, not the sweep's. read.ts turns sweep_complete on
        // the weekly rows into the page's truncation banner, and a week written
        // as complete is written as complete for ever: nothing re-reads a past
        // week. A shrunken workspace has to reach that column as incomplete.
        ...buildSnapshotInputFromSweep(result, inputs, { truncated: persistedSweep.truncated }),
        // Sheet clients plus every Asana project the map does not resolve. PLAN 8c:
        // the client COUNT follows the sheet, the LOAD counts everything with live
        // work, so unmapped project work has to reach the writer with attributes
        // rather than as a bare key.
        clients: [...inputs.clients, ...unmappedProjectClients(result, inputs)],
      });
      // SnapshotDb is the minimum structural surface persistSnapshot uses, declared in
      // snapshot.ts so the pure half stays testable with a fake and no environment.
      // supabase-js satisfies it at runtime and its generic query builder does not
      // line up nominally, which is what this cast is for and all it is for.
      const persisted = await persistSnapshot(built, { db: db as unknown as SnapshotDb });

      // ── EVERY COUNTER THE WRITER PRODUCES IS PRINTED AND STORED ────────────────
      //
      // The counters this replaces - rowsRetracted and rowsRetractionSkipped - were
      // written by persistSnapshot and read by NOTHING outside its own proof script.
      // A sweep that deleted three client weeks printed the same line as a healthy one,
      // `persisted.errors.length > 0` was false so nothing threw, and capacity_sweeps
      // was stamped 'succeeded'. Deletion is gone; the lesson is that a counter with no
      // reader is not a trace, so both of the new ones reach this line AND the ledger.
      weekly =
        ` | week ${built.weekStart}: ${persisted.rowsWritten}/${persisted.rowsAttempted} client rows, ` +
        `${persisted.personWeeksWritten}/${persisted.personWeeksAttempted} person rows` +
        (persisted.rowsPreserved || persisted.personWeeksPreserved
          ? `, preserved ${persisted.rowsPreserved}+${persisted.personWeeksPreserved} from a complete run`
          : "") +
        // Nothing is deleted, so a stored row this sweep did not re-write stands
        // unconfirmed and the page renders it stale. Normal in small numbers (a client
        // changed hands, a board's work finished); a large number is a loader failure.
        // `null` means the stored week could not be read, which is not the same as zero.
        `, ${persisted.rowsUnconfirmed === null ? "unknown" : persisted.rowsUnconfirmed} unconfirmed` +
        (persisted.rowsAttributeless > 0
          ? ` | ${persisted.rowsAttributeless} ROW(S) CAME BACK WITH NO ATTRIBUTES and were not written over stored ones`
          : "");
      console.log(`[capacity-sweep-bg]${weekly}`);

      // The ledger, so a run that could not refresh part of a week is visible to
      // read.ts's freshness line and to anybody reading capacity_sweeps, not only to
      // whoever scrolls a function log. Its own try: these four columns arrive in
      // migration 00090 and this project pastes migrations by hand, so a deploy that
      // lands first must not turn a good weekly write into a 500.
      try {
        const { error: ledgerErr } = await db
          .from("capacity_sweeps")
          .update({
            snapshot_rows_written: persisted.rowsWritten,
            snapshot_person_weeks_written: persisted.personWeeksWritten,
            snapshot_rows_unconfirmed: persisted.rowsUnconfirmed,
            snapshot_rows_attributeless: persisted.rowsAttributeless,
            // A client key still emitted but stripped of its attributes is the loader
            // failure that used to be invisible, and part of this week could not be
            // refreshed because of it. 'partial' is the true reading and it is what
            // makes read.ts raise the banner. A plain unconfirmed row is NOT partial:
            // that is the ordinary shape of a week nothing deletes from.
            ...(persisted.rowsAttributeless > 0
              ? {
                  status: "partial",
                  truncated: true,
                  truncation_reasons: [
                    ...result.truncationReasons,
                    `${persisted.rowsAttributeless} client row(s) came back with a key and no attributes; the ` +
                      `stored rows were kept and stand unconfirmed`,
                  ],
                }
              : {}),
          })
          .eq("sweep_id", result.sweepId);
        if (ledgerErr) console.error(`[capacity-sweep-bg] could not record the snapshot counters: ${ledgerErr.message}`);
      } catch (counterErr) {
        console.error(`[capacity-sweep-bg] could not record the snapshot counters: ${counterErr}`);
      }

      // ── THE WEEK THIS RUN WROTE, AND THE CLIENTS IT COULD NOT PLACE ────────────
      //
      // Migration 00091, and A SEPARATE UPDATE FROM THE ONE ABOVE ON PURPOSE. A
      // PostgREST update is all or nothing, so naming these four columns in the same
      // statement would mean that a database with 00090 pasted and 00091 not - a state
      // this project is in every time somebody pastes one file and not the next - lost
      // 00090's counters too, and lost them to an error message about a column nobody
      // was asking about. Each migration's columns fail on their own line.
      //
      // The three counts are a fact about a RUN while the page renders a WEEK, so the
      // week goes on the row with them: without it the reader would have to take the
      // newest run, and on Monday at 00:05 the newest run belongs to the new week while
      // the board still renders the old one. built.weekStart, not a clock, because that
      // is the week the rows actually landed in.
      try {
        const { error: outsideErr } = await db
          .from("capacity_sweeps")
          .update({
            week_start: built.weekStart,
            clients_owner_blank: inputs.unassigned.blankOwner,
            clients_owner_unresolved: inputs.unassigned.unresolvedOwner,
            clients_owner_off_board: inputs.unassigned.ownerOffBoard,
          })
          .eq("sweep_id", result.sweepId);
        if (outsideErr) {
          console.error(`[capacity-sweep-bg] could not record the unplaced clients: ${outsideErr.message}`);
        }
      } catch (outsideErr) {
        console.error(`[capacity-sweep-bg] could not record the unplaced clients: ${outsideErr}`);
      }
      // Printed as well as stored. Every counter this cron produces reaches the log
      // line AND the ledger, which is the rule 00090 wrote down after two counters
      // existed that nothing outside a proof script ever read.
      console.log(
        `[capacity-sweep-bg] outside every capacity figure: ` +
          `${inputs.unassigned.blankOwner + inputs.unassigned.unresolvedOwner + inputs.unassigned.ownerOffBoard} ` +
          `client(s) - ${inputs.unassigned.blankOwner} with no account manager, ` +
          `${inputs.unassigned.unresolvedOwner} unresolvable, ` +
          `${inputs.unassigned.ownerOffBoard} whose manager is off the board`
      );

      // Warnings are logged one per line rather than joined. A joined list is one log
      // entry that gets truncated at the console; these are the lines that say a
      // client has no resolvable manager, which is the thing somebody has to fix.
      for (const w of inputs.warnings) console.warn(`[capacity-sweep-bg] input: ${w}`);
      for (const w of built.warnings) console.warn(`[capacity-sweep-bg] snapshot: ${w.kind} x${w.count} - ${w.detail}`);
      if (persisted.errors.length > 0) {
        // A write error here is not a warning. It means a week is missing rows and
        // there is no second chance at that week, so it throws into the catch below
        // and the ledger says partial.
        throw new Error(persisted.errors.join("; "));
      }
    } catch (snapErr) {
      const message = snapErr instanceof Error ? snapErr.message : String(snapErr);
      console.error(`[capacity-sweep-bg] WEEKLY SNAPSHOT FAILED: ${message}`);
      try {
        await recordSnapshotFailure(db, result, message);
      } catch (ledgerErr) {
        console.error(`[capacity-sweep-bg] could not record the snapshot failure either: ${ledgerErr}`);
      }
      return new Response(`live rows written; weekly snapshot failed: ${message}`, { status: 500 });
    }

    return new Response(persistedSweep.truncated ? "OK (partial)" : "OK");
  } catch (err) {
    // A sweep that dies before writing must leave the page saying STALE, never
    // leave yesterday's rows looking current. The ledger row is the thing the
    // header reads, so stamping it failed is the whole job of this catch.
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[capacity-sweep-bg] sweep failed: ${message}`);
    try {
      await recordSweepFailure(db, startedAt, startedAt, message);
    } catch (ledgerErr) {
      console.error(`[capacity-sweep-bg] could not record the failure either: ${ledgerErr}`);
    }
    return new Response(`sweep failed: ${message}`, { status: 500 });
  }
}

export const config: Config = {};
