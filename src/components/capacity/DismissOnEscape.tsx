"use client";

import { useEffect, useRef, useState } from "react";

// WCAG 2.2 SC 1.4.13, "Content on Hover or Focus", the DISMISSIBLE third of it.
//
// The hover card on the skyline satisfied two of that criterion's three parts
// on its own: it is HOVERABLE, because it is a child of the tile and the CSS
// bridges the gap between them, and it is PERSISTENT, because nothing hides it
// while the pointer stays. It was not DISMISSIBLE, and the stylesheet said it
// was - `.col.hushed .colpop` has been sitting in capacity.module.css since the
// mockup with a comment claiming Escape dismissal, and a repo-wide grep found
// NOTHING that ever applied `hushed`. A claimed conformance that no code
// implements is worse than an open gap: it stops anybody looking.
//
// This is the smallest thing that closes it. A client component that renders
// only the wrapper element, so the chart inside it stays a server component and
// nothing about the skyline's rendering moves to the browser. React lets a
// server-rendered tree be passed through `children`, and that is all this does.
//
// ── WHY IT WAKES ON POINTER MOVE ──────────────────────────────────────────
// The criterion asks that the content be dismissible without moving the
// pointer. It does not ask that it stay dismissed forever: once the user moves
// on, hovering a tile again should show its card, or Escape would silently
// break the chart until reload. So the flag clears on the next real pointer
// move or focus change. Both listeners are passive and do nothing but set a
// boolean that is already false, which is a no-op re-render React discards.
//
// ── WHY IT TAKES A ROLE AND A LABEL ───────────────────────────────────────
// The approved mockup marks the skyline's .cols up as role="list" with the label
// "Account managers, load against ceiling", and each tile as a listitem, so a
// screen reader announces one list of six before the first tile rather than six
// unrelated links. This component IS the .cols element, so those two attributes
// have to pass through it; a wrapper that swallowed them would leave every tile
// orphaned from the list it belongs to.
export default function DismissOnEscape({
  className,
  style,
  role,
  "aria-label": ariaLabel,
  children,
}: {
  className?: string;
  style?: React.CSSProperties;
  role?: string;
  "aria-label"?: string;
  children: React.ReactNode;
}) {
  const [hushed, setHushed] = useState(false);
  // Read inside the listeners so they can bail before touching state, keeping
  // the common case (every pointer move on the page) free of re-renders.
  const hushedRef = useRef(false);
  hushedRef.current = hushed;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // "Esc" is the legacy IE/Edge spelling and still worth accepting; it costs
      // one comparison and the alternative is a key that silently does nothing.
      if (e.key !== "Escape" && e.key !== "Esc") return;
      if (hushedRef.current) return;
      setHushed(true);
    };
    const wake = () => {
      if (!hushedRef.current) return;
      setHushed(false);
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointermove", wake, { passive: true });
    document.addEventListener("focusin", wake);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointermove", wake);
      document.removeEventListener("focusin", wake);
    };
  }, []);

  // The attribute is absent rather than "0" when not hushed, so the CSS is a
  // presence check and there is no second state to keep in step.
  return (
    <div
      className={className}
      style={style}
      role={role}
      aria-label={ariaLabel}
      data-hushed={hushed ? "1" : undefined}
    >
      {children}
    </div>
  );
}
