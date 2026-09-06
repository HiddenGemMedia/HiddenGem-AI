"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import s from "@/app/capacity/capacity.module.css";
import { SELF_REPORT_OPTIONS, type SelfReportValue } from "./model";
import { saveSelfReport } from "./self-report-action";

// The self-report as a CONTROL. Plan section 5, and the build contract's done
// list: "The self-report is a control for her and read-only for management."
//
// It is the only interactive element on this route that changes stored state,
// which is why it is the only "use client" component here. Everything else the
// dashboard does is a link or a hover, and both of those are free.
//
// ── optimistic, and honest when it fails ───────────────────────────────────
// Plan 8a rule 3: a write goes out immediately and patches the local row, so
// nobody waits on a round trip to see what they just did. On failure the row
// reverts and SAYS SO.
//
// That last clause is still doing real work. capacity_self_reports now has a
// migration - supabase/migrations/00088_capacity_self_reports.sql - but migrations
// are NOT applied on deploy in this project (the Netlify build is
// `node scripts/build-functions.mjs && next build` and nothing else), and
// CAPACITY_SCHEMA.md records a direct PostgREST probe on 13 Aug 2026 finding no
// capacity_* table in production. Until somebody pastes that file into the SQL
// editor, every press here reverts and prints the reason, and the action names the
// table in the message so the fix is obvious. That is the correct behaviour for a
// control whose store is missing, and it is strictly better than a control that
// appears to work: an account manager who thinks she has told us she is
// underwater, and has not, is worse off than one who can see it did not send.
//
// The other half of that failure was silent and is now closed: the answer used to
// be filed against a UTC week while the sweep keyed its rows to a New York week,
// so a Sunday-evening press was stored successfully against a week_start nobody
// ever queried. See weekToFileAgainst() in self-report-action.ts.
//
// ── success is a toast, failure is a line ─────────────────────────────────
// The approved design answers a press with the toast "Noted, thank you" for
// 2.6 seconds and prints nothing under the buttons. This used to print a
// two-sentence confirmation there instead, which sat under the control for the
// rest of the visit and made the panel the tallest thing in its column. The
// toast is the mockup's own element and timing (toast(), 2600ms), rendered here
// because this is the only client component on the route and position: fixed
// puts it in the same place wherever it lives in the tree. The failure path
// keeps its line, because a revert has to stay on screen for as long as it takes
// to read why.

const TOAST_MS = 2600;

export default function SelfReport({ initial }: { initial: SelfReportValue | null }) {
  const [value, setValue] = useState<SelfReportValue | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A timer that outlives the component would set state on nothing; clear it.
  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  function showToast(message: string) {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }

  function choose(next: SelfReportValue) {
    if (pending) return;
    const previous = value;
    setValue(next); // optimistic
    setError(null);
    startTransition(async () => {
      const res = await saveSelfReport(next);
      if (!res.ok) {
        setValue(previous); // revert
        setError(res.message);
        return;
      }
      showToast("Noted, thank you");
    });
  }

  return (
    <>
      <div className={s.selfq} id="selfq">
        Does this match how your week feels?
      </div>
      <div className={s.selfrow} role="group" aria-labelledby="selfq">
        {SELF_REPORT_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            className={s.selfopt}
            aria-pressed={value === o.value}
            // NOT disabled while the write is in flight. Disabling the button
            // that was just pressed removes the focused element, and the
            // browser drops focus to <body>: a keyboard user loses their place
            // every time they answer. aria-busy says the same thing to assistive
            // tech and the guard at the top of choose() does the rest.
            aria-busy={pending}
            onClick={() => choose(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {/* aria-live so the revert is announced, not just painted. It is the only
          way a keyboard or screen reader user learns the press did not stick.
          Empty when there is nothing wrong: the region has to exist before the
          error arrives or the announcement is lost, so it is always rendered
          and only ever holds the failure. .saidsub goes on only with the text,
          because the class carries a 6px top margin and an empty line wearing
          it would hold the panel open under the buttons for nothing. */}
      <div className={error ? s.saidsub : undefined} role="status" aria-live="polite">
        {error ?? ""}
      </div>
      {/* The mockup's toast, always in the DOM so aria-live can announce what
          lands in it, shown by .on for TOAST_MS after a save that stuck. */}
      <div className={toast ? `${s.toast} ${s.on}` : s.toast} role="status" aria-live="polite">
        {toast ?? ""}
      </div>
    </>
  );
}
