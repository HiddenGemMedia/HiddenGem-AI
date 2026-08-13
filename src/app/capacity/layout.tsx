import type { Metadata } from "next";
import s from "./capacity.module.css";

export const metadata: Metadata = {
  // Root layout's template turns this into "Capacity · HiddenGem AI".
  title: "Capacity",
};

// The frame every capacity view mounts into: the token scope, the skip target,
// the <main> landmark, and nothing else. Route layouts in this codebase stay
// thin (see agents/layout.tsx) - each view owns its own container, padding and
// chrome, so the fleet view, a person's week and a client drill-down can each
// be laid out on their own terms without fighting a shared wrapper.
//
// .root is the one thing the layout does own. capacity.module.css declares
// every token on .root rather than :root so nothing escapes into the platform,
// and .root also paints --bg over globals.css's three radial washes. Anything
// that needs a token - the page, error.tsx, not-found.tsx, and .skip, which the
// module's own DOM contract puts inside .root - has to sit under this div.
// error.tsx and not-found.tsx are nested inside their segment's layout
// (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/error.md:96),
// so they inherit .root from here and never restate it.
//
// The skip link is .skip from the module, not a Tailwind focus: stack. At the
// module's 14px/1.5 with 11px padding and a 1px border it measures 45px tall,
// clearing the 44px target floor; the Tailwind version it replaces measured
// 39.5px.
export default function CapacityLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={s.root}>
      <a href="#capacity-main" className={s.skip}>
        Skip to capacity
      </a>
      <main id="capacity-main">{children}</main>
    </div>
  );
}
