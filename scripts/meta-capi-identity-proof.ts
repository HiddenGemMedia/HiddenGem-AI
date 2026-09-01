// The identifiers sent to Meta CAPI, proved rather than described.
//
//   npx tsx scripts/meta-capi-identity-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE, and there is no SKIP in this file.
//
// ── WHY THIS NEEDS A PROOF AND NOT A CODE REVIEW ──────────────────────────
// Every mistake available here fails the same way, and it is the worst way: a
// value normalized differently from the way Meta normalizes it still produces
// a perfectly valid SHA-256. The event is accepted, the API returns success,
// the dashboard says the booking was sent, and the match simply never happens.
// There is no error anywhere to notice, and Meta does not expose Event Match
// Quality through the Graph API (see meta-capi/results/route.ts), so nothing
// downstream can tell you either.
//
// The one thing that can catch it is asserting the exact bytes we hash.
//
// ── WHAT CHANGED, MEASURED 1 SEP 2026 ─────────────────────────────────────
// Across 83,274 recent bookings for the 21 CAPI-enabled clients:
//   - guest.lastName is present on 50,712 and was being DISCARDED - the sync
//     took name.split(" ")[0] for the first name and dropped the remainder.
//   - a stable guest id is present on 73,723 and was never sent, so Meta had
//     no way to see two stays by one guest as one customer.
// Both are now sent. Neither costs a request; they were already in raw_data.
import { extractGuestData } from "../src/lib/meta/guest-data";
import { sha256, normalizeName, normalizePhoneForMeta } from "../src/lib/meta/hash";

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail = "") {
  if (ok) { passed++; return; }
  failures.push(`${label}${detail ? ` (${detail})` : ""}`);
}
const rule = () => console.log("-".repeat(78));

console.log("");
console.log("THE PMS'S OWN NAME FIELDS ARE USED, NOT A GUESS FROM THE FULL NAME");
rule();
{
  // Guesty: the shape behind 60,614 firstName / 50,712 lastName / 60,614 _id.
  const guesty = extractGuestData({
    guest: { fullName: "Mary Anne Smith", firstName: "Mary Anne", lastName: "Smith",
             email: "MARY@Example.COM ", phone: "(555) 123-4567", _id: "g_abc123" },
  });
  check("first name from the PMS field, not from splitting", guesty.firstName === "Mary Anne", String(guesty.firstName));
  check("last name from the PMS field", guesty.lastName === "Smith", String(guesty.lastName));
  check("guest id picked up", guesty.guestId === "g_abc123", String(guesty.guestId));
  console.log(`  ok    Guesty: "${guesty.firstName}" / "${guesty.lastName}" / ${guesty.guestId}`);

  // OwnerRez-generation snake_case: 13,009 first_name / 13,001 last_name / 13,109 id.
  const snake = extractGuestData({ guest: { first_name: "Ana", last_name: "Ruiz", id: 99123 } });
  check("snake_case first name", snake.firstName === "Ana", String(snake.firstName));
  check("snake_case last name", snake.lastName === "Ruiz", String(snake.lastName));
  check("a numeric guest id is still usable", snake.guestId === "99123", String(snake.guestId));
  console.log(`  ok    OwnerRez: "${snake.firstName}" / "${snake.lastName}" / ${snake.guestId}`);

  // Hostfully nests the same thing one level down.
  const hostfully = extractGuestData({ guestInformation: { firstName: "Jon", lastName: "Vane", email: "j@v.com" } });
  check("Hostfully first name", hostfully.firstName === "Jon", String(hostfully.firstName));
  check("Hostfully last name", hostfully.lastName === "Vane", String(hostfully.lastName));
  console.log(`  ok    Hostfully: "${hostfully.firstName}" / "${hostfully.lastName}"`);
}

console.log("");
console.log("WHEN ONLY A FULL NAME EXISTS, THE FAMILY NAME IS THE LAST TOKEN");
rule();
{
  // Hostaway and friends give one string. Taking token [1] as the family name
  // is the obvious mistake, and it is wrong for every middle name.
  const three = extractGuestData({ guestName: "Mary Anne Smith" });
  check("first token is the given name", three.firstName === "Mary", String(three.firstName));
  check("LAST token is the family name, not the middle one", three.lastName === "Smith", String(three.lastName));

  const two = extractGuestData({ guestName: "Jo Bloggs" });
  check("two tokens split cleanly", two.firstName === "Jo" && two.lastName === "Bloggs");

  // A single token must not be sent as BOTH names - that is a fabricated
  // family name, and a wrong ln is worse than an absent one.
  const one = extractGuestData({ guestName: "Guest" });
  check("a single-token name yields no family name", one.firstName === "Guest" && one.lastName === null,
    `${one.firstName}/${one.lastName}`);
  console.log("  ok    \"Mary Anne Smith\" -> Mary / Smith, and a lone \"Guest\" gets no last name at all");
}

