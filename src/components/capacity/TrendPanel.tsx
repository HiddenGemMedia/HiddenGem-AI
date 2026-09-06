import s from "@/app/capacity/capacity.module.css";
import { lowerFirst, pct, trendHeadline, weekOf } from "./model";
import type { LateShareSeries } from "./read";

// Share of dated work running late, week by week.
//
// IT RENDERS ONLY WHEN THERE ARE AT LEAST TWO REAL POINTS. The approved mockup
// draws an eight-point line under the caption "illustrative until snapshots
// run". A caption cannot carry that on a live dashboard: a rising line is a
// finding, people remember the shape long after they have forgotten the small
// grey words beside it, and the shape here would be one somebody drew by hand.
// So until the sweep has stored two weeks this panel says there is no trend
// yet, which is both true and temporary.
//
// The line is intentionally the ONE place the fleet view spends --crit on
// something that is not a person. On an account manager's own page it is drawn
// in --ink-3 instead, per plan 9's "one status signal": her bar already carries
// the verdict and a second red line only says the same bad news twice.
//
// ── "THERE IS NO TREND YET" IS A REASON, AND IT HAS TO BE THE RIGHT ONE ────
// This panel used to take a bare array and print that sentence whenever it held
// fewer than two points. loadLateShareSeries built a fault list, passed it to
// every one of its reads, and then never returned it, so a timeout against
// capacity_person_weeks came back as [] and this panel explained the missing
// chart with "weekly snapshots started with this dashboard" over a database
// holding eight recorded weeks. On /capacity/[person] that read is the only trend
// read on the page, so the failure was completely silent.
//
// The series now carries its own fault and the two states say different things.
// A fault with points on it still draws the line, and says the line may be short.
//
// ── THE HEADING IS READ FROM THE LINE ─────────────────────────────────────
// The mockup's fleet heading is the literal "Slipping is getting worse" over a
// line it drew by hand. Here the line is measured, so unless the caller names
// the panel itself (the person view does: "Nicole, late share by week") the
// heading comes from model.ts::trendHeadline, which reads the first and last
// point and says worse, easing or steady. A fixed heading over a measured line
// is the words arguing with the picture the week the share turns.
//
// ── THE LEFT FOOT IS THE CALLER'S TO CHOOSE, AND THE MOCKUP DRAWS IT TWO WAYS ─
// The fleet trend's foot reads "14%" on the left and "21% now" on the right: the
// first share against the latest, so the eye can take the movement off the two
// numbers without reading the line. The person trend's foot reads "8 weeks ago"
// on the left, because on her page the question is how far back the record
// goes, not what it started at. `leftFoot` picks between them. The weeks figure
// is the number of recorded points, as the mockup's is: eight points say "8
// weeks ago", the week on screen included. This used to count the span between
// the first and last date instead, which put "7 weeks ago" under the mockup's
// eight-point line.

export default function TrendPanel({
  series,
  title,
  accent,
  leftFoot,
}: {
  series: LateShareSeries;
  /** A caller-supplied heading. Omitted on the fleet, where the heading is read
   *  from the series; the person view names the panel after its person. */
  title?: string;
  /** "crit" on the fleet view, "quiet" on a person's own week. */
  accent: "crit" | "quiet";
  /** What the left foot says: the first share ("14%") on the fleet, or how many
   *  recorded weeks the line covers ("8 weeks ago") on a person's page. */
  leftFoot: "firstShare" | "weeksAgo";
}) {
  const points = series.points;
  const heading = title ?? trendHeadline(series);
  if (points.length < 2) {
    return (
      <div className={`${s.panel} ${s.trendbox}`}>
        <div className={s.ph}>
          <h2>{heading}</h2>
        </div>
        {series.fault ? (
          <p className={s.psub}>
            <b>This trend could not be read.</b> Nothing is drawn here, and the reason is not that
            there is no history: the read itself failed. {series.fault}
          </p>
        ) : (
          <p className={s.psub}>
            There is no trend yet. Weekly snapshots started with this dashboard, so the first line
            appears once a second week has been recorded. Nothing is drawn here until then.
          </p>
        )}
      </div>
    );
  }

  const stroke = accent === "crit" ? "var(--crit)" : "var(--ink-3)";
  const first = points[0];
  const last = points[points.length - 1];

  // A scale with a floor, so a team sitting at 3% late all quarter does not get
  // a dramatic mountain range drawn out of rounding noise.
  const peak = Math.max(0.25, ...points.map((p) => p.share));
  const x = (i: number) => (i / (points.length - 1)) * 200;
  const y = (share: number) => 74 - Math.min(1, share / peak) * 66;
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.share).toFixed(1)}`).join(" ");
  const area = `M${line.split(" ").join(" L")} L200,80 L0,80 Z`;
  const gradientId = `capFade-${accent}`;

  return (
    <div className={`${s.panel} ${s.trendbox}`}>
      <div className={s.ph}>
        <h2>{heading}</h2>
        <span className={s.n}>
          {points.length} week{points.length === 1 ? "" : "s"} recorded
          {series.fault ? ", read incomplete" : ""}
        </span>
      </div>
      {/* The line drew and the read still failed, so some weeks are missing from
          it. Said above the picture rather than under it: the shape is what
          people remember and a shape drawn from a partial read is a finding
          nobody made. */}
      {series.fault ? (
        <p className={s.psub}>
          Some weeks could not be read, so this line is shorter than the history behind it.{" "}
          {series.fault}
        </p>
      ) : null}
      <svg
        viewBox="0 0 200 80"
        preserveAspectRatio="none"
        role="img"
        // The weeks in words, through weekOf, as the header and the footer print
        // them: a screen reader given the raw ISO date reads out digits.
        aria-label={`Share of dated work running late moved from ${pct(first.share)} in the ${lowerFirst(weekOf(first.weekStart))} to ${pct(last.share)} in the ${lowerFirst(weekOf(last.weekStart))}, across ${points.length} recorded weeks${series.fault ? ", and some weeks could not be read" : ""}.`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity=".16" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0" />
          </linearGradient>
        </defs>
        {accent === "crit" ? <path d={area} fill={`url(#${gradientId})`} /> : null}
        <polyline
          className={s.trendLine}
          points={line}
          fill="none"
          stroke={stroke}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className={s.trendfoot}>
        {/* Always "weeks": the early return above means there are at least two
            points by the time this renders. */}
        <span>{leftFoot === "firstShare" ? pct(first.share) : `${points.length} weeks ago`}</span>
        <span style={{ color: stroke, fontWeight: 600 }}>{pct(last.share)} now</span>
      </div>
    </div>
  );
}
