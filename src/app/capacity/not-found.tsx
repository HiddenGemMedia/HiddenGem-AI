import Link from "next/link";
import s from "./capacity.module.css";

// Rendered whenever notFound() is thrown anywhere under /capacity.
//
// This page is security-relevant and is deliberately content-free. A person who
// does not exist and a person you are not allowed to see must return exactly the
// same thing, or the URL becomes a way to enumerate who works here (plan 8e).
// So it says nothing about why: no name, no "forbidden", no hint that the
// segment was well-formed. Do not add one.
//
// The .chrome header says "Capacity" and nothing else, which is the same thing
// this page already said in its <title> before it rendered a byte of body. It
// carries no fact about the segment that was asked for, so it costs the
// enumeration defence nothing. It is here because .app is
// `padding: 0 24px 20px` - the top inset of every capacity screen comes from
// .chrome's `padding: 16px 0 12px` plus its 12px margin-bottom, and without it
// this card's 16px rounded top corners met the top of the window with zero gap
// while the other three sides kept their gutters. Measured panel.top = 0 at
// 320/360/390/768/1440 in both themes; page.tsx, which renders the header,
// measured 111 (<=1040) and 91.5 (desktop).
//
// .frame is the other half: capacity.module.css's DOM CONTRACT is
// .views > .frame > .panel. .frame is the grid the panels are sized from, and
// hanging the panel straight off .views is the mistake page.tsx documents.
//
// The headline is an <h2> under the chrome's <h1>, which is the shape page.tsx
// uses (chrome h1 "Capacity", then an .lede h2 in the card).
//
// The way back is .ctl from capacity.module.css, which is height:44px. The
// Tailwind px-4 py-2.5 text-[13px] link it replaces measured 39.5px, and on
// this page it is the only tap target there is.
//
// It also carries ctlEdge, for the reason error.tsx sets out at length: .ctl is
// var(--panel) on a .panel that is var(--panel) with --shadow: none, so its
// border is the entire affordance, and --hair composites to 1.38:1 light /
// 1.36:1 dark against a 3:1 floor in SC 1.4.11. --edge-2, the token the module
// reserves for "the boundary that IS the control", measures 3.23:1 light /
// 3.46:1 dark. It matters more here than there: this is the only control on the
// page, the only way back, and there is no second cue anywhere on the card.
// Keep the two files' values identical - if one moves, move both.
const ctlEdge: React.CSSProperties = { borderColor: "var(--edge-2)" };

export default function CapacityNotFound() {
  return (
    <div className={s.app}>
      <header className={s.chrome}>
        <div className={s.titleline}>
          <div>
            <h1>Capacity</h1>
          </div>
        </div>
      </header>
      <div className={s.views}>
        <div className={s.frame}>
          <section className={s.panel}>
            <h2 className={s.plede}>Not found</h2>
            <p className={s.psub}>This page is not available.</p>
            <div className={s.selfrow}>
              <Link href="/capacity" className={s.ctl} style={ctlEdge}>
                Back to capacity
              </Link>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
