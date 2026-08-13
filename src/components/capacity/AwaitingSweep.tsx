import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";

// What /capacity renders when there is nothing true to render.
//
// THIS IS THE STATE THE ROUTE IS IN TODAY, and it is not a placeholder in the
// sense of a thing to be replaced. It is the branch the views fall back to for
// as long as loadFleet() returns null, which covers three real cases: the
// snapshot tables do not exist yet, the sweep has never completed a run, or the
// sweep wrote rows that carry no nameable person. All three have to produce a
// page with no figures on it, because the alternative is a dashboard that
// invents its own numbers, and numbers that disagree with themselves are the one
// failure this thing cannot survive.
//
// ── THE .views > .frame > .panel NESTING IS NOT DECORATION ─────────────────
// Carried over verbatim from the shell this replaces, along with the reason,
// because the bug is easy to reintroduce and it was measured.
// The "DOM CONTRACT" block at the head of capacity.module.css states it: .views
// holds .frame, .frame holds the panels. Skipping .frame and hanging the panel
// straight off .views collapsed the card to a 34px empty pill at 320/360/390/768
// with the label, headline, body and attribution all painting on --bg BELOW it,
// outside the card's border. The chain: at <=1040px the module sets
// .app{height:auto}, so .views, which is flex:1 1 0;min-height:0, resolves to
// 0px, and any child that also carries min-height:0 may then shrink to nothing.
//
// It is .panel and NOT .sky, for two separate reasons and both are needed:
//   - .frame, because it is the element the sheet sizes the panels from.
//   - not .sky, because .sky exists to be a flex column for .cols with
//     min-height:0 so the bars can shrink. There are no bars here, and as a grid
//     item inside .frame its min-height:0 would zero the row outright.
// .frame carries NEITHER .fleet NOR .person: both are three-column grids, which
// would jam this single full-width card into a 232px gutter, and .app[data-view]
// would then hide one of them outright.
export default function AwaitingSweep({
  role,
  heading,
  body,
  backToFleet = false,
}: {
  role: "lead" | "am";
  heading: string;
  body: string;
  /** Offers the way back to the team view. Only ever passed for management. */
  backToFleet?: boolean;
}) {
  return (
    <div className={s.app} data-view={role === "lead" ? "fleet" : "person"} data-role={role}>
      <header className={s.chrome}>
        <div className={s.titleline}>
          <div>
            <h1>Capacity</h1>
            <div className={s.sub}>
              Where each account manager actually is this week, and where we have room.
            </div>
          </div>
        </div>
      </header>
      <div className={s.views}>
        <div className={s.frame}>
          <section className={s.panel}>
            <div className={s.skyhead}>
              <span className={s.said}>Awaiting the first sweep</span>
              <h2 className={s.lede}>{heading}</h2>
              <p className={s.sublede}>{body}</p>
            </div>
            <p className={s.attrib}>
              No figure is being calculated yet, so there is nothing on this page to read as a
              number. It stays this way until a sweep has written a full run.
            </p>
            {backToFleet ? (
              <div className={s.selfrow}>
                <Link href="/capacity" className={s.ctl} style={{ borderColor: "var(--edge-2)" }}>
                  Back to the team view
                </Link>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
