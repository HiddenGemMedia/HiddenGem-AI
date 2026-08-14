import { NextRequest, NextResponse } from "next/server";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { isSuperPlus } from "@/lib/roles";
import {
  CRM_SHEET_ID,
  clientsFrom,
  discoverTabs,
  fetchTab,
  maAssignmentsFrom,
  matchTenant,
  normaliseName,
  tabNamed,
  type MaAssignment,
  type SheetClient,
  type SheetTab,
} from "@/lib/crm-sheet";

export const dynamic = "force-dynamic";

// What the CRM sheet says versus what the platform holds.
//
// ── READ-ONLY, AND THAT IS THE DESIGN, NOT A PHASE ─────────────────────────
// This route makes no writes and must never grow one. Every difference it finds
// has a resolution that costs something outside this codebase: creating a
// tenant provisions a client workspace, deactivating one stops that client's
// reporting, renaming one changes what every other screen calls it. sync-sheet
// is tenant-driven for the same reason - it walks tenants and looks each one up
// in the sheet, and there is no insert path anywhere in it. That is deliberate.
// What was missing was not a writer; it was anybody SAYING the two had drifted.
//
// ── WHY IT READS NINE TABS WHEN THE SYNC READS ONE ─────────────────────────
// `export?format=csv` with no gid returns the first tab. The sync has always
// used that form, so eight tabs have never been read by anything. Two of them
// carry facts the platform is actively wrong about:
//
//   Old Clients   where a churned client goes. Roundhouse Resort & Spa and Pine
//                 Valley Cabins are on it, are still is_active tenants, and were
//                 still counted on Ananya's and Nicole's capacity books.
//   MA Capacity   per-client marketing-assistant assignments, with which of
//                 reels / emails / stories each MA actually runs. The capacity
//                 board could only ever see an MA through the Account Manager
//                 column, which by definition never names one.
//
// ── IT REPORTS ABSENCE AS ABSENCE ──────────────────────────────────────────
// If a tab cannot be found or cannot be read, it appears in `tabsMissing` and
// the sections that depend on it are null rather than empty. An empty list here
// is a claim ("nothing has drifted") and only a successful read may make it.
// That is the same rule the capacity board's own reads follow.

// SUPER-ADMIN, not the dashboard-session gate sync-sheet uses for the same
// document. The two are not the same question: sync-sheet writes assignment
// columns onto tenants that already exist, while this enumerates the whole
// client roster including churn and a client segment most of the company has
// no reason to see, and it names which clients the platform is missing - a list
// that is a fair description of where the business is going. It sits with
// Capacity Access and the staff registry, which are the other three screens
// gated this way, and isSuperPlus reads user_roles fresh on every request so a
// demotion takes effect immediately rather than at the next deploy.
//
// The page at /admin/sheet-reconcile applies the identical test. The page gate
// is not the boundary on its own; this one is, and it is re-checked per request.

type TenantRow = {
  id: string;
  name: string;
  is_active: boolean;
  account_manager: string | null;
  marketing_assistant: string | null;
};

/** A tab we tried to read, and what came back. */
type TabRead = { tab: SheetTab; rows: string[][] } | { tab: null; name: string; error: string };

