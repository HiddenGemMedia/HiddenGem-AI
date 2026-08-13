"use server";

import { revalidatePath } from "next/cache";
// Relative, matching read.ts and model.ts on this route, so the whole write path
// can be driven by a plain `npx tsx` with no bundler and no alias config.
import { getOpsDb } from "../../lib/supabase/ops-service";
// isoWeekStart is the SNAPSHOT WRITER'S OWN function and nyToday is the sweep's
// own clock. Imported rather than reimplemented on purpose: this action's entire
// job is to land on the same week_start the sweep lands on, and two copies of
// that arithmetic is precisely how they drifted apart. See weekToFileAgainst.
import { isoWeekStart } from "../../lib/capacity/snapshot";
import { nyToday } from "../../lib/ops-agent/asana";
import { resolveCapacityViewer } from "./access";
import { displayedWeekStart } from "./read";
// weekForSelfReport is the DECISION, lifted into model.ts where it is pure and
// scripts/capacity-views-proof.ts can drive it. This file keeps the two clocks
// and the database; it no longer keeps the rule.
import { weekForSelfReport, type SelfReportValue } from "./model";

// Her weekly declaration, plan section 5. She answers it; management reads it.
//
// ── THIS RE-CHECKS IDENTITY, AND THE PAGE'S CHECK IS NOT WHY ──────────────
// Plan 8e: "The page gate is not the security boundary on its own. Every API
// route behind it re-checks the same header, because a page check protects the
// render and nothing else." A server action is an ordinary POST to a generated
// endpoint. Anyone who has ever loaded the page has its id and can call it with
// any arguments they like, from any session. So this function trusts nothing the
// caller sends about who they are: the person written to the row is the email
// resolveCapacityViewer proves from the session cookie, and it is not a
// parameter. There is no argument to this function that can name a person.
//
// That is also why management is not allowed to answer on somebody's behalf
// here. The build contract requires the self-report to be a control for her and
// READ-ONLY for management; making the subject a parameter is exactly how that
// requirement gets lost later, so the parameter does not exist.

export type SelfReportResult = { ok: true } | { ok: false; message: string };

const ALLOWED: ReadonlySet<string> = new Set<SelfReportValue>([
  "room",
  "about_right",
  "underwater",
]);

/**
 * The week_start her answer is filed against.
 *
 * ── WHAT WAS WRONG, AND WHY IT WAS INVISIBLE ──────────────────────────────
 * This used to take the Monday of the current UTC week, with a comment claiming
 * "UTC on both sides so a server in a different zone cannot file her answer
 * against a week the snapshot does not have". The other side was never UTC. The
 * sweep computes `today = nyToday(now)` in America/New_York and the snapshot
 * writer keys the week as `isoWeekStart(asOf)` off that NY day.
 *
 * Measured, with the real functions, in scratch/before.ts:
 *
 *   instant                    NY day      old action    sweep
 *   2026-08-16T20:00-04:00     2026-08-16  2026-08-17    2026-08-10   MISMATCH
 *   2026-08-16T23:59-04:00     2026-08-16  2026-08-17    2026-08-10   MISMATCH
 *
 * Sunday 20:00 in New York is already Monday in UTC. An account manager pressing
 * "Underwater" on a Sunday evening - a plausible time for exactly that answer -
 * filed it against a week_start seven days ahead of every snapshot row. The write
 * succeeded, the optimistic UI said "Saved against this week", and the answer was
 * unjoinable in both directions.
 *
 * ── WHY IT ASKS THE READER INSTEAD OF COMPUTING ───────────────────────────
 * Matching timezones is necessary and not sufficient. The page renders
 * latestWeekStart(), which is the newest week that has actually been SWEPT, and
 * that is deliberately not "this calendar week": if the sweep has not run since
 * Monday the page shows last week's figures and dates them. She is answering the
 * question printed on that page, about those figures, so her answer belongs on
 * that week. Computing the current week independently would put her answer on a
 * week the page is not showing every time the sweep runs late - the same
 * disappearing answer, from a different cause.
 *
 * So: the swept week when there is one, and the current New York week when the
 * board is empty. Both derived on the server. Neither is a parameter, because a
 * parameter here is how the "she can only answer for herself" property gets lost.
 *
 * ── AND A FAILED READ IS NOT AN EMPTY BOARD ───────────────────────────────
 * This used to take `string | null` from displayedWeekStart and treat null as
 * "the board is empty", falling back to the current New York week. displayedWeekStart
 * returned that same null for a READ FAILURE, so a transient error - or
 * capacity_person_weeks missing while capacity_self_reports has been pasted,
 * which is an ordinary intermediate state when migrations go in by hand - filed
 * her answer against the current week while the page was rendering an older
 * swept week. loadSelfReports only ever queries the swept week, so the row was
 * unjoinable in both directions and rendered nowhere, and saveSelfReport
 * affirmatively returned { ok: true } while SelfReport.tsx printed "Saved against
 * this week." That is the identical end state as the timezone bug this function
 * exists to fix.
 *
 * The refusal now comes back as a message she can read, and the decision itself
 * is model.ts::weekForSelfReport, which is pure and proved.
 */
