import Link from "next/link";
import s from "@/app/capacity/capacity.module.css";
import type { CapacityFault } from "./read";

// What /capacity renders in PRODUCTION when the code and the database disagree.
//
// ── WHY THIS IS NOT AwaitingSweep ─────────────────────────────────────────
// It is the whole point of this component. The two states looked identical for
// four rounds and that is how the collision survived: read.ts caught a PostgREST
// 42703 for a column that did not exist, returned null, and the page said
// "awaiting the first sweep". A dashboard that says it is waiting for data, when
// what it is actually doing is failing to read data that is sitting right there,
// is worse than a crash. A crash gets fixed on the day it happens.
//
// So this page states three things AwaitingSweep cannot: which table, which
// error, and what to do. In DEVELOPMENT this component is never reached at all,
// because read.ts rethrows a structural fault and the route's error.tsx renders
// the stack. Loud in development, visibly degraded in production, never silently
// empty.
//
// ── THE NESTING IS NOT DECORATION ─────────────────────────────────────────
// .views > .frame > .panel, carried from AwaitingSweep along with the reason.
// The "DOM CONTRACT" block at the head of capacity.module.css states it: at
// <=1040px the module sets .app{height:auto}, so .views (flex:1 1 0;min-height:0)
// resolves to 0px, and a panel hung straight off it collapses to a 34px empty
// pill with its text painting on --bg below the card border.
export default function SchemaFault({ fault }: { fault: CapacityFault }) {
  return (
    <div className={s.app} data-view="fleet" data-role="lead">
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
              <span className={s.said} style={{ color: "var(--crit)" }}>
                This page cannot read its own data
              </span>
              <h2 className={s.lede}>
                {fault.structural
                  ? `The capacity tables do not match what this page expects.`
                  : `The capacity tables could not be read.`}
              </h2>
              <p className={s.sublede}>
                {fault.structural
                  ? `Reading ${fault.table} failed with ${fault.code ?? "no error code"}: ${fault.message}. ` +
                    `Nothing is shown rather than a figure that might be wrong.`
                  : `Reading ${fault.table} failed: ${fault.message}. This is usually temporary. ` +
                    `Reload in a minute.`}
              </p>
            </div>
            <p className={s.attrib}>{fault.fix}</p>
            <div className={s.selfrow}>
              <Link href="/capacity" className={s.ctl} style={{ borderColor: "var(--edge-2)" }}>
                Try again
              </Link>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
