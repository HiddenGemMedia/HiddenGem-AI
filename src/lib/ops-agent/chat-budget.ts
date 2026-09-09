// How long the Google Chat webhook may think before it must answer.
//
// ── THE FAILURE THIS EXISTS TO PREVENT ────────────────────────────────────
// "Jarvis is not responding" is what Google shows when our webhook returns
// nothing in time. Netlify kills the invocation at maxDuration, Google gets no
// body, and the person sees an error with no explanation.
//
// The old arrangement invited exactly that. A fixed 21 second budget started
// AFTER the request had already spent time on token verification, an access
// check and a session lookup, and when the budget ran out the handler awaited a
// diagnostic DATABASE WRITE before replying. Cold start, plus preamble, plus 21,
// plus a slow write is over the 26 second ceiling, and everything past the
// ceiling is silence.
//
// So the clock now starts on the FIRST line of the handler and covers
// everything, and the reply is never behind an await that can be slow.
//
// NOTE: relative imports only - shared with Netlify functions.

/** Netlify kills the invocation here (route maxDuration). */
export const FUNCTION_CAP_MS = 26_000;
/**
 * Everything, from entering the handler to handing the response back, fits in
 * this. Six seconds under the ceiling covers a cold start's slow first moments
 * and the response serialisation, neither of which we can measure from inside.
 */
export const TOTAL_MS = 20_000;
/** Kept back so composing and returning the reply is never itself the overrun. */
export const RESERVE_MS = 1_500;
/** Below this there is no point starting to think; answer at once instead. */
export const FLOOR_MS = 2_500;

/**
 * How long the agent may run, given how much of the budget the request has
 * already spent. Never negative, never longer than what is left.
 */
export function thinkingBudgetMs(elapsedMs: number, totalMs: number = TOTAL_MS): number {
  const left = totalMs - elapsedMs - RESERVE_MS;
  return left < FLOOR_MS ? 0 : left;
}

/**
 * True when there is not enough left to be worth STARTING to think. This
 * answers "should I begin", never "should I keep going": a run already under
 * way is governed by the single deadline below, so the two cannot disagree and
 * pre-empt each other.
 */
export const outOfTime = (elapsedMs: number, totalMs: number = TOTAL_MS): boolean =>
  thinkingBudgetMs(elapsedMs, totalMs) === 0;

/**
 * THE deadline: the one instant by which the reply must be on its way. Both the
 * loop that watches the agent and the timer that gives up on it use this, so a
 * turn cannot be cut short by one clock while the other is still waiting.
 */
export const deadlineAt = (enteredAt: number, totalMs: number = TOTAL_MS): number =>
  enteredAt + totalMs - RESERVE_MS;

/** The outer guarantee: something must go back to Google by here, whatever
 *  happened inside, including a preamble that hung before any budget was read. */
export const lastResortAt = (enteredAt: number, totalMs: number = TOTAL_MS): number => enteredAt + totalMs;
