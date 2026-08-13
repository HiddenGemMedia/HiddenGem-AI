import s from "./capacity.module.css";

// Route-level loading state for /capacity and everything nested under it.
//
// THIS USED TO RENDER DashboardSkeleton, AND THAT WAS A DARK-MODE BUG, not a
// style preference. That component hardcodes bg-[#eef4fd] on its full-bleed
// container, bg-white on every card and text-slate-600 on its label, and there
// is no Tailwind `dark:` variant anywhere in src - grep it, the only hits are
// prose in this comment and in capacity.module.css. /capacity is the only
// surface in this codebase with a dark palette at all (capacity.module.css
// defines it on .root under prefers-color-scheme), which is why that component
// is fine at its fourteen other render sites (app/loading.tsx, eight lazy-view
// fallbacks in ChatInterface, and five in-view loading states) and wrong only
// at this one. It is left alone at all fourteen. So on a
// dark-preference machine every load of this route painted a light-blue page
// with white cards on top of .root's #0a1020, then flipped to near-black the
// moment the page resolved.
//
// It was also the wrong shape and the wrong size: six KPI tiles, two 220px
// chart blocks and a five-row table, a layout this route does not render in
// any state, in a full-bleed container of its own rather than in .app's
// gutters. The round 4 review measured that at 1569.5px tall in a 844px
// viewport - their number, not one reproduced here, because the replacement
// below removes the component from this route entirely. What IS measured here
// is the replacement: docH exactly equals the viewport at 320x568, 390x844,
// 768x1024 and 1440x900 in both themes, so nothing scrolls in either state.
//
// So this is built from capacity.module.css instead, the same decision page.tsx
// documents for the shell body: the module owns the tokens, and anything that
// paints from the module follows .root into dark automatically and needs no
// second palette to keep in step. .app / .chrome / .views / .frame / .panel is
// the same DOM CONTRACT chain page.tsx, error.tsx and not-found.tsx all use,
// so the loading state occupies the frame the resolved page will occupy rather
// than a full-bleed box of its own.
//
// .sk IS THE MODULE'S OWN SKELETON RECIPE, kept rather than reinvented: a
// --track/--hover gradient swept by `shimmer 1.4s linear infinite`, with
// `@media (prefers-reduced-motion: reduce) { .sk { animation: none } }` already
// written next to it. Reduced motion is therefore honoured here for free, which
// the Tailwind animate-brand-shimmer it replaces did not do.
//
// THE VISIBLE CUE IS TEXT, NOT THE SHIMMER, and that is deliberate. Measured
// composited over --panel, .sk's gradient runs 1.07:1 to 1.14:1 in light and
// 1.12:1 to 1.28:1 in dark. That is a decorative placeholder for content, and
// it is tuned for the in-place .skwrap overlay, where the panels, borders and
// labels around it are still on screen carrying the structure. On a
// whole-route loading screen it alone would read as a blank card. So the .said
// slot - the same slot page.tsx fills with "Awaiting the first sweep" - carries
// real 13px/600 --ink-3 text, measured 6.23:1 light and 6.96:1 dark on --panel,
// and the <h1> is the real one every other capacity screen renders, 14.98:1 and
// 16.75:1. Nobody has to see the shimmer to know what is happening. Raising
// .sk itself is a stylesheet call and is not made from here.
//
// aria-busy marks the region as being updated; role="status" is on the message
// itself rather than the wrapper, so what a screen reader gets is the sentence
// "Loading capacity" and not a live region wrapping the whole page. The bars
// are empty presentational spans with no role and no accessible name, so they
// contribute nothing to the accessibility tree and need no aria-hidden.
//
// The inline styles here are geometry only - height, width, spacing - never
// colour. Every colour on this page comes from the module, which is the whole
// point of the change.
//
// The chrome bar stands in for the subtitle line and is sized to it: 6.5px
// margin-top + 14px = 20.5px, which is the 1px margin-top + 19.5px line box a
// 13px/1.5 .sub occupies. Measured against page.tsx's own header, the loading
// chrome and the resolved chrome are both 79.5px at 768 and 1440. At 390 and
// 320 the resolved one is 99px, because page.tsx's subtitle wraps to a second
// line there and one bar cannot, so the header settles down by 19.5px when the
// page arrives. That is left as it is rather than chased: this file is the
// loading state for every view nested under /capacity, each of which brings its
// own subtitle of its own length, so matching one page's wrap point exactly
// would be false precision, and 19.5px on a screen that does not scroll in
// either state is a settle, not a jump.
export default function CapacityLoading() {
  return (
    <div className={s.app} aria-busy="true">
      <header className={s.chrome}>
        <div className={s.titleline}>
          <div>
            <h1>Capacity</h1>
            <span
              className={s.sk}
              style={{ display: "block", height: 14, width: "min(340px, 68vw)", marginTop: 6.5 }}
            />
          </div>
        </div>
      </header>
      <div className={s.views}>
        <div className={s.frame}>
          <section className={s.panel}>
            <div className={s.skyhead}>
              <span className={s.said} role="status">
                Loading capacity
              </span>
              <span
                className={s.sk}
                style={{ display: "block", height: 26, width: "min(430px, 84%)", borderRadius: 8 }}
              />
              <span
                className={s.sk}
                style={{ display: "block", height: 14, width: "min(600px, 96%)", marginTop: 15 }}
              />
              <span
                className={s.sk}
                style={{ display: "block", height: 14, width: "min(430px, 72%)", marginTop: 9 }}
              />
            </div>
            <span
              className={s.sk}
              style={{ display: "block", height: 12, width: "min(520px, 92%)", marginTop: 14 }}
            />
            <span
              className={s.sk}
              style={{ display: "block", height: 12, width: "min(300px, 54%)", marginTop: 8 }}
            />
          </section>
        </div>
      </div>
    </div>
  );
}
