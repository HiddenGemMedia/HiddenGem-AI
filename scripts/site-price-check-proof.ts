// "Can this site actually price a stay", proved rather than described.
//
//   npx tsx scripts/site-price-check-proof.ts
//
// EXITS NON-ZERO ON ANY FAILURE, and there is no SKIP in this file.
//
// ── WHAT IT IS GUARDING ────────────────────────────────────────────────────
// A guest on staysaluda.com picks real dates and is told "these dates look
// open, but we can't price them online right now". Site Command, at the same
// moment, reports the booking flow healthy. Both are correct, because the
// action probe POSTs `{}` and treats any 4xx as proof the route is alive:
// staysaluda.com answers 400 to junk whether Guesty is fine or entirely dead,
// and that site has no listings API, so its whole booking verdict rested on
// that one 400.
//
// The rule this file exists to hold: A ROUTE THAT ANSWERS IS NOT A ROUTE THAT
// CAN PRICE. Only a real listing on real dates returning a real number proves
// the second thing.
//
// ── AND THE THREE WAYS THIS FEATURE COULD GO WRONG QUIETLY ─────────────────
//  1. It alerts on a single blip. A PMS hiccup on one 30-minute check is not
//     worth waking anybody; two in a row is an hour of guests being pushed to
//     send an enquiry instead of booking.
//  2. It alerts every day forever. The message names the dates it asked
//     about, and those move daily. If that sentence ever ends up INSIDE the
//     condition set the dedupe compares, the same unchanged break re-alerts
//     once a day. This file pins the condition string against the drift.
//  3. It reports "fine" for a site nobody ever checked. not_configured must
//     never read as healthy and must never alert.
import { createServer, type Server } from "node:http";
import { extractTotal, checkPriceable, type SiteProbe } from "../src/lib/sites/collector";
import { redConditions } from "../src/lib/sites/conditions";

