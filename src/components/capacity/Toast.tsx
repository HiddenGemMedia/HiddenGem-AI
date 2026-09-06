"use client";

import { useEffect, useRef, useState } from "react";
import s from "@/app/capacity/capacity.module.css";

// The mockup's toast (toast(), 2600ms), as a hook and the element it lights.
//
// Lifted out of SelfReport.tsx on 6 Sep 2026, the day the comment composer
// needed the same thing. Two copies of a timer that has to clear itself on
// unmount is one copy too many, and the element has to be identical in both
// places or the two confirmations on one page would look like two features.
//
// The element is the mockup's own: .toast, .on to show it, role="status" and
// aria-live so what lands in it is announced. It is ALWAYS in the DOM, because
// a live region has to exist before its message arrives; one created with the
// message already in it is not announced. position: fixed puts it in the same
// place wherever it is rendered, which is why each caller can own one and
// nothing has to hoist it to the page.

export const TOAST_MS = 2600;

export type ToastState = {
  /** What is showing, or null between toasts. */
  message: string | null;
  /** Show this for TOAST_MS, replacing whatever is up. */
  show: (message: string) => void;
};

export function useToast(): ToastState {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A timer that outlives the component would set state on nothing; clear it.
  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  function show(next: string) {
    setMessage(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), TOAST_MS);
  }

  return { message, show };
}

export function Toast({ message }: { message: string | null }) {
  return (
    <div className={message ? `${s.toast} ${s.on}` : s.toast} role="status" aria-live="polite">
      {message ?? ""}
    </div>
  );
}