async function readTab(tabs: SheetTab[], name: string): Promise<TabRead> {
  const tab = tabNamed(tabs, name);
  if (!tab) return { tab: null, name, error: "tab not found in the document" };
  try {
    return { tab, rows: await fetchTab(tab.gid) };
  } catch (e) {
    return { tab: null, name, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function GET(req: NextRequest) {
  if (!(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let tabs: SheetTab[];
  try {
    tabs = await discoverTabs();
  } catch (e) {
    // No tab list means no reconciliation at all. Saying so beats reporting
    // that nothing has drifted.
    return NextResponse.json(
      { error: "Could not read the sheet's tab list", detail: e instanceof Error ? e.message : String(e) },
      { status: 502 }
    );
  }

  const [onboarding, oldClients, mastermind, maCapacity] = await Promise.all([
    readTab(tabs, "Clients - Onboarding"),
    readTab(tabs, "Old Clients"),
    readTab(tabs, "Mastermind Clients"),
    readTab(tabs, "MA Capacity"),
  ]);

  const tabsMissing: { name: string; error: string }[] = [];
  for (const r of [onboarding, oldClients, mastermind, maCapacity]) {
    if (r.tab === null) tabsMissing.push({ name: r.name, error: r.error });
  }

  const { data: tenantData, error: tenantErr } = await getOpsDb()
    .from("tenants")
    .select("id,name,is_active,account_manager,marketing_assistant");
  if (tenantErr) {
    return NextResponse.json(
      { error: "Could not read tenants", detail: tenantErr.message },
      { status: 502 }
    );
  }
  const tenants = (tenantData ?? []) as TenantRow[];
  const activeTenants = tenants.filter((t) => t.is_active);
  const tenantByName = new Map(tenants.map((t) => [normaliseName(t.name), t]));

  const current: SheetClient[] | null =
    onboarding.tab === null ? null : clientsFrom(onboarding.rows, onboarding.tab.name);
  const churned: SheetClient[] | null =
    oldClients.tab === null ? null : clientsFrom(oldClients.rows, oldClients.tab.name);
  // Mastermind's column 3 is Client Name, a person, not a marketing assistant.
  const masterminds: SheetClient[] | null =
    mastermind.tab === null ? null : clientsFrom(mastermind.rows, mastermind.tab.name, { maCol: null });
  const maRows: MaAssignment[] | null =
    maCapacity.tab === null ? null : maAssignmentsFrom(maCapacity.rows);

  const churnedKeys = new Set((churned ?? []).map((c) => normaliseName(c.name)));
  const currentKeys = new Set((current ?? []).map((c) => normaliseName(c.name)));
  const mastermindKeys = new Set((masterminds ?? []).map((c) => normaliseName(c.name)));

  // ── 1. In the sheet, no tenant ────────────────────────────────────────────
  //
  // SPLIT BY WHY, because "no tenant" and "spelled differently in two places"
  // need different actions and the first version of this route conflated them.
  // A client matched on prefix or tokens HAS a tenant; what it does not have is
  // the same name, and that is nameDrift below rather than a missing client.
  const currentMatches = (current ?? []).map((c) => ({ c, m: matchTenant(c.name, tenants) }));
  const matchedTenantIds = new Set(currentMatches.filter((x) => x.m).map((x) => x.m!.tenant.id));

  const sheetClientsWithNoTenant =
    current === null
      ? null
      : currentMatches
          .filter((x) => x.m === null)
          .map((x) => ({
            name: x.c.name,
            accountManager: x.c.accountManager,
            marketingAssistant: x.c.marketingAssistant,
          }));

  const mastermindClientsWithNoTenant =
    masterminds === null
      ? null
      : masterminds
          .filter((c) => matchTenant(c.name, tenants) === null)
          // A mastermind client also on the onboarding tab is already counted
          // above; reporting it twice would overstate the gap.
          .filter((c) => !currentKeys.has(normaliseName(c.name)))
          .map((c) => ({ name: c.name, accountManager: c.accountManager }));

  // ── 2. Churned in the sheet, still active in the platform ─────────────────
  //
  // MATCHED THE SAME WAY SECTION 3 EXCLUDES, and that symmetry is the bug fix.
  // This test used to be an exact key lookup while section 3 excluded anything
  // that matched a churned row even loosely - so a tenant whose Old Clients row
  // is spelled differently ("Delete Apple Mountain Resort" against "Apple
  // Mountain Resort") was excluded there for being churned and omitted here for
  // not being churned, and disappeared from the report altogether. A
  // reconciliation that can silently drop a row is worse than none.
  const activeTenantsOnOldClientsTab =
    churned === null
      ? null
      : activeTenants
          .flatMap((t) => {
            const m = matchTenant(t.name, churned);
            if (!m) return [];
            // Not if it is ALSO a current or mastermind client: a name on two
            // tabs is a client that came back, and the live row governs.
            if (matchedTenantIds.has(t.id)) return [];
            const k = normaliseName(t.name);
            if (currentKeys.has(k) || mastermindKeys.has(k)) return [];
            return [{ name: t.name, accountManager: t.account_manager, oldClientsRow: m.tenant.name }];
          });

  // ── 3. Active tenant on no tab at all ─────────────────────────────────────
  // Excludes any tenant a sheet row already matched by prefix or tokens: the
  // old half of a rename is not a tenant nobody has heard of, it is this
  // tenant, under the name it had before. Without this, every rename appeared
  // twice - once as a missing client and once as an orphan tenant.
  const activeTenantsOnNoTab =
    current === null || churned === null || masterminds === null
      ? null
      : activeTenants
          .filter((t) => !matchedTenantIds.has(t.id))
          .filter((t) => {
            const k = normaliseName(t.name);
            return !currentKeys.has(k) && !churnedKeys.has(k) && !mastermindKeys.has(k);
          })
          .filter((t) => matchTenant(t.name, churned ?? []) === null)
          .map((t) => ({ name: t.name, accountManager: t.account_manager }));

  // ── 4. Marketing assistants the platform cannot see ───────────────────────
  // Reported as assignments rather than as people, because the useful unit is
  // "this MA runs these services for this client" and that is what the capacity
  // board would need to give an MA a real book.
  // `reason` is the whole value here. The first version reported every one of
  // these as tenantExists:false, which read as eleven clients missing from the
  // platform. Most were the same client under a slightly different name in a
  // different tab - Cohost Comapny, Stay Luxe, Dwell - and one report that
  // overstates by an order of magnitude is a report nobody opens twice.
  type MaDrift = {
    client: string;
    marketingAssistant: string;
    accountManager: string | null;
    services: string[];
    /** Why this row is here. The three need different actions, so they are three
     *  values and not a boolean. */
    reason: "no_tenant" | "name_differs" | "marketing_assistant_differs";
    platformClient: string | null;
    storedMarketingAssistant: string | null;
  };

  const maAssignmentsNotInPlatform: MaDrift[] | null =
    maRows === null
      ? null
      : maRows
          .flatMap<MaDrift>((a) => {
            const m = matchTenant(a.client, tenants);
            if (!m) {
              return [{ ...maOut(a), reason: "no_tenant", platformClient: null, storedMarketingAssistant: null }];
            }
            const stored = m.tenant.marketing_assistant;
            const agrees = normaliseName(stored ?? "") === normaliseName(firstName(a.marketingAssistant));
            if (agrees && m.how === "exact") return [];
            return [
              {
                ...maOut(a),
                // A name difference and a disagreeing assistant are different
                // problems; when both are true the assistant is the one to say,
                // because it is the one that changes a capacity number.
                reason: !agrees ? "marketing_assistant_differs" : "name_differs",
                platformClient: m.tenant.name,
                storedMarketingAssistant: stored,
              },
            ];
          });

  // ── 5. Name drift ─────────────────────────────────────────────────────────
  // The sync's update payload writes account_manager, marketing_assistant, tier
  // and type. It does NOT write name, so a client renamed in the sheet keeps its
  // old name in the platform forever while its assignment goes on syncing
  // correctly. These are matched clients, not missing ones - which is why they
  // are reported here and excluded from sheetClientsWithNoTenant.
  const nameDrift =
    current === null
      ? null
      : currentMatches
          .filter((x) => x.m !== null && x.m.how !== "exact")
          .map((x) => ({ platform: x.m!.tenant.name, sheet: x.c.name, matchedOn: x.m!.how }));

  return NextResponse.json({
    sheet: {
      id: CRM_SHEET_ID,
      tabsFound: tabs.map((t) => t.name),
      tabsRead: [onboarding, oldClients, mastermind, maCapacity]
        .filter((r): r is { tab: SheetTab; rows: string[][] } => r.tab !== null)
        .map((r) => r.tab.name),
      tabsMissing,
      // Named so nobody has to infer it from the counts: the sync still reads
      // one tab, and this route does not change that.
      tabsReadBySyncSheet: ["Clients - Onboarding"],
    },
    counts: {
      sheetCurrentClients: current?.length ?? null,
      sheetOldClients: churned?.length ?? null,
      sheetMastermindClients: masterminds?.length ?? null,
      maAssignments: maRows?.length ?? null,
      tenantsTotal: tenants.length,
      tenantsActive: activeTenants.length,
    },
    drift: {
      sheetClientsWithNoTenant,
      mastermindClientsWithNoTenant,
      activeTenantsOnOldClientsTab,
      activeTenantsOnNoTab,
      maAssignmentsNotInPlatform,
      nameDrift,
    },
  });
}

/** The shape every MA row reports, so the three reasons cannot drift apart. */
function maOut(a: MaAssignment) {
  return {
    client: a.client,
    marketingAssistant: a.marketingAssistant,
    accountManager: a.accountManager,
    services: a.services,
  };
}

/** The sheet writes "Lily Phanthavong" where tenants store "Lily". Compared on
 *  the first name only, which is what the registry's own sheet_aliases do. */
function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] ?? full;
}