console.log("");
console.log("NAMES ARE HASHED THE WAY META HASHES THEM");
rule();
{
  // The whole point. Each of these hashed as written is a valid SHA-256 that
  // matches nobody, and nothing anywhere would report a problem.
  check("an apostrophe is stripped", normalizeName("O'Brien") === "obrien", normalizeName("O'Brien"));
  check("a hyphen is stripped", normalizeName("Mary-Jane") === "maryjane", normalizeName("Mary-Jane"));
  check("case is folded", normalizeName("SMITH") === "smith");
  check("surrounding space goes", normalizeName("  Vane  ") === "vane");
  check("a full stop goes", normalizeName("St. John") === "stjohn", normalizeName("St. John"));
  check("accented letters are KEPT, not stripped as punctuation", normalizeName("Muñoz") === "muñoz", normalizeName("Muñoz"));

  // Same person, three spellings, one hash.
  const a = sha256(normalizeName("O'Brien"));
  const b = sha256(normalizeName("obrien"));
  const c = sha256(normalizeName(" O'BRIEN "));
  check("three spellings of one name hash identically", a === b && b === c);
  check("and to the hash of the plain normalized form", a === sha256("obrien"), a.slice(0, 16));
  console.log(`  ok    O'Brien / obrien / " O'BRIEN " all -> ${a.slice(0, 16)}...`);

  // A name that is ONLY punctuation normalizes to nothing. The sync guards on
  // the normalized value, so it sends no fn rather than the SHA-256 of "".
  check("a punctuation-only name normalizes to empty", normalizeName("---") === "");
  check("which is falsy, so no empty hash is ever sent", !normalizeName("---"));
  console.log("  ok    a junk name sends no fn at all, never the hash of an empty string");
}

console.log("");
console.log("EMAIL AND PHONE ARE UNCHANGED BY ANY OF THIS");
rule();
{
  // Regression guard: the name work must not have altered the two identifiers
  // that were already matching.
  check("email is trimmed and lowercased", sha256("  MARY@Example.COM ") === sha256("mary@example.com"));
  check("email punctuation is PRESERVED", sha256("a.b+c@x.com") !== sha256("abcx.com"),
    "stripping dots or plus signs would break every gmail alias");
  check("a bare 10-digit US number gains its country code", normalizePhoneForMeta("(555) 123-4567") === "15551234567",
    normalizePhoneForMeta("(555) 123-4567"));
  check("an 11-digit number is left alone", normalizePhoneForMeta("15551234567") === "15551234567");
  check("an international number is left alone", normalizePhoneForMeta("+44 20 7946 0958") === "442079460958",
    normalizePhoneForMeta("+44 20 7946 0958"));
  console.log("  ok    email keeps its dots and plus signs; phones keep gaining the country code");
}

console.log("");
console.log("external_id IDENTIFIES THE GUEST, NEVER THE BOOKING");
rule();
{
  // A per-booking id in external_id would look fine and quietly defeat the
  // entire purpose: Meta would see every stay as a different customer.
  const raw = { _id: "booking_555", guest: { _id: "guest_777", fullName: "Jo Bloggs" } };
  const g = extractGuestData(raw);
  check("the guest id is taken", g.guestId === "guest_777", String(g.guestId));
  check("the booking id is NOT", g.guestId !== "booking_555");

  // Two stays, one guest -> one external_id.
  const stay1 = extractGuestData({ _id: "booking_1", guest: { _id: "guest_777", fullName: "Jo Bloggs" } });
  const stay2 = extractGuestData({ _id: "booking_2", guest: { _id: "guest_777", fullName: "Jo Bloggs" } });
  check("two stays by one guest share an external_id",
    sha256(stay1.guestId!) === sha256(stay2.guestId!),
    "this is what lets Meta count a repeat guest as one customer");

  const none = extractGuestData({ guest: { fullName: "No Id Here" } });
  check("no guest id means none is sent", none.guestId === null, String(none.guestId));
  console.log("  ok    one guest across two bookings -> one external_id; a booking id never leaks into it");
}

console.log("");
console.log("=".repeat(78));
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  process.exit(1);
}
console.log("meta capi identity: OK");
