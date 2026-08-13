import type { CSSProperties } from "react";

// Every pressable card on this route is a <Link>, not a <button>.
//
// The mockup made them buttons because it was a single page with a hash router.
// Here a person's week is a real URL that Dustin will paste into a message
// (plan 8d is explicit: "Look at Nicole's week" should be a link, and a view
// inside a shell cannot be one), so they are anchors. That is also the better
// accessible answer: middle-click, open-in-new-tab, and the browser's own link
// affordances all come free, and none of them exist on a button with an onClick.
//
// The swap costs two UA declarations that the module never had to reset,
// because the module was written against buttons:
//   text-decoration: underline   on the anchor itself
//   color: -webkit-link          which INHERITS into every child that does not
//                                set its own colour
// The second is the one that actually breaks a card. .act h3 and .act .why set
// no colour, so an unreset <Link className={s.act}> renders its heading and its
// reason in browser link blue instead of --ink and --ink-2, and the measured
// contrast of the sheet stops describing the page.
//
// This is applied inline rather than added to capacity.module.css on purpose.
// The sheet cleared a hostile review as it stands and the brief is to consume
// it rather than grow it; two declarations that exist only because of an
// element-type choice made in the view belong with the view. not-found.tsx sets
// the same precedent with its ctlEdge constant.
//
// .cli already gets `color: inherit` from its own rule in the module, so it
// only needs the underline half. Applying both to it is harmless and keeps one
// constant instead of two that can drift apart.
export const cardLink: CSSProperties = { textDecoration: "none", color: "inherit" };
