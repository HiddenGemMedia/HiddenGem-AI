"use client";

import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import s from "@/app/capacity/capacity.module.css";
import { word } from "./model";

// Jarvis, docked in the right-hand column of whichever capacity view is
// showing. The approved mockup's aside anatomy, class for class: .jhead with the
// mark, the name and a status word; .jscope saying whose figures are in play;
// the .jbody thread; the .jchips prompts; and the .jinput form.
//
// ── WHAT THIS COMPONENT KNOWS, AND WHAT IT DOES NOT ────────────────────────
// It knows nothing about capacity. The opening sentence and the chips arrive as
// props, derived on the server from the same rows the page rendered, so the
// first thing Jarvis says can never disagree with the figure beside it. Every
// question goes to /api/v1/capacity/jarvis, which re-establishes who is asking
// from the session, ignores anything in `scope` beyond the kind and the slug,
// and re-reads the data with that viewer's own access. So this file could be
// wrong about who is looking and still not leak: the server does not trust it.
//
// ── NOTHING FROM THE MODEL IS RENDERED AS MARKUP ───────────────────────────
// Replies are text. The one concession is the mockup's own emphasis, <b>, which
// the opening uses for the name to look at first and the model is allowed to
// use for one name or figure. `Rich` below turns exactly that tag into an
// element and leaves every other angle bracket as literal text for React to
// escape, so a reply containing <script> renders the word "script". There is no
// innerHTML anywhere in this file and there must never be one.
//
// ── THE THREAD IS A LIVE LOG ───────────────────────────────────────────────
// role="log" with aria-live="polite" is what the mockup ships, and it is the
// right semantics: new turns are appended, announced when the reader is idle,
// and never interrupt what she is doing. tabIndex 0 lets a keyboard reader
// scroll it. The input stays usable while a question is in flight: a second
// question is a second request, not a blocked one.
//
// ── TWO SHAPES, ONE PANEL (7 Sep 2026) ─────────────────────────────────────
// Leshan opened the board in a 1178px window and found Jarvis pinned half off
// the bottom of the screen with its input out of reach, and "hard to use". The
// overflow itself was the frame's (capacity.module.css, .frame); what this file
// changed is how the panel lives in the space it is given:
//
//   DOCKED (wider than 1040px). The panel is the last thing in the right column
//   and holds at least header, scope, two lines of thread, the chips in one row
//   and the input. A button in its header makes it TALLER: the rail above it
//   steps aside and the thread takes the whole column, and back again. The
//   choice is remembered for the session. The text box grows to four lines,
//   Enter sends, Shift+Enter breaks a line, and "/" from anywhere on the page
//   that is not a text field puts the cursor in it.
//
//   SHEET (1040px and under). On a phone the panel was the last card on a long
//   page, three screens under the numbers it talks about. Now the page carries
//   one fixed "Ask Jarvis" bar above the home indicator, and pressing it slides
//   the same panel up as a sheet: scrim behind, thread scrolling inside, chips
//   and input pinned above the keyboard (the sheet follows the visual viewport,
//   so the keyboard cannot cover the box), Escape or the scrim to close, focus
//   returned to the bar. The page does not scroll while it is open.
//
// The markup is the same aside in both shapes; data-open and data-expanded are
// the only things that differ, and the stylesheet does the rest. Nothing is
// rendered twice and nothing is drawn and then hidden on the server.
//
// ── NO WRITE-BACK ──────────────────────────────────────────────────────────
// Jarvis reads. The mockup's "Draft a reassignment" chip is still here because
// asking is fine; the answer will say, in words, that nothing here writes to
// Asana. That is decided, not drift.

export type JarvisScope =
  /** `count` is how many people are on the board, for the mockup's "Answering
   *  across all six account managers". It is only ever rendered; the route
   *  ignores everything in the scope but the kind. */
  | { kind: "fleet"; count: number }
  | { kind: "person"; slug: string; name: string; ownWeek: boolean };

type Turn = { id: number; role: "me" | "bot" | "deny"; text: string };

/** What the panel says when the route did not give it an answer to show. The
 *  figures on the page came from the database, not from Jarvis, so the failure
 *  says so rather than letting a silent panel imply the numbers are in doubt. */
const FAILED = "Jarvis could not answer just now. The figures on this page are unaffected; ask again in a moment.";

/** The docked panel's taller/shorter choice, kept for the tab's lifetime.
 *
 *  Read through useSyncExternalStore rather than an effect that sets state: the
 *  server snapshot is always "short", so the markup the browser hydrates is the
 *  markup it received, and React applies the remembered choice in the same pass
 *  it finishes hydrating, with no second render scheduled from inside an effect. */
