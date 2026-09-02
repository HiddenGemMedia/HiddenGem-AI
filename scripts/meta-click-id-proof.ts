// Meta click identifiers, proved rather than described.
//
//   npx tsx scripts/meta-click-id-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE, and there is no SKIP in this file.
//
// ── WHAT THIS GUARDS ──────────────────────────────────────────────────────
// fbc is the only DETERMINISTIC link between an ad click and a booking.
// Everything else in a CAPI event is hashed identity, which is Meta deciding
// two people are probably the same; fbc says so outright. Measured 1 Sep 2026:
// of 83,274 recent bookings across the 21 CAPI-enabled clients, ZERO carried
// one.
//
// Two ways this goes wrong, and both are silent:
//
//   1. A MALFORMED id is forwarded. Meta accepts the event, matches nothing,
//      and the dashboard says the booking was sent. Identical in every visible
//      way to it having worked.
//   2. A STALE id is forwarded. Meta's default window is 7-day click, so an id
//      from six weeks ago is a real click id belonging to a real person that
//      can no longer attribute the conversion. Attaching it adds a match
//      parameter and changes no outcome, which makes the numbers look better
//      than the targeting is - the worst kind of wrong.
//
// The values here come from a public write path (a client's WordPress site),
// so shape is enforced rather than hoped for.
import {
  isValidFbc, isValidFbp, fbcFromFbclid, isClickStillAttributable, CLICK_WINDOW_DAYS, clickRowPatch,
} from "../src/lib/meta/click-ids";

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail = "") {
  if (ok) { passed++; return; }
  failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}
const rule = () => console.log("-".repeat(78));
const MS = 1756742400000;

console.log("");
console.log("ONLY META'S EXACT FORMAT IS ACCEPTED");
rule();
{
  check("a real fbc", isValidFbc(`fb.1.${MS}.IwAR0abcDEF_gh-ij`));
  check("subdomain index 0", isValidFbc(`fb.0.${MS}.IwAR0abc`), "a bare domain sets index 0, not 1");
  check("subdomain index 2", isValidFbc(`fb.2.${MS}.IwAR0abc`));
  check("index 3 refused", !isValidFbc(`fb.3.${MS}.IwAR0abc`));
  check("a BARE fbclid refused", !isValidFbc("IwAR0abcDEF"),
    "this is the likeliest mistake, and Meta matches nobody on it");
  check("wrong prefix refused", !isValidFbc(`fx.1.${MS}.IwAR0abc`));
  check("missing timestamp refused", !isValidFbc("fb.1..IwAR0abc"));
  check("empty tail refused", !isValidFbc(`fb.1.${MS}.`));
  check("injection refused", !isValidFbc(`fb.1.${MS}.<script>`));
  check("a non-string refused", !isValidFbc(12345 as unknown));
  check("an over-long tail refused", !isValidFbc(`fb.1.${MS}.${"a".repeat(500)}`));

  check("a real fbp", isValidFbp(`fb.1.${MS}.1098765432`));
  check("an fbc is NOT a valid fbp", !isValidFbp(`fb.1.${MS}.IwAR0abc`), "the fbp tail is digits only");
  console.log("  ok    bare fbclids, wrong prefixes, injections and over-long tails all refused");
}

console.log("");
console.log("BUILDING AN fbc KEEPS THE CLICK'S OWN TIME");
rule();
{
  const built = fbcFromFbclid("IwAR0abcDEF", MS);
  check("a valid fbclid builds a valid fbc", built === `fb.1.${MS}.IwAR0abcDEF`, String(built));
  check("and the result passes validation", isValidFbc(built!));
  check("the timestamp is the CLICK's, not now", built!.includes(String(MS)),
    "stamping it at send would make every click look like it happened at booking");
  check("a junk fbclid builds nothing", fbcFromFbclid("<script>", MS) === null);
  check("an empty fbclid builds nothing", fbcFromFbclid("", MS) === null);
  check("a zero timestamp builds nothing", fbcFromFbclid("IwAR0abc", 0) === null);
  check("a NaN timestamp builds nothing", fbcFromFbclid("IwAR0abc", Number.NaN) === null);
  console.log(`  ok    ${built}`);
}

