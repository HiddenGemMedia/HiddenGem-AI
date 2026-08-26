/**
 * GUESTY COUPON BACKFILL - writes _discounts onto bookings synced before the
 * extraction existed (shipped 18 Aug 2026, commit f3b657a).
 *
 * WHY THIS IS NOT A FULL RE-SYNC. The sync path already supports a windowed
 * full run (`full=true` with fullFrom/fullTo), and it would work. It would also
 * rewrite every column on every booking in the window, re-fetch and re-prune the
 * property list, run cleanupRelocatedBookings, and recompute 90 days of derived
 * metrics - all to add one key to a JSON blob. This script touches raw_data and
 * nothing else, so a bad run cannot move revenue, statuses or property mappings.
 *
 * WHY IT GROUPS TENANTS. Ten of the eleven active Guesty connections are not ten
 * Guesty accounts. Measured 19 Aug 2026 on live data: 54,437 booking rows in the
 * Feb-Aug 2026 window resolve to 26,688 distinct reservations, because several
 * tenants are separate credential pairs into ONE shared account:
 *
 *     Inspired Retreats + Paradise Pointe + Stay Saluda + Treetop Escapes  (100% id overlap)
 *     Home Base + Homebase Bnb                                            (100% id overlap)
 *
 * Fetching per tenant would pull those accounts four and two times over
 * respectively - double the requests against a client's live PMS for byte-identical
 * data. The groups are derived from observed reservation-id overlap at run time,
 * NOT hardcoded, so a new shared account groups itself and a split account
 * un-groups itself without an edit here.
 *
 * IDEMPOTENT. A row whose _discounts already equals what Guesty returned is
 * skipped, so a re-run after an interruption costs API reads and no writes.
 *
 * The discount rule itself is never re-implemented here. This calls the adapter's
 * own fetchBookings, so the _discounts it writes come from guestyDiscountsFromMoney
 * (guesty.ts) - the same function the live sync runs. A second copy of that rule
 * would let backfilled months disagree with live-synced ones about what counts as
 * a coupon.
 *
 * Naming one member of a shared account selects the WHOLE group, so a filtered
 * run cannot patch Home Base and quietly leave Homebase Bnb behind.
 *
 *   npx tsx scripts/guesty-coupon-backfill.ts --list               # grouping only, no API calls
 *   npx tsx scripts/guesty-coupon-backfill.ts                      # dry run, all accounts
 *   npx tsx scripts/guesty-coupon-backfill.ts --tenant "Stay With Branch"
 *   npx tsx scripts/guesty-coupon-backfill.ts --apply              # write
 *   npx tsx scripts/guesty-coupon-backfill.ts --from 2026-09-01 --to 2027-12-31 --apply
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

// No dotenv in this repo's script conventions - load .env by hand, without
// clobbering anything the shell already exported.
for (const line of readFileSync(".env", "utf8").split("\n")) {
  const t = line.trim();
  if (!t || t.startsWith("#") || !t.includes("=")) continue;
  const i = t.indexOf("=");
  const k = t.slice(0, i).trim();
  if (!process.env[k]) process.env[k] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
}

// Imported inside main(), not at the top: these modules read PMS_ENCRYPTION_KEY
// and the Supabase service key, and the .env load above has to land first. tsx
// compiles this file to CJS, so top-level await is not available either.

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const APPLY = argv.includes("--apply");
/** Print the shared-account grouping and exit. Costs no Guesty requests, so the
 *  selection can be checked before a run rather than inferred from its output. */
const LIST = argv.includes("--list");
const FROM = flag("from") ?? "2026-02-01";
const TO = flag("to") ?? "2026-08-31";
const ONLY = flag("tenant");

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

type Conn = { id: string; tenant_id: string; credentials: unknown; name: string };