const EXPANDED_KEY = "capacity.jarvis.expanded";
const expandedListeners = new Set<() => void>();
function readExpanded(): boolean {
  try {
    return sessionStorage.getItem(EXPANDED_KEY) === "1";
  } catch {
    return false; // private mode, blocked storage: the panel simply starts short
  }
}
function writeExpanded(next: boolean): void {
  try {
    sessionStorage.setItem(EXPANDED_KEY, next ? "1" : "0");
  } catch {
    /* not remembered; the listeners still re-read, and get the old value */
  }
  expandedListeners.forEach((l) => l());
}
function subscribeExpanded(listener: () => void): () => void {
  expandedListeners.add(listener);
  return () => expandedListeners.delete(listener);
}

/** The box grows with the question up to this many lines, then scrolls. */
const MAX_LINES = 4;
const LINE_PX = 20;

/** Text with a strict allowlist of one tag. Anything that is not exactly
 *  <b>...</b> is rendered as the characters it is made of. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(<b>[\s\S]*?<\/b>)/g);
  return (
    <>
      {parts.map((part, i) => {
        const m = /^<b>([\s\S]*?)<\/b>$/.exec(part);
        return m ? <b key={i}>{m[1]}</b> : <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

/** True when a key press landed in something that takes text, so a shortcut
 *  must leave it alone. */
function inTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !== null;
}