console.log("");
console.log("A CLICK OUTSIDE THE ATTRIBUTION WINDOW IS NOT ATTACHED");
rule();
{
  const now = new Date("2026-09-11T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

  check("a click today attributes", isClickStillAttributable(ago(0), now));
  check("a click 7 days ago attributes", isClickStillAttributable(ago(7), now));
  check(`a click ${CLICK_WINDOW_DAYS} days ago still attributes`, isClickStillAttributable(ago(CLICK_WINDOW_DAYS), now));
  check(`a click ${CLICK_WINDOW_DAYS + 1} days ago does NOT`, !isClickStillAttributable(ago(CLICK_WINDOW_DAYS + 1), now),
    "it is a real click id that can no longer attribute anything");
  check("a click 60 days ago does NOT", !isClickStillAttributable(ago(60), now));

  // A future capture is a broken clock somewhere, and must not read as the
  // freshest possible click.
  const future = new Date(now.getTime() + 86_400_000).toISOString();
  check("a FUTURE capture is refused", !isClickStillAttributable(future, now));

  check("a missing timestamp is refused", !isClickStillAttributable(null, now));
  check("an unparseable timestamp is refused", !isClickStillAttributable("not a date", now));
  console.log(`  ok    window is ${CLICK_WINDOW_DAYS} days; older, missing and future captures are all refused`);
}

console.log("");
console.log("THE WINDOW IS WIDER THAN META'S, ON PURPOSE");
rule();
{
  // Meta's default is 7-day CLICK. The window here is measured to the click,
  // but the send happens whenever the sync next runs - so a booking made on
  // day 6 can be sent on day 7 or 8 and must still carry its click id.
  check("the window exceeds Meta's 7 days", CLICK_WINDOW_DAYS > 7, String(CLICK_WINDOW_DAYS));
  check("but is not so wide it becomes decorative", CLICK_WINDOW_DAYS <= 14, String(CLICK_WINDOW_DAYS));
  console.log(`  ok    ${CLICK_WINDOW_DAYS} days leaves room for the sync's own lag without inflating anything`);
}

console.log("");
console.log("A REVISIT WITHOUT A CLICK MUST NOT RE-DATE THE CLICK");
rule();
{
  // Found by adversarial review: the first version stamped captured_at on
  // every write, so a visitor who came back six weeks later with only the
  // Pixel's browser id would have made their old click read as fresh, and the
  // sync would attach an id that could no longer attribute anything.
  const clickAt = new Date("2026-09-01T12:00:00Z");
  const withClick = clickRowPatch({ fbc: `fb.1.${MS}.IwAR0abc`, fbp: `fb.1.${MS}.1098765432`, capturedAt: clickAt });
  check("a capture WITH an fbc writes captured_at", withClick.captured_at === clickAt.toISOString(), String(withClick.captured_at));
  check("and writes both ids", withClick.fbc !== undefined && withClick.fbp !== undefined);

  const fbpOnly = clickRowPatch({ fbc: null, fbp: `fb.1.${MS}.1098765432`, capturedAt: new Date("2026-10-15T12:00:00Z") });
  check("an fbp-only revisit does NOT write captured_at", fbpOnly.captured_at === undefined, String(fbpOnly.captured_at),);
  check("so the stored click time survives the upsert", !("captured_at" in fbpOnly));
  check("but the fbp itself is still refreshed", fbpOnly.fbp === `fb.1.${MS}.1098765432`);
  check("and no fbc key is written that could blank the stored one", !("fbc" in fbpOnly));

  const nothing = clickRowPatch({ fbc: null, fbp: null, capturedAt: clickAt });
  check("no ids at all writes nothing", Object.keys(nothing).length === 0, JSON.stringify(nothing));
  console.log("  ok    only a new fbc carries a click time; an fbp-only visit refreshes fbp and touches nothing else");
}

console.log("");
console.log("=".repeat(78));
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  process.exit(1);
}
console.log("meta click ids: OK");