/** Calendar months spanning [FROM, TO], as the adapter's month-slicing expects. */
function months(from: string, to: string): Array<{ from: string; to: string; label: string }> {
  const out: Array<{ from: string; to: string; label: string }> = [];
  const end = new Date(`${to}T00:00:00Z`);
  let cur = new Date(`${from}T00:00:00Z`);
  while (cur <= end) {
    const next = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 1));
    const sliceEnd = next <= end ? new Date(next.getTime() - 86400000) : end;
    out.push({
      from: cur.toISOString().split("T")[0],
      to: sliceEnd.toISOString().split("T")[0],
      label: `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, "0")}`,
    });
    cur = next;
  }
  return out;
}

/**
 * Key-order-independent JSON compare. Postgres jsonb does NOT preserve key
 * order - it normalises to shortest-key-first - so a stored discount reads back
 * as {type,title,amount} while the extractor builds {title,type,amount}. A plain
 * JSON.stringify comparison therefore never matches, which would make every run
 * rewrite every row and report writes that changed nothing. Measured against
 * live rows on 19 Aug 2026, not assumed.
 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * Page through a filtered select; PostgREST caps a single response at 1000 rows.
 *
 * EVERY caller must .order() the builder. PostgREST compiles .range() to
 * LIMIT/OFFSET, and Postgres guarantees no row order without an ORDER BY, so
 * consecutive pages of an unordered query can overlap or skip rows entirely
 * while another writer is active - and the 4-hourly PMS sync is exactly such a
 * writer. The grouping pass below pages up to 8 deep on a 7,088-row tenant,
 * where a dropped page would silently un-group a shared account. computeCouponReport
 * already pages with .order("id"); this is the same rule.
 */
async function selectAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const all: T[] = [];
  for (let page = 0; ; page++) {
    const { data, error } = await build(page * 1000, page * 1000 + 999);
    if (error) throw new Error(String((error as { message?: string }).message ?? error));
    if (!data?.length) break;
    all.push(...data);
    if (data.length < 1000) break;
  }
  return all;
}

/**
 * Cluster tenants that are really one Guesty account, by reservation-id overlap.
 * Two tenants join the same group when they share any reservation id: Guesty ids
 * are Mongo ObjectIds, so a shared id means a shared account, never a collision.
 */