async function weekToFileAgainst(): Promise<{ ok: true; week: string } | { ok: false; message: string }> {
  return weekForSelfReport(isoWeekStart(nyToday()), await displayedWeekStart());
}

export async function saveSelfReport(value: string): Promise<SelfReportResult> {
  if (!ALLOWED.has(value)) {
    return { ok: false, message: "That is not one of the three answers." };
  }

  const viewer = await resolveCapacityViewer();
  if (!viewer) {
    // Same failure a signed-out browser gets. No detail about why.
    return { ok: false, message: "Your session has expired. Reload the page and sign in again." };
  }

  // OUTSIDE the try, deliberately. In development displayedWeekStart rethrows a
  // structural fault so the terminal names the missing table, and a throw inside
  // the catch below would be turned into "Not saved. Could not reach the
  // database." - the same swallowing this whole change is about.
  const week = await weekToFileAgainst();
  if (!week.ok) return { ok: false, message: week.message };

  try {
    const db = getOpsDb();
    // NOTE the payload deliberately omits `note` and `unquantified_weight`, which
    // 00088 defines and read.ts reads - unquantified_weight goes straight into
    // computePersonLoad, so blanking it would silently drop the unquantified work
    // she logged the moment she pressed a different button.
    //
    // MEASURED (a local server capturing the real supabase-js request): this call
    // sends POST /rest/v1/capacity_self_reports?on_conflict=week_start,person_email
    // with `Prefer: resolution=merge-duplicates` and a body of exactly four keys -
    // week_start, person_email, value, reported_at. The client does not null-fill
    // the columns it was not given.
    //
    // NOT VERIFIED HERE: that PostgREST's merge therefore leaves the two omitted
    // columns untouched on an existing row. That is server-side behaviour and no
    // PostgREST instance was available in this session. If a later change adds a
    // note field to the UI, confirm that against a real database before trusting
    // it, because the failure would be silent and would only show up as her
    // unquantified work disappearing when she changes her answer.
    const { error } = await db.from("capacity_self_reports").upsert(
      {
        week_start: week.week,
        // access.ts already lowercases the session email, and 00088 CHECKs
        // person_email = lower(person_email), so this is belt to those braces: if
        // access.ts ever stops normalising, the CHECK would start rejecting every
        // write with "the database refused" and nothing would say why.
        person_email: viewer.email.trim().toLowerCase(),
        value,
        reported_at: new Date().toISOString(),
      },
      { onConflict: "week_start,person_email" }
    );
    if (error) {
      // 42P01 is Postgres "undefined_table". It is the expected error on this
      // branch and it is worth saying plainly rather than as "something went
      // wrong": this is an internal ops surface and the person reading it can
      // act on "the table is not there yet".
      const missing =
        error.code === "42P01" || /does not exist|schema cache/i.test(error.message ?? "");
      return {
        ok: false,
        message: missing
          ? "Not saved. The capacity_self_reports table has not been created in this project yet."
          : "Not saved. The database refused the write.",
      };
    }
  } catch {
    return { ok: false, message: "Not saved. Could not reach the database." };
  }

  // WHO ACTUALLY READS THIS ROW: loadSelfReports() in read.ts, on both /capacity
  // and /capacity/[person], for the same week weekToFileAgainst() just wrote.
  //
  // The comment here used to say "the snapshot row the page renders carries
  // self_report, so the next sweep picks this up". Nothing in the sweep has ever
  // read capacity_self_reports, and there is no self_report column on any weekly
  // table - CAPACITY_SCHEMA.md lists it among the fourteen that do not exist. The
  // path is direct: this action writes the table, read.ts selects from it, and
  // revalidating is what makes her own page show the answer on the next render
  // rather than after a cache window.
  revalidatePath("/capacity", "layout");
  return { ok: true };
}
