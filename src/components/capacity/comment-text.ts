// The words a comment carries into Asana, and nothing else. No fetch, no React,
// no imports. It is its own module so scripts/capacity-views-proof.ts can pin
// the attribution rule without a network and scripts/capacity-views-mutants.ts
// can revert it one line at a time.
//
// ── WHY THE AUTHOR IS WRITTEN INTO THE TEXT ───────────────────────────────
// PLAN 11 sets one condition on writing to Asana: attribution. Everything the
// platform sends through the shared ASANA_ACCESS_TOKEN is recorded against
// whoever owns that token, so a comment posted naively would enter a client's
// history under the wrong name. Leshan decided on 6 Sep 2026 to ship comments
// NOW on the shared token, with the author's name written into the comment
// itself, and to accept that Asana's own author column shows the token's owner
// until the per-person Asana OAuth PLAN 11 asks for exists. composeComment is
// that decision as code: every comment this platform posts opens with who wrote
// it and where they wrote it from, so a reader in Asana is misled about
// neither, and a search for "via HiddenGem AI" finds every comment that needs
// re-homing when the real connection lands.
//
// The prefix must never be optional, and it must never be applied from the
// browser alone: the route composes it from the name the SESSION resolved, so
// nothing a request body says can make a comment appear to be somebody else's.

/** Longer than any comment anyone types into a one-row box, and short enough
 *  that the body cannot be used to pad a request. Asana's own limit on a
 *  story's text is far higher; this one is ours. */
export const COMMENT_MAX = 2000;

/**
 * The comment as it will be sent, or null when there is nothing to send.
 *
 * Strings only: a number, an array or an object is not a comment and is refused
 * rather than coerced. Runs of CR and LF become one newline, so a comment typed
 * in two paragraphs still arrives on two lines; every other control character
 * is removed, because none of them is something a person typed on purpose and
 * several (a bare CR, a NUL, a backspace) render as nothing in Asana while
 * still counting toward the length. Too long is refused, not truncated: a
 * comment cut off mid-sentence in a client's thread is worse than one that was
 * never sent, and the box stops at the same figure so the refusal is rare.
 */
export function normaliseComment(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw
    .replace(/[\r\n]+/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "")
    .trim();
  if (!text) return null;
  if (text.length > COMMENT_MAX) return null;
  return text;
}

/** "<name>, via HiddenGem AI". What the composer shows under the box before a
 *  post and what the comment carries after it, from one place so the two can
 *  never differ. */
export function attribution(authorName: string): string {
  return `${authorName}, via HiddenGem AI`;
}

/** The text posted to Asana. See the header for why the author is in it. */
export function composeComment(authorName: string, text: string): string {
  return `${attribution(authorName)}: ${text}`;
}