async function accountGroups(conns: Conn[]): Promise<Conn[][]> {
  const idsByTenant = new Map<string, Set<string>>();
  for (const c of conns) {
    const rows = await selectAll<{ external_id: string }>((lo, hi) =>
      db.from("pms_bookings").select("external_id").eq("tenant_id", c.tenant_id)
        .gte("check_in", FROM).lte("check_in", TO).order("id", { ascending: true }).range(lo, hi)
    );
    idsByTenant.set(c.tenant_id, new Set(rows.map((r) => r.external_id)));
  }
  const owner = new Map<string, string>(); // reservation id -> first tenant that claimed it
  const parent = new Map<string, string>(conns.map((c) => [c.tenant_id, c.tenant_id]));
  const find = (x: string): string => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
  for (const c of conns) {
    for (const id of idsByTenant.get(c.tenant_id)!) {
      const prior = owner.get(id);
      if (prior) parent.set(find(c.tenant_id), find(prior));
      else owner.set(id, c.tenant_id);
    }
  }
  const groups = new Map<string, Conn[]>();
  for (const c of conns) {
    const root = find(c.tenant_id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(c);
  }
  const sized = [...groups.values()].map((g) => ({
    g,
    rows: g.reduce((n, c) => n + idsByTenant.get(c.tenant_id)!.size, 0),
  }));
  // A group with no stored bookings has nothing to patch, and fetching it would
  // pull thousands of reservations from a client's live account to write zero
  // rows. Ridge & Falls is exactly this on 19 Aug 2026: 295 properties, a
  // sync_status stuck at "running", last_sync_at null, and no bookings at all.
  // Its coupons arrive with its first successful booking sync, not from here.
  for (const { g, rows } of sized) {
    if (rows === 0) console.log(`   (skipping ${g.map((c) => c.name).join(" + ")}: no stored bookings to patch)`);
  }
  return sized.filter((s) => s.rows > 0).sort((a, b) => a.rows - b.rows).map((s) => s.g);
}

async function main() {
  const { decryptCredentials } = await import("../src/lib/crypto/credentials");
  const { GuestyAdapter } = await import("../src/lib/pms/guesty");
  const { invalidateDataCache, couponsCacheKey } = await import("../src/lib/data-cache");

  const { data: rawConns, error } = await db
    .from("pms_connections")
    .select("id, tenant_id, credentials, tenants!inner(name)")
    .eq("provider", "guesty")
    .eq("is_active", true);
  if (error) throw new Error(error.message);

  const conns: Conn[] = (rawConns ?? []).map((c: Record<string, unknown>) => ({
    id: c.id as string,
    tenant_id: c.tenant_id as string,
    credentials: c.credentials,
    name: (c.tenants as { name: string }).name,
  }));
  if (conns.length === 0) throw new Error("no active guesty connections");

  console.log(`${APPLY ? "APPLY" : "DRY RUN"}  window ${FROM} .. ${TO}  (${conns.length} connections)`);
  // Group over EVERY connection, then select whole groups. Filtering the
  // connection list first would hide a tenant's shared-account partners from the
  // grouper, so `--tenant "Home Base"` would patch Home Base and silently leave
  // Homebase Bnb - the same reservations, same account - without their coupons.
  const matches = (c: Conn) =>
    !ONLY || c.name.toLowerCase().includes(ONLY.toLowerCase()) || c.tenant_id === ONLY;
  const groups = (await accountGroups(conns)).filter((g) => g.some(matches));
  if (groups.length === 0) throw new Error(`no active guesty connection with bookings matches ${ONLY ?? "(any)"}`);
  console.log(`${groups.length} distinct Guesty account(s), smallest first:`);
  for (const g of groups) console.log(`   - ${g.map((c) => c.name).join(" + ")}`);
  if (LIST) return;

  const slices = months(FROM, TO);
  let grandWritten = 0;
  let grandMissing = 0;

  for (const group of groups) {
    const label = group.map((c) => c.name).join(" + ");
    const tenantIds = group.map((c) => c.tenant_id);
    let groupWrote = 0;
    console.log(`\n=== ${label} ===`);

    const creds = await decryptCredentials(group[0].credentials);
    const adapter = new GuestyAdapter({ client_id: creds.client_id, client_secret: creds.client_secret });

    for (const m of slices) {
      let fetched;
      try {
        fetched = await adapter.fetchBookings({ from: m.from, to: m.to });
      } catch (e) {
        const msg = (e as Error).message;
        console.error(`   ${m.label}  FETCH FAILED: ${msg}`);
        // AN AUTH FAILURE IS AN ACCOUNT FACT, NOT A MONTH FACT, and continuing
        // past it turns one doomed request into one per month. Guesty allows
        // FIVE auth grants per day per credential pair, so a run over a
        // two-year window used to make 24 attempts against an account that had
        // already said no - measured 26 Aug 2026 on the Stay Saluda / Paradise
        // Pointe / Treetop Escapes / Inspired Retreats shared account, which
        // was already out of quota before the run started. Stop the account and
        // let the operator retry when the quota resets.
        if (/auth|rate limit|quota|credential|401|403|429/i.test(msg)) {
          console.error(`   ${label}: auth is failing for this account - skipping its remaining ${slices.length - slices.indexOf(m) - 1} month(s) rather than spending more of its daily quota.`);
          break;
        }
        continue;
      }
      // rawData carries _discounts already, because fetchBookings runs the same
      // extraction the live sync does. Re-deriving here would be the second copy
      // the shared helper exists to prevent.
      const withDisc = new Map<string, unknown>();
      for (const b of fetched) {
        const d = b.rawData?._discounts;
        if (Array.isArray(d) && d.length > 0) withDisc.set(b.externalId, d);
      }
      if (withDisc.size === 0) {
        console.log(`   ${m.label}  ${String(fetched.length).padStart(5)} reservations, 0 with discounts`);
        continue;
      }

      const ids = [...withDisc.keys()];
      let written = 0;
      let already = 0;
      // Reservations Guesty returned that we hold no row for. The sync drops
      // bookings whose propertyExternalId does not map to a stored property, so
      // a coupon can exist in Guesty and have nowhere here to live. Counting it
      // is the difference between "nothing to do" and a silent coverage hole.
      const matched = new Set<string>();
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const rows = await selectAll<{ id: string; external_id: string; raw_data: Record<string, unknown> | null }>(
          (lo, hi) =>
            db.from("pms_bookings").select("id, external_id, raw_data")
              .in("tenant_id", tenantIds).in("external_id", chunk)
              .order("id", { ascending: true }).range(lo, hi)
        );
        for (const row of rows) {
          matched.add(row.external_id);
          const next = withDisc.get(row.external_id);
          if (canonical(row.raw_data?._discounts ?? null) === canonical(next)) {
            already++;
            continue;
          }
          if (APPLY) {
            // LOST-UPDATE HAZARD. This is a read-modify-write of a whole jsonb
            // column: anything the 4-hourly PMS sync writes to raw_data between
            // the chunk SELECT above and this UPDATE is discarded. It happened -
            // the 20:01 cron landed inside the 19:57-20:15 run on 19 Aug 2026 and
            // 12 Cohost rows were reverted to a 2-14 day old snapshot. Postgres
            // has no jsonb-merge through PostgREST, so the mitigation is to
            // re-read the row immediately before writing and merge onto THAT,
            // which narrows the window from minutes to milliseconds. It does not
            // close it: do not run this against a tenant while its sync is
            // running (the cron fires every 4h at :01).
            const { data: fresh } = await db
              .from("pms_bookings").select("raw_data").eq("id", row.id).maybeSingle();
            const base = (fresh?.raw_data ?? row.raw_data ?? {}) as Record<string, unknown>;
            if (canonical(base._discounts ?? null) === canonical(next)) {
              already++;
              continue;
            }
            // raw_data ONLY. Nothing else on the row is named, so nothing else
            // can move - not revenue, not status, not property_id, not synced_at.
            const { error: upErr } = await db
              .from("pms_bookings")
              .update({ raw_data: { ...base, _discounts: next } })
              .eq("id", row.id);
            if (upErr) throw new Error(`update ${row.id}: ${upErr.message}`);
          }
          written++;
        }
      }
      grandWritten += written;
      groupWrote += written;
      const missing = ids.length - matched.size;
      grandMissing += missing;
      console.log(
        `   ${m.label}  ${String(fetched.length).padStart(5)} reservations, ` +
          `${String(withDisc.size).padStart(4)} with discounts -> ` +
          `${APPLY ? "wrote" : "would write"} ${written} row(s)` +
          `${already ? `, ${already} already current` : ""}` +
          `${missing ? `, ${missing} NOT STORED LOCALLY` : ""}`
      );
    }

    // The all-time coupon report is cached in Redis for 6h and is normally
    // cleared by the PMS sync that changed the data. This script changes the
    // same data WITHOUT running a sync, so without this the backfilled months
    // would stay invisible to the report - and to the ROI export and public API
    // that read it - for up to six hours after a run that reported success.
    if (APPLY && groupWrote > 0) {
      await invalidateDataCache(...tenantIds.map((id) => couponsCacheKey(id)));
      console.log(`   cache: cleared coupon report for ${tenantIds.length} tenant(s)`);
    }
  }
  console.log(`\n${APPLY ? "Wrote" : "Would write"} ${grandWritten} booking row(s).`);
  if (grandMissing > 0) {
    console.log(
      `${grandMissing} discounted reservation(s) exist in Guesty but have no row here ` +
        `- their property never mapped at sync time, so no backfill can reach them.`
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