export default function JarvisPanel({
  scope,
  opening,
  chips,
}: {
  scope: JarvisScope;
  /** The first thing Jarvis says, derived on the server from the page's own rows. */
  opening: string;
  /** The prompts under the thread, in the mockup's words for this scope. */
  chips: string[];
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(0);
  // Closed on the server and on the first client render, so the markup the
  // browser receives is the markup it hydrates. `expanded` comes from the
  // session store above, "short" on the server.
  const [open, setOpen] = useState(false);
  const expanded = useSyncExternalStore(subscribeExpanded, readExpanded, () => false);
  const nextId = useRef(1);
  const threadRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const inputId = useId();

  // The mockup scrolls the thread to its newest line on every append; the
  // thinking indicator counts as a line.
  useEffect(() => {
    const t = threadRef.current;
    if (t) t.scrollTop = t.scrollHeight;
  }, [turns, pending]);

  // "/" puts the cursor in the box from anywhere on the page that is not already
  // a text field; Escape leaves the box, or closes the sheet when it is up.
  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/" && !inTextField(e.target)) {
        e.preventDefault();
        // On a phone the box lives in the sheet, so the shortcut opens it.
        setOpen(true);
        requestAnimationFrame(() => boxRef.current?.focus());
      } else if (e.key === "Escape") {
        if (open) {
          e.preventDefault();
          close();
        } else if (document.activeElement === boxRef.current) {
          boxRef.current?.blur();
        }
      } else if (e.key === "Tab" && open && asideRef.current) {
        // The sheet is modal: Tab cycles inside it rather than wandering behind
        // the scrim to controls a reader cannot see.
        const focusable = Array.from(
          asideRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), textarea, input, [href], [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || !asideRef.current.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !asideRef.current.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // While the sheet is up: the page behind it does not scroll, and the sheet's
  // height follows the VISUAL viewport, so an open keyboard shrinks the sheet
  // rather than covering its input. Both undone on close or unmount.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
    const vv = window.visualViewport;
    const follow = () => {
      root.style.setProperty("--vvh", `${Math.round(vv ? vv.height : window.innerHeight)}px`);
    };
    follow();
    vv?.addEventListener("resize", follow);
    window.addEventListener("resize", follow);
    requestAnimationFrame(() => boxRef.current?.focus());
    return () => {
      root.style.overflow = previousOverflow;
      root.style.removeProperty("--vvh");
      vv?.removeEventListener("resize", follow);
      window.removeEventListener("resize", follow);
    };
  }, [open]);

  function close() {
    setOpen(false);
    // Back to the control that opened it, so a keyboard reader is not dropped
    // at the top of the page.
    requestAnimationFrame(() => fabRef.current?.focus());
  }

  function toggleExpanded() {
    writeExpanded(!expanded);
  }

  // The mockup's three status words, one per scope, and "Thinking" only while a
  // question is actually out. The scope line follows the mockup's rule as well:
  // an account manager is told her week is the whole of it, and management is
  // told the whole board is in play. On the fleet the board is counted, in
  // words, as the mockup's "across all six account managers"; on a person's
  // page the count is not to hand and the mockup does not print one there.
  const own = scope.kind === "person" && scope.ownWeek;
  const status =
    pending > 0
      ? "Thinking"
      : scope.kind === "fleet"
        ? "Reading this week"
        : own
          ? "Reading your week"
          : `Reading ${scope.name}'s week`;
  const scopeLine = own
    ? "Answering about your week only"
    : scope.kind === "fleet"
      ? scope.count === 1
        ? "Answering about the one account manager on the board"
        : `Answering across all ${word(scope.count)} account managers`
      : "Answering across all account managers";

  function push(role: Turn["role"], text: string) {
    setTurns((prev) => [...prev, { id: nextId.current++, role, text }]);
  }

  async function ask(question: string) {
    const q = question.trim();
    if (!q) return;
    push("me", q);
    setPending((n) => n + 1);
    try {
      const res = await fetch("/api/v1/capacity/jarvis", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        // Only the kind and the slug. The server re-derives the name and whose
        // week it is from the session, so there is nothing else worth sending.
        body: JSON.stringify({
          question: q,
          scope: scope.kind === "fleet" ? { kind: "fleet" } : { kind: "person", slug: scope.slug },
        }),
      });
      let body: { reply?: unknown; kind?: unknown } | null = null;
      try {
        body = (await res.json()) as { reply?: unknown; kind?: unknown };
      } catch {
        body = null;
      }
      const reply = typeof body?.reply === "string" && body.reply.trim() ? body.reply : null;
      // A refusal is an answer, styled as the mockup styles one. Anything the
      // route could not answer comes back with a sentence of its own when it
      // has one (a rate limit, a read that failed), and the generic one when
      // it has nothing, which is also what a 404 gets: the panel should never
      // have been on a page whose route answers 404, and alarming about it
      // would only say so twice.
      if (res.ok && reply) push(body?.kind === "deny" ? "deny" : "bot", reply);
      else push("bot", reply ?? FAILED);
    } catch {
      push("bot", FAILED);
    } finally {
      setPending((n) => n - 1);
    }
  }

  function send() {
    const q = draft.trim();
    if (!q) return;
    setDraft("");
    const box = boxRef.current;
    if (box) box.style.height = "";
    void ask(q);
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    send();
  }

  // Enter sends, Shift+Enter breaks a line, the way every chat box a reader has
  // used this year behaves. The box grows with the text to MAX_LINES and then
  // scrolls inside itself, so a long question never pushes the send button away.
  function onBoxKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }
  function grow(el: HTMLTextAreaElement) {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_LINES * LINE_PX + 12)}px`;
  }

  const ready = draft.trim().length > 0;

  return (
    <>
      {/* The phone's way in: one bar above the home indicator. Hidden by the
          stylesheet on anything wider than 1040px, where the panel is docked. */}
      <button
        type="button"
        className={s.jfab}
        ref={fabRef}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        Ask Jarvis
      </button>
      <div className={s.jscrim} hidden={!open} onClick={close} aria-hidden="true" />
      <aside
        className={s.jarvis}
        aria-label="Jarvis assistant"
        data-open={open ? "true" : "false"}
        data-expanded={expanded ? "true" : "false"}
        role={open ? "dialog" : undefined}
        aria-modal={open ? true : undefined}
        ref={asideRef}
      >
        <div className={s.jhead}>
          <span className={s.jmark} aria-hidden="true" />
          <b>Jarvis</b>
          <span className={s.st}>
            <i />
            <span>{status}</span>
          </span>
          {/* Docked only. The stylesheet hides it in the sheet. */}
          <button
            type="button"
            className={`${s.jbtn} ${s.jexpand}`}
            onClick={toggleExpanded}
            aria-pressed={expanded}
            aria-label={expanded ? "Make Jarvis shorter" : "Make Jarvis taller"}
            title={expanded ? "Shorter" : "Taller"}
          >
            <span aria-hidden="true">{expanded ? "⤡" : "⤢"}</span>
          </button>
          {/* Sheet only. The stylesheet hides it when docked. */}
          <button type="button" className={`${s.jbtn} ${s.jclose}`} onClick={close} aria-label="Close Jarvis" title="Close">
            <span aria-hidden="true">{"×"}</span>
          </button>
        </div>
        <div className={s.jscope}>{scopeLine}</div>
        <div
          className={s.jbody}
          id="thread"
          role="log"
          aria-live="polite"
          aria-label="Jarvis conversation"
          aria-busy={pending > 0 || undefined}
          tabIndex={0}
          ref={threadRef}
        >
          <div className={s.jmsg}>
            <Rich text={opening} />
          </div>
          {turns.map((t) => (
            <div key={t.id} className={`${s.jm} ${s[t.role]}`}>
              {t.role === "me" ? t.text : <Rich text={t.text} />}
            </div>
          ))}
          {pending > 0 ? (
            <div className={`${s.jm} ${s.bot} ${s.jtyping}`} aria-label="Jarvis is thinking">
              <i />
              <i />
              <i />
            </div>
          ) : null}
        </div>
        <div className={s.jchips}>
          {chips.map((c) => (
            <button key={c} type="button" className={s.jchip} onClick={() => void ask(c)}>
              {c}
            </button>
          ))}
        </div>
        <form className={s.jinput} onSubmit={submit}>
          <label htmlFor={inputId} className={s.sr}>
            Ask Jarvis about capacity
          </label>
          <textarea
            id={inputId}
            ref={boxRef}
            rows={1}
            placeholder="Ask Jarvis"
            autoComplete="off"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              grow(e.target);
            }}
            onKeyDown={onBoxKey}
            aria-keyshortcuts="/"
          />
          <button type="submit" className={s.jsend} aria-label="Send" disabled={!ready}>
            <span aria-hidden="true">{"↑"}</span>
          </button>
        </form>
      </aside>
    </>
  );
}
