"use client";

import { Fragment, useEffect, useId, useRef, useState, type FormEvent } from "react";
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
  const nextId = useRef(1);
  const threadRef = useRef<HTMLDivElement>(null);
  const inputId = useId();

  // The mockup scrolls the thread to its newest line on every append.
  useEffect(() => {
    const t = threadRef.current;
    if (t) t.scrollTop = t.scrollHeight;
  }, [turns]);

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

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = draft.trim();
    if (!q) return;
    setDraft("");
    void ask(q);
  }

  return (
    <aside className={s.jarvis} aria-label="Jarvis assistant">
      <div className={s.jhead}>
        <span className={s.jmark} aria-hidden="true" />
        <b>Jarvis</b>
        <span className={s.st}>
          <i />
          <span>{status}</span>
        </span>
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
        <input
          id={inputId}
          type="text"
          placeholder="Ask Jarvis"
          autoComplete="off"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className={s.jsend} aria-label="Send">
          <span aria-hidden="true">{"↑"}</span>
        </button>
      </form>
    </aside>
  );
}
