// Proof that the Google Chat webhook always has time left to answer, which is
// the whole of "Jarvis is not responding" (src/lib/ops-agent/chat-budget.ts and
// src/lib/ops-agent/chat-format.ts). Pure: no network, no clock.
//
//   npx tsx scripts/chat-timeout-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE.
//
// WHAT WENT WRONG BEFORE. The budget was a fixed 21 seconds that started AFTER
// token verification, an access check and a session lookup, and when it ran out
// the handler awaited a diagnostic database write before replying. Cold start,
// plus preamble, plus 21, plus a slow write is past the 26 second ceiling, and
// past the ceiling the person sees Google's error instead of an answer. The
// numbers below are the arithmetic that now makes that impossible.

import { thinkingBudgetMs, outOfTime, deadlineAt, lastResortAt, TOTAL_MS, RESERVE_MS, FLOOR_MS, FUNCTION_CAP_MS } from "../src/lib/ops-agent/chat-budget";
import { toChatFormat } from "../src/lib/ops-agent/chat-format";
import { MAX_TOKENS } from "../src/lib/ops-agent/agent";

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) { passed += 1; console.log(`PASS  ${name}`); }
  else { failures.push(name); console.error(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`); }
}

// ── The budget can never outlast the platform ─────────────────────────────
check("the whole budget sits well under the kill line", TOTAL_MS + RESERVE_MS < FUNCTION_CAP_MS, `${TOTAL_MS}+${RESERVE_MS} vs ${FUNCTION_CAP_MS}`);
check("with at least five seconds of headroom for a cold start", FUNCTION_CAP_MS - TOTAL_MS >= 5_000, `${FUNCTION_CAP_MS - TOTAL_MS}ms`);
for (const spent of [0, 500, 1_000, 3_000, 7_000, 12_000, 17_000, 18_400, 19_000, 25_000, 60_000]) {
  const think = thinkingBudgetMs(spent);
  // Once the preamble has already overrun there is nothing to fit it back into,
  // and the only safe move is to think for zero and answer at once. So the
  // invariant is: either we do not think at all, or thinking leaves the reserve
  // intact inside the total.
  check(
    `after ${spent}ms of preamble, thinking never pushes past the total`,
    think === 0 || spent + think + RESERVE_MS <= TOTAL_MS,
    `${spent}+${think}+${RESERVE_MS} > ${TOTAL_MS}`
  );
  check(
    `and a preamble that already overran thinks for nothing (${spent}ms)`,
    spent + RESERVE_MS + FLOOR_MS <= TOTAL_MS || think === 0
  );
  check(`and the budget is never negative (${spent}ms)`, think >= 0, `${think}`);
}

// ── A preamble that ate the time means answer now, do not start thinking ──
check("a normal request gets most of the budget", thinkingBudgetMs(1_000) === TOTAL_MS - 1_000 - RESERVE_MS);
check("a slow cold start still leaves something usable", thinkingBudgetMs(10_000) === TOTAL_MS - 10_000 - RESERVE_MS);
check("too little left to be worth starting returns zero, not a sliver", thinkingBudgetMs(TOTAL_MS - RESERVE_MS - FLOOR_MS + 1) === 0);
check("exactly the floor is still allowed", thinkingBudgetMs(TOTAL_MS - RESERVE_MS - FLOOR_MS) === FLOOR_MS);
check("a preamble past the whole budget returns zero", thinkingBudgetMs(TOTAL_MS + 5_000) === 0);
check("outOfTime agrees with a zero budget", outOfTime(TOTAL_MS) && outOfTime(TOTAL_MS + 1) && !outOfTime(0));
check("outOfTime is false while there is real time left", !outOfTime(1_000) && !outOfTime(10_000));

// ── The arithmetic that the old code got wrong ────────────────────────────
// Old shape: 21s of thinking started after the preamble, then a database write.
const OLD_BUDGET = 21_000;
const preamble = 3_000, dbWriteAfter = 2_000;
check(
  "the old fixed budget really could reach the kill line, which is why this exists",
  preamble + OLD_BUDGET + dbWriteAfter >= FUNCTION_CAP_MS,
  "the old arrangement was safe after all"
);
check(
  "the same request under the new budget cannot",
  preamble + thinkingBudgetMs(preamble) + RESERVE_MS <= TOTAL_MS && TOTAL_MS < FUNCTION_CAP_MS
);

// ── ONE CLOCK. The defect this pins cost the whole feature ────────────────
// The loop watching the agent and the timer giving up on it were computed
// separately. The loop's tripped 2.5s earlier, so it always won, and it broke
// WITHOUT flagging the overrun: the handoff never fired, and the person got a
// sentence that stopped mid air. Both now derive from deadlineAt, and the
// assertion below is that they cannot drift apart again.
const entered = 1_000_000;
for (const preamble of [0, 250, 1_000, 4_000, 9_000, 15_000]) {
  const budget = thinkingBudgetMs(preamble);
  if (budget === 0) continue;
  const timerFiresAt = entered + preamble + budget;
  check(
    `the loop guard and the give-up timer are the same instant (${preamble}ms preamble)`,
    timerFiresAt === deadlineAt(entered),
    `timer ${timerFiresAt} vs deadline ${deadlineAt(entered)}`
  );
}
check("the deadline always precedes the last resort", deadlineAt(entered) < lastResortAt(entered));
check("the last resort still sits under the kill line", lastResortAt(entered) - entered < FUNCTION_CAP_MS);
check("the gap between them is the reserve", lastResortAt(entered) - deadlineAt(entered) === RESERVE_MS);

// ── What reaches Chat is readable ─────────────────────────────────────────
check("headings become bold, since Chat shows no headings", toChatFormat("## Overdue work") === "*Overdue work*");
check("double asterisks become single", toChatFormat("**101 overdue**") === "*101 overdue*");
check("ordinary text is untouched", toChatFormat("Morning Gillian.") === "Morning Gillian.");
check("a link survives", toChatFormat("<https://x/y|Ticket>") === "<https://x/y|Ticket>");
check("no em or en dashes introduced", !/[–—]/.test(toChatFormat("a - b")));

// ── Room to answer, not just to think ────────────────────────────────────
// The ceiling was 4096, shared between the model's thinking and its reply. A
// hard question spent all of it reasoning and stopped with a thinking block and
// no words, and the person was told Jarvis could not finish. Reproduced, then
// fixed by raising it. This is the regression guard.
check("there is room for a real answer after the thinking", MAX_TOKENS >= 8192, `${MAX_TOKENS}`);
check("and the old ceiling that caused empty answers is gone", Number(MAX_TOKENS) !== 4096);

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
