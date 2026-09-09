// Proof of the three things that make a reply to Jarvis's own DM work:
// the conversation key both sides use, the history window that no longer
// discards what Jarvis said first, and the attribution every Asana comment
// carries. Pure: no network, no clock, no database.
//
//   npx tsx scripts/jarvis-dm-memory-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE.
//
// WHY THESE THREE. On 8 Sep 2026 Jarvis sent its first real quiet-ticket DM and
// Leshan asked what happens if he replies. The answer was: nothing useful. The
// message was posted straight to Google by a cron, so it never entered the
// conversation the webhook reads, and even once filed it would have been thrown
// away, because the window builder dropped every leading assistant turn. A
// reply of "the first one is waiting on the client" reached an agent with no
// idea it had asked anything. Each assertion below pins one link in that chain.

import { chatSessionKey, chatSessionTitle } from "../src/lib/ops-agent/session-schema";
import { openWindowOnUserTurn, WINDOW_OPENER } from "../src/lib/ops-agent/agent";
import { attributeComment } from "../src/lib/ops-agent/tools/asana";

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push(name);
    console.error(`FAIL  ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

// ── The key: one conversation, reached from both sides ────────────────────
const SPACE = "spaces/AAAABHEuUg8";
check(
  "the key is the format the webhook has always written",
  chatSessionKey(SPACE, "leshan@hiddengem.media") === "gchat:spaces/AAAABHEuUg8:leshan@hiddengem.media",
  chatSessionKey(SPACE, "leshan@hiddengem.media")
);
check(
  "a capitalised address resolves to the same conversation, not a second one",
  chatSessionKey(SPACE, "Leshan@HiddenGem.media") === chatSessionKey(SPACE, "leshan@hiddengem.media")
);
check("surrounding space does not open a new conversation", chatSessionKey(SPACE, "  kyle@hiddengem.media ") === "gchat:spaces/AAAABHEuUg8:kyle@hiddengem.media");
check("two people in one space keep separate conversations", chatSessionKey(SPACE, "a@x.com") !== chatSessionKey(SPACE, "b@x.com"));
check("one person in two spaces keeps separate conversations", chatSessionKey("spaces/A", "a@x.com") !== chatSessionKey("spaces/B", "a@x.com"));
check("a DM titles itself by space, since it has no display name", chatSessionTitle(SPACE) === "Google Chat - spaces/AAAABHEuUg8");
check("a room uses its display name", chatSessionTitle("spaces/R", "Client Websites") === "Google Chat - Client Websites");
check("an empty display name falls back to the space", chatSessionTitle("spaces/R", "") === "Google Chat - spaces/R");

// ── The window: what Jarvis said first is no longer thrown away ───────────
const nudge = { role: "assistant", content: "*Jarvis - quiet tickets check-in*\n• THE COHOST - due Sep 12" };
const reply = { role: "user", content: "the first one is waiting on the client" };

const fresh = openWindowOnUserTurn([nudge]);
check("a conversation that is only Jarvis's own message survives", fresh.length === 2, `${fresh.length}`);
check("and it opens on a user turn, as the API requires", fresh[0].role === "user");
check("the opener says what the turns after it are", fresh[0].content === WINDOW_OPENER);
check("Jarvis's message is still there, unchanged", fresh[1].content === nudge.content);
check("and still attributed to Jarvis", fresh[1].role === "assistant");

const answered = openWindowOnUserTurn([nudge, reply]);
check("a nudge followed by a reply keeps both", answered.length === 3 && answered[1].content === nudge.content && answered[2].content === reply.content);

const normal = [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }];
check("a window that already opens on a user turn is untouched", openWindowOnUserTurn(normal) === normal);
check("an empty window stays empty", openWindowOnUserTurn([]).length === 0);
const twoFirst = openWindowOnUserTurn([nudge, { role: "assistant", content: "second" }]);
check("several leading Jarvis turns are all kept", twoFirst.length === 3 && twoFirst[2].content === "second");

// ── The attribution: a comment never reads as the token owner's own words ──
const kyle = { name: "Kyle Zinger", email: "kyle@hiddengem.media" };
const c = attributeComment("Waiting on the client, chasing Friday", kyle);
check("the comment opens with who said it", c === "Kyle Zinger, via HiddenGem AI: Waiting on the client, chasing Friday", c);
check("the same words the capacity dashboard uses", c.includes(", via HiddenGem AI: "));
check("a second pass does not stack a second prefix", attributeComment(c, kyle) === c);
check(
  "no display name falls back to the address",
  attributeComment("ok", { email: "kyle@hiddengem.media" }) === "kyle@hiddengem.media, via HiddenGem AI: ok"
);
check("no person at all is still marked as ours, never left bare", attributeComment("ok") === "via HiddenGem AI: ok");
check("an unattributed comment is never posted as typed", attributeComment("Waiting on the client") !== "Waiting on the client");
check("every form is findable by one search", ["a", "b", "c"].every((t) => attributeComment(t, kyle).includes("via HiddenGem AI")));
const multiline = attributeComment("line one\nline two", kyle);
check("a two line status keeps both lines", multiline.endsWith("line one\nline two") && multiline.startsWith("Kyle Zinger, via HiddenGem AI: "));
check("no em or en dashes", !/[\u2013\u2014]/.test(c), "house style");

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) process.exit(1);