// tsx compiles this file as CJS, where top-level await is unavailable, so the
// whole proof runs inside main().
async function main() {

  let passed = 0;
  const failures: string[] = [];
  function check(label: string, ok: boolean, detail = "") {
    if (ok) { passed++; return; }
    failures.push(`${label}${detail ? ` (${detail})` : ""}`);
  }

  const line = (s: string) => console.log(s);
  const rule = () => console.log("-".repeat(78));

  // ── 1. Finding the number, whatever shape the template returns ─────────────
  line("");
  line("A PRICE IS A PRICE WHEREVER THE TEMPLATE PUTS IT");
  rule();
  {
    // The real staysaluda.com response, trimmed. The total is nested at
    // money.total, which is why the extractor walks rather than reads one key.
    const real = '{"_id":"6a95","nights":3,"money":{"fareAccommodation":665,"cleaningFee":110,"total":893.2,"currency":"USD"}}';
    const got = extractTotal(real);
    check("the live Stay Saluda shape yields its total", got?.total === 893.2, JSON.stringify(got));
    check("and its currency", got?.currency === "USD");
    line(`  ok    money.total -> ${got?.total} ${got?.currency}`);

    check("a root-level total works too", extractTotal('{"total":412}')?.total === 412);
    check("so does totalPrice", extractTotal('{"quote":{"totalPrice":99.5}}')?.total === 99.5);

    // THE IMPORTANT NEGATIVES. Each of these is a body that could be mistaken
    // for a priced quote by anything less careful.
    check("an error body is not a price", extractTotal('{"error":"Unknown listing"}') === null);
    check("a zero total is not a price", extractTotal('{"money":{"total":0}}') === null,
      "0 is what an unpriced quote returns; treating it as priced hides the fault");
    check("a nights count is not a price", extractTotal('{"nights":3}') === null,
      "3 is a number in the body and must not be read as money");
    check("non-JSON is not a price", extractTotal("<!doctype html><h1>502</h1>") === null);
    line("  ok    error bodies, zero totals, night counts and HTML all read as unpriced");
  }

  // ── 2. The probe itself, against servers that behave badly on purpose ──────
  line("");
  line("THE PROBE ASKS A REAL QUESTION AND BELIEVES ONLY A REAL ANSWER");
  rule();

  async function withServer(handler: (body: string) => { status: number; body: string },
                            run: (base: string, seen: () => string[]) => Promise<void>) {
    const bodies: string[] = [];
    const server: Server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        bodies.push(raw);
        const out = handler(raw);
        res.writeHead(out.status, { "Content-Type": "application/json" });
        res.end(out.body);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    try { await run(`http://127.0.0.1:${port}`, () => bodies); }
    finally { server.close(); }
  }

  const FIXTURE = {
    path: "/api/guesty/quote",
    label: "Mountain Moonlight",
    body: { listingId: "6887a11247e07b000f50d650", checkIn: "{{checkIn}}", checkOut: "{{checkOut}}", guestsCount: 2 },
  };

  {
    // A healthy engine.
    await withServer(() => ({ status: 200, body: '{"money":{"total":893.2,"currency":"USD"}}' }), async (base, seen) => {
      const r = await checkPriceable(base, FIXTURE);
      check("a real total reads priced", r.state === "priced", r.state);
      check("and the sentence carries the number", r.detail.includes("893.2"), r.detail);
      check("and the property is named", r.detail.includes("Mountain Moonlight"));

      // The placeholders MUST have been replaced. A probe that posts the literal
      // "{{checkIn}}" would be rejected by every real quote engine, and this
      // whole feature would read unpriced forever.
      const sent = JSON.parse(seen()[0]) as Record<string, string>;
      check("checkIn was substituted", /^\d{4}-\d{2}-\d{2}$/.test(sent.checkIn), sent.checkIn);
      check("checkOut was substituted", /^\d{4}-\d{2}-\d{2}$/.test(sent.checkOut), sent.checkOut);
      check("the listing id was sent untouched", sent.listingId === "6887a11247e07b000f50d650");
      const nights = (Date.parse(sent.checkOut) - Date.parse(sent.checkIn)) / 86_400_000;
      check("it asks for 3 nights", nights === 3, String(nights));
      const lead = Math.round((Date.parse(sent.checkIn) - Date.now()) / 86_400_000);
      check("30 days out, clear of minimum-stay and lead-time rules", lead >= 29 && lead <= 30, String(lead));
      line(`  ok    priced: asked ${sent.checkIn} -> ${sent.checkOut} (${nights} nights, ${lead}d out)`);
    });

    // THE FAILURE THIS WAS BUILT FOR: the route answers, and cannot price.
    await withServer(() => ({ status: 200, body: '{"error":"no rates for these dates"}' }), async (base) => {
      const r = await checkPriceable(base, FIXTURE);
      check("a 200 with no price reads unpriced", r.state === "unpriced", r.state);
      check("and the sentence says what a visitor sees", r.detail.includes("can't price them online"), r.detail);
      line(`  ok    200-but-no-price: ${r.detail.slice(0, 96)}...`);
    });

    // The shape the OLD probe called healthy.
    await withServer(() => ({ status: 400, body: '{"error":"listingId, checkIn, checkOut are required"}' }), async (base) => {
      const r = await checkPriceable(base, FIXTURE);
      check("a 400 reads unpriced, though the action probe calls the same 400 healthy",
        r.state === "unpriced", r.state);
      line("  ok    400: unpriced here, while booking_flow would still read ok - that gap is the point");
    });

    await withServer(() => ({ status: 502, body: "upstream gone" }), async (base) => {
      const r = await checkPriceable(base, FIXTURE);
      check("a 502 reads unpriced", r.state === "unpriced", r.state);
    });

    // No fixture: never checked, and it must not read as healthy.
    const none = await checkPriceable("http://127.0.0.1:1", null);
    check("no fixture reads not_configured", none.state === "not_configured", none.state);
    check("and it does not claim to be fine", !none.detail.toLowerCase().includes("ok"));
    line("  ok    unseeded sites report not_configured, never a clean bill of health");

    // A dead host must not be mistaken for a priced quote.
    const dead = await checkPriceable("http://127.0.0.1:1", FIXTURE);
    check("an unreachable quote route reads unpriced", dead.state === "unpriced", dead.state);
  }

  // ── 3. The alert rule ──────────────────────────────────────────────────────
  line("");
  line("IT TAKES TWO CONSECUTIVE CHECKS, AND THE CONDITION NEVER DRIFTS");
  rule();
  {
    const probe = (state: SiteProbe["priceCheck"]["state"], detail = "asked 2026-09-30 to 2026-10-03"): SiteProbe => ({
      httpStatus: 200, latencyMs: 120, sslDaysLeft: 90, domainDaysLeft: 200,
      bookingFlow: "ok", moneyFlow: "ok", stripeWebhook: "verifying", pmsWebhook: "verifying",
      notes: [], priceCheck: { state, detail }, probeRoutes: {},
    });
    const prev = (price: string | null) => ({
      http_status: 200, booking_flow: "ok", money_flow: "ok",
      stripe_webhook: "verifying", pms_webhook: "verifying", db_status: null, price_check: price,
    });
    const conds = (p: SiteProbe, pr: ReturnType<typeof prev> | null) => redConditions(p, "ready", pr, null);

    check("one unpriced check alone does not alert",
      !conds(probe("unpriced"), prev("priced")).includes("quotes not pricing"),
      "a single PMS blip must not page anybody");
    check("two in a row does",
      conds(probe("unpriced"), prev("unpriced")).includes("quotes not pricing"));
    check("recovery clears it",
      !conds(probe("priced"), prev("unpriced")).includes("quotes not pricing"));
    check("not_configured never alerts",
      !conds(probe("not_configured"), prev("not_configured")).includes("quotes not pricing"),
      "nobody asked, so there is nothing to report as broken");
    check("not_checked never alerts",
      !conds(probe("not_checked"), prev("not_checked")).includes("quotes not pricing"),
      "the site was down; the outage is already its own condition");
    line("  ok    unpriced twice alerts; one blip, a recovery, and never-asked do not");

    // THE DAILY-REPEAT TRAP. The detail names the dates it asked about, and
    // those move every day. If it ever leaks into the condition set, the dedupe
    // in site-health-bg-background compares two different sets on consecutive
    // days and re-sends the same unchanged break forever.
    const day1 = conds(probe("unpriced", "asked 2026-09-30 to 2026-10-03"), prev("unpriced"));
    const day2 = conds(probe("unpriced", "asked 2026-10-01 to 2026-10-04"), prev("unpriced"));
    check("the condition set is identical on two different days",
      JSON.stringify(day1) === JSON.stringify(day2), `${JSON.stringify(day1)} vs ${JSON.stringify(day2)}`);
    check("and the drifting dates are not in it",
      !day1.join(" ").includes("2026-"), day1.join(" "));
    line("  ok    the condition stays \"quotes not pricing\" while the dates move underneath it");

    // It must not swallow the conditions that already worked.
    const both = conds({ ...probe("unpriced"), sslDaysLeft: 3 }, prev("unpriced"));
    check("it sits alongside the existing conditions", both.includes("SSL expires in 3d") && both.includes("quotes not pricing"),
      both.join(", "));
  }

  line("");
  console.log("=".repeat(78));
  console.log(`${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const f of failures) console.log(`  FAILED: ${f}`);
    process.exit(1);
  }
  console.log("site price check: OK");

}

void main();
