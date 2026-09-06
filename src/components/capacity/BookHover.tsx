"use client";

import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import s from "@/app/capacity/capacity.module.css";

// The one thing in the client book that needs a browser: pointing at a segment
// of the composition strip lights its row in the table underneath, and pointing
// at a row lights its segment. The mockup wires this in renderClients with a
// mouseenter / mouseleave pair on every segment and every row; here the rows are
// server-rendered <Link>s and the segments are server-rendered <i>s, so instead
// of a listener per element this wrapper listens once and reads the shared
// data-i off whatever the pointer is over. ClientBook stays a server component
// and this file is the only client bundle the book ships.
//
// pointerover / pointerout rather than pointerenter / pointerleave, because
// enter and leave do not bubble and so cannot be delegated from a parent; over
// and out do, and comparing the data-i under the pointer with the one already
// lit makes the noisier events harmless - crossing from a row's name to its
// weight cell reads the same key and changes nothing.
//
// The highlight is a class toggled on the live DOM, not React state: the
// children are the server's markup and re-rendering forty rows to change one
// background would be the expensive way to do what classList does for free.
// The class comes from the module so it survives CSS Modules' renaming.
export default function BookHover({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const lit = useRef<string | null>(null);

  function paint(next: string | null): void {
    if (next === lit.current) return;
    const root = box.current;
    if (!root) return;
    if (lit.current !== null) {
      root.querySelectorAll(`[data-i="${lit.current}"]`).forEach((el) => el.classList.remove(s.hl));
    }
    if (next !== null) {
      root.querySelectorAll(`[data-i="${next}"]`).forEach((el) => el.classList.add(s.hl));
    }
    lit.current = next;
  }

  // The key is only ever a counted-row index, so anything that is not a run of
  // digits is refused rather than interpolated into a selector.
  function keyOf(target: EventTarget | null): string | null {
    if (!(target instanceof Element)) return null;
    const hit = target.closest("[data-i]");
    if (!hit || !box.current || !box.current.contains(hit)) return null;
    const key = hit.getAttribute("data-i");
    return key !== null && /^\d+$/.test(key) ? key : null;
  }

  return (
    <div
      ref={box}
      onPointerOver={(e: ReactPointerEvent<HTMLDivElement>) => paint(keyOf(e.target))}
      onPointerOut={(e: ReactPointerEvent<HTMLDivElement>) => paint(keyOf(e.relatedTarget))}
      onPointerLeave={() => paint(null)}
    >
      {children}
    </div>
  );
}
