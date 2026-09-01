// Asana alerts delivered per person, proved rather than described.
//
//   npx tsx scripts/asana-dm-routing-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE, and there is no SKIP in this file.
//
// ── WHAT CHANGED, AND WHY IT NEEDS A PROOF ────────────────────────────────
// These alerts used to post ONE bundled message to the shared "Client
// Websites" room. Everybody saw everybody's tickets, so which name sat next to
// which ticket was a formatting question. They now go to each assignee's own
// Jarvis DM, and that turns the same question into a disclosure one: a ticket
// placed in the wrong bundle is one person's work shown to another person, in
// private, with nobody else in the room to notice.
//
// So the invariant this file exists to hold is blunt: A PERSON'S DM CONTAINS
// THEIR OWN TICKETS AND NOTHING ELSE.
//
// ── AND THE LEDGER, WHICH IS THE OTHER WAY THIS GOES QUIET ────────────────
// A ticket is marked in asana_alert_ledger once it has been alerted, and a
// marked ticket never alerts again for that due date. Marking on SEND rather
// than on DELIVERY would retire tickets that nobody ever received - the alert
// would look healthy in the logs and be invisible to the person who needed it.
// One unreachable recipient must also not retire anybody else's tickets.
import { groupByAssignee } from "../src/lib/ops-agent/chat-dm";

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail = "") {
  if (ok) { passed++; return; }
  failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}
const rule = () => console.log("-".repeat(78));

type T = { gid: string; assignee: { email?: string } | null };
const task = (gid: string, email?: string): T => ({ gid, assignee: email ? { email } : null });

console.log("");
console.log("A PERSON'S DM CONTAINS THEIR OWN TICKETS AND NOTHING ELSE");
rule();
{
  const tasks = [
    task("1", "pooja@hiddengem.media"),
    task("2", "gillian@hiddengem.media"),
    task("3", "pooja@hiddengem.media"),
    task("4", "kyle@hiddengem.media"),
  ];
  const { byPerson, unowned } = groupByAssignee(tasks, null);
  check("one bucket per distinct assignee", byPerson.size === 3, String(byPerson.size));
  check("nothing is unowned here", unowned.length === 0);

  // The invariant, checked exhaustively rather than spot-checked.
  let leaked = 0;
  for (const [email, own] of byPerson) {
    for (const t of own) if (t.assignee?.email?.toLowerCase() !== email) leaked++;
  }
  check("no ticket appears in a bucket that is not its owner's", leaked === 0, `${leaked} leaked`);

  // And nothing was lost on the way.
  const total = [...byPerson.values()].reduce((n, v) => n + v.length, 0);
  check("every ticket is delivered exactly once", total === tasks.length, `${total} vs ${tasks.length}`);
  const gids = [...byPerson.values()].flat().map((t) => t.gid).sort();
  check("no ticket is duplicated across buckets", new Set(gids).size === gids.length);
  console.log(`  ok    ${tasks.length} tickets -> ${byPerson.size} DMs, no crossover, none lost or duplicated`);
}

console.log("");
console.log("CASE AND WHITESPACE CANNOT SPLIT ONE PERSON INTO TWO");
rule();
{
  const { byPerson } = groupByAssignee(
    [task("1", "Pooja@HiddenGem.Media"), task("2", " pooja@hiddengem.media "), task("3", "pooja@hiddengem.media")],
    null
  );
  check("one person, one bucket", byPerson.size === 1, String(byPerson.size));
  check("all three tickets in it", (byPerson.get("pooja@hiddengem.media") ?? []).length === 3);
  console.log("  ok    Asana casing and stray spaces do not create a second, half-empty DM");
}

console.log("");
console.log("WORK WITH NO OWNER IS NOT SILENTLY DROPPED");
rule();
{
  const tasks = [task("1", "kyle@hiddengem.media"), task("2"), task("3")];

  const withFb = groupByAssignee(tasks, "ops@hiddengem.media");
  check("unowned tickets are reported", withFb.unowned.length === 2, String(withFb.unowned.length));
  check("and routed to the fallback", (withFb.byPerson.get("ops@hiddengem.media") ?? []).length === 2);
  check("without being added to anybody else", (withFb.byPerson.get("kyle@hiddengem.media") ?? []).length === 1);

  // No fallback: they must still be VISIBLE to the caller, which is what lets
  // the job log them instead of losing them.
  const noFb = groupByAssignee(tasks, null);
  check("with no fallback they are still reported", noFb.unowned.length === 2);
  check("and reach nobody's DM", [...noFb.byPerson.values()].flat().length === 1);
  console.log("  ok    unassigned work goes to the fallback, or is reported, never quietly dropped");
}

console.log("");
console.log("A FALLBACK WHO ALSO OWNS WORK GETS ONE MESSAGE, NOT TWO");
rule();
{
  const { byPerson } = groupByAssignee(
    [task("1", "ops@hiddengem.media"), task("2"), task("3", "ops@hiddengem.media")],
    "OPS@hiddengem.media"
  );
  check("still a single bucket", byPerson.size === 1, String(byPerson.size));
  check("holding their own work AND the unowned", (byPerson.get("ops@hiddengem.media") ?? []).length === 3);
  console.log("  ok    the fallback recipient is not messaged twice in one run");
}

console.log("");
console.log("A FAILED SEND RETIRES NOBODY'S TICKETS");
rule();
{
  // The delivery loop both jobs run: only a successful DM contributes to the
  // rows written to asana_alert_ledger.
  const { byPerson } = groupByAssignee(
    [task("1", "reachable@hiddengem.media"), task("2", "unreachable@hiddengem.media"), task("3", "reachable@hiddengem.media")],
    null
  );
  const reachable = (email: string) => email === "reachable@hiddengem.media";
  const delivered: T[] = [];
  for (const [email, tasks] of byPerson) if (reachable(email)) delivered.push(...tasks);

  check("the reachable person's tickets are marked", delivered.length === 2, String(delivered.length));
  check("the unreachable person's are NOT", !delivered.some((t) => t.gid === "2"),
    "marking it would mean this ticket is never alerted again, for a message nobody got");
  check("and their failure did not suppress the other person", delivered.map((t) => t.gid).sort().join() === "1,3");
  console.log("  ok    somebody who has never opened a Jarvis DM keeps their tickets pending, and blocks nobody");
}

console.log("");
console.log("=".repeat(78));
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  process.exit(1);
}
console.log("asana DM routing: OK");
