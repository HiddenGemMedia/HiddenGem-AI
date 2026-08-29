// Deadlines for every outbound call to something we do not control.
//
// ── WHY THIS FILE EXISTS ──────────────────────────────────────────────────
// fetch() has no default timeout. Node's, the browser's, and the Edge
// runtime's all wait indefinitely for a server that accepted the connection
// and then said nothing. On a serverless platform that is the worst failure
// shape available: the socket is open, so nothing errors and nothing retries,
// while the function that made the call sits there holding a user's request
// until Netlify kills the whole invocation. The user sees a request that
// eventually dies with no message, and the log shows a timeout on OUR function
// rather than on the provider that actually stalled.
//
// A try/catch does not help. catch handles an ERROR; a hang is the absence of
// one. The only thing that turns a hang into an error is a deadline.
//
// ── THE NUMBERS ───────────────────────────────────────────────────────────
// Each is under the maxDuration of the routes that use it, so the provider
// gives up before the platform does and the caller can say what failed.
export const NET_TIMEOUT = {
  /** Somebody is watching a spinner. Fail fast and say so. */
  interactive: 8_000,
  /** Ordinary server-to-server work: an API read, a token exchange. */
  standard: 15_000,
  /** One page of a large sync, or a document export. Per REQUEST, not per
   *  sync - a paged pull makes many of these and each gets its own deadline. */
  bulk: 30_000,
  /** A SCHEDULED Netlify function awaiting a route that does the real work.
   *  Netlify caps a scheduled function at 30s (SYNCHRONOUS_FUNCTION_TIMEOUT),
   *  so this sits just under it: the function gets to log which call stalled,
   *  instead of the platform killing the invocation with nothing in the log.
   *  Nothing that works today is affected - anything past 30s is already being
   *  killed, it just used to die silently. */
  scheduled: 28_000,
  /** A BACKGROUND function (900s) awaiting a route whose own maxDuration is 60.
   *  Deliberately just OVER the target's limit, so in the normal case the route
   *  returns its own error first and this only catches a genuinely hung socket.
   *  Its job is to stop one stuck tenant from eating the whole job budget and
   *  starving every tenant queued behind it. */
  job: 65_000,
} as const;

/**
 * Adds a deadline to a RequestInit, leaving a caller-supplied signal alone.
 *
 * A caller that already passed its own signal has its own reason for the
 * deadline it chose (or is wiring up cancellation), and silently replacing it
 * would break that. This only fills the gap where there was nothing.
 */
export function withDeadline(init: RequestInit | undefined, ms: number): RequestInit {
  if (init?.signal) return init;
  return { ...(init ?? {}), signal: AbortSignal.timeout(ms) };
}

/**
 * A fetch with a deadline already attached, for libraries that take a custom
 * transport instead of letting us pass an init per call.
 *
 * This is how the Supabase clients get bounded. supabase-js has no timeout of
 * its own, so without this every DB read on the platform - which is nearly
 * every request - could wait forever on a socket that went quiet. It still
 * defers to a caller-supplied signal, so `.abortSignal()` keeps working.
 */
export function deadlineFetch(ms: number): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit) => fetch(input, withDeadline(init, ms));
}
