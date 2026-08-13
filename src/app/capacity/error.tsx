"use client"; // Error boundaries must be Client Components

import { useState } from "react";
import s from "./capacity.module.css";

// Error boundary for /capacity and everything nested under it. There is no
// error.tsx anywhere else under src/app, so without this an uncaught throw in
// any capacity view takes the whole render down.
//
// Nothing about the error itself reaches the user: a message thrown in a Server
// Component can carry a table name, a query or an email, and this route is the
// one place where those are colleagues' details. Only the digest is shown - an
// opaque hash Next generates to match the entry in the server logs, which is
// what Next's own default error page prints.
//
// THE DIGEST IS THE POINT OF THIS PAGE, so it is set like it: .saidline, which
// is 14.5px at --ink (#17213c) on --panel, and a Copy button beside it. It used
// to be 11px at slate-400 on white - a computed 2.63:1 against a 4.5:1 floor,
// the smallest and lowest-contrast text on a page whose only instruction is
// "send the reference below to Leshan". An unreadable reference that has to be
// transcribed by hand is a reference that arrives wrong or does not arrive.
//
// error.digest IS OFTEN ABSENT, and the copy has to follow it. Next sets digest
// only for an error thrown while rendering on the server; an error thrown in a
// Client Component arrives with digest undefined, as does essentially every
// error in development. The fleet view that mounts under this boundary is going
// to be a Client Component (hover cards, the Jarvis aside, a toast), so the
// no-digest state is not an edge case here, it is the common one. The reference
// block and the Copy button are both gated on `digest`, so the sentence is too:
// promising a reference that the page then does not render leaves the reader
// with one instruction pointing at nothing. Without a digest the page asks for
// the one thing the reader still has, which is what she was doing.
//
// Every control here is .ctl from the module, which is height:44px, so the one
// button that recovers the page clears the 44px target floor at 320/360/390/768.
// The Tailwind px-4 py-2.5 text-[13px] button it replaces measured 39.5px.
//
// THE .chrome HEADER AND THE .frame WRAPPER ARE LOAD-BEARING, and leaving them
// out is what made this page look broken. .app is `padding: 0 24px 20px` - the
// top is 0 by design, and the whole top inset of the route comes from .chrome's
// `padding: 16px 0 12px` plus its 12px margin-bottom. Rendering .app without a
// .chrome put this card's 16px rounded top corners flush against the top of the
// window while the other three sides kept their gutters: measured panel.top = 0
// at 320/360/390/768/1440 in both themes, against 111 (<=1040) and 91.5
// (desktop) on page.tsx, which does render the header. The two pages that exist
// for the moment something has gone wrong were the two that read as cut off.
// .frame is the second half of it: capacity.module.css's DOM CONTRACT is
// .views > .frame > .panel, and .frame is the grid the panels are sized from,
// so without it the card sat at content height in a viewport-height .views
// instead of filling the frame the way every other capacity panel does.
// The heading is an <h2>, not an <h1>, because .chrome h1 is now the page's
// heading - same shape as page.tsx, which pairs the chrome h1 with an .lede h2.
//
// Next 16.2 passes BOTH `reset` and `unstable_retry` to this component
// (node_modules/next/dist/client/components/error-boundary.js). `reset` only
// clears the boundary's state, so on a force-dynamic route the same server
// render throws straight back; `unstable_retry` refreshes the route first,
// which is what actually recovers. Prefer it, fall back to `reset`.
//
// EVERY .ctl ON THIS ROUTE CARRIES ctlEdge, and that is a contrast fix, not a
// flourish. .ctl paints `background: var(--panel)` inside a .panel that is also
// var(--panel), with --shadow: none, so the ONLY thing separating the button
// from the card is its 1px border - and that border is --hair, which composites
// to 1.38:1 on --panel in light and 1.36:1 in dark. SC 1.4.11 asks 3:1 of the
// visual information needed to identify a control, and here the border is all
// of it: the label is 13.5px --ink-2, the same ink family and near the same
// size as the 14px --ink-2 .psub sentence directly above it, so nothing else
// says "this is a button". On this page that button is the only thing that
// recovers the route; on not-found.tsx it is the only control on the screen.
//
// --edge-2 is the token capacity.module.css already defines for exactly this
// case. Its own header: "--edge draws boundaries that are decoration on a
// control that is already identifiable some other way ... --edge-2 draws the
// boundary or the mark that IS the control, where SC 1.4.11 wants 3:1 against
// the surface behind it with no exemption." That test moved .tickBtn and the
// scrollbar thumb off --edge; it lands the same way here. Measured composited
// against --panel: 3.23:1 light, 3.46:1 dark, against 1.38:1 / 1.36:1 before.
// Both buttons, both themes, at 320 / 390 / 768 / 1440, with and without a
// digest: 32 rows, 0 below 3:1, worst 3.23:1. The 44px target and the 8.06:1
// light / 9.61:1 dark label are unchanged by this.
//
// WHY INLINE AND NOT A CHANGE TO .ctl: `s.ctl` appears in exactly three places
// in the repo - the two buttons below and the one link on not-found.tsx - and
// all three are this same standalone case, a lone control on an otherwise empty
// recovery card. There is no other .ctl to keep in step with, so the override
// is the whole population. If .ctl ever grows a caller inside the chrome, where
// it sits among .seg, .crumb and .live and is identifiable by company, move
// this to the stylesheet as a `.ctl` default rather than copying the object.
//
// It is `borderColor`, not `border`, on purpose: .ctl's `border: 1px solid
// var(--hair)` shorthand keeps its width and style, and .ctl:hover, which sets
// only `background`, is untouched, so hover feedback survives. Setting the
// `border` shorthand inline instead would work today and silently drop the
// width the day .ctl's own width changes.
const ctlEdge: React.CSSProperties = { borderColor: "var(--edge-2)" };

export default function CapacityError({
  error,
  reset,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  unstable_retry?: () => void;
}) {
  const retry = unstable_retry ?? reset;
  const digest = error.digest;
  const [copied, setCopied] = useState(false);

  // navigator.clipboard is absent on http origins and in older WebViews, so the
  // button reports failure rather than silently doing nothing. The digest is
  // still on screen and readable either way - the copy is a convenience, not
  // the only route to it.
  async function copyDigest() {
    if (!digest) return;
    try {
      await navigator.clipboard.writeText(digest);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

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
            <h2 className={s.plede}>Capacity could not load</h2>
            <p className={s.psub}>
              Something went wrong on our side. Nothing you did caused it, and nothing was
              changed.{" "}
              {digest
                ? "Try again, and if it keeps happening send the reference below to Leshan."
                : "Try again, and if it keeps happening tell Leshan what you were doing when it broke. There is no reference to send for this one."}
            </p>

            {digest && (
              <div className={s.barwrap}>
                <span className={s.said}>Reference</span>
                <span className={s.saidline}>{digest}</span>
              </div>
            )}

            <div className={s.selfrow}>
              <button type="button" className={s.ctl} style={ctlEdge} onClick={() => retry()}>
                Try again
              </button>
              {digest && (
                <button type="button" className={s.ctl} style={ctlEdge} onClick={copyDigest}>
                  {copied ? "Reference copied" : "Copy reference"}
                </button>
              )}
            </div>
            <p className={s.attrib} aria-live="polite">
              {copied ? "Reference copied to your clipboard." : " "}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
