"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, HelpCircle, Loader2, RefreshCw } from "lucide-react";

// Where the CRM sheet and the platform disagree.
//
// ── THE ONE RULE THIS SCREEN EXISTS TO OBEY ────────────────────────────────
// An empty list is a CLAIM - "nothing has drifted" - and only a successful read
// may make it. The route returns `null` for any section whose tab it could not
// read, and null and [] must never render the same, because the difference is
// "we checked and it is clean" against "we could not check". Every list below
// goes through <Finding>, which takes `rows: T[] | null` and renders three
// distinct states. There is no path that turns a null into a zero.
//
// That is the same rule the capacity board's reads follow, and it is the rule
// this screen would be most tempting to break: a dashboard of green ticks is
// exactly what somebody wants to see, and a green tick over an unread tab is a
// lie that stops anybody looking again.
//
// ── READ-ONLY ──────────────────────────────────────────────────────────────
// Nothing here writes. Every difference it names has a resolution that costs
// something outside this codebase - creating a tenant provisions a client
// workspace, deactivating one stops that client's reporting - so this screen
// reports and the human decides. No button on it may ever change data.

type Client = { name: string; accountManager: string | null; marketingAssistant?: string | null };
type ChurnRow = { name: string; accountManager: string | null; oldClientsRow: string };
type OrphanRow = { name: string; accountManager: string | null };
type DriftRow = { platform: string; sheet: string; matchedOn: string };
type MaRow = {
  client: string;
  marketingAssistant: string;
  accountManager: string | null;
  services: string[];
  reason: "no_tenant" | "name_differs" | "marketing_assistant_differs";
  platformClient: string | null;
  storedMarketingAssistant: string | null;
};

export type Report = {
  sheet: {
    id: string;
    tabsFound: string[];
    tabsRead: string[];
    tabsMissing: { name: string; error: string }[];
    tabsReadBySyncSheet: string[];
  };
  counts: {
    sheetCurrentClients: number | null;
    sheetOldClients: number | null;
    sheetMastermindClients: number | null;
    maAssignments: number | null;
    tenantsTotal: number;
    tenantsActive: number;
  };
  drift: {
    sheetClientsWithNoTenant: Client[] | null;
    mastermindClientsWithNoTenant: Client[] | null;
    activeTenantsOnOldClientsTab: ChurnRow[] | null;
    activeTenantsOnNoTab: OrphanRow[] | null;
    maAssignmentsNotInPlatform: MaRow[] | null;
    nameDrift: DriftRow[] | null;
  };
};

/** null means the fetch itself failed; the caller renders that, not an empty page. */
type Load = { report: Report; err: null } | { report: null; err: string };

async function loadReport(): Promise<Load> {
  let res: Response;
  let text: string;
  try {
    res = await fetch("/api/v1/admin/sheet-reconcile", {
      headers: { "X-Dashboard-Session": "1" },
      cache: "no-store",
    });
    text = await res.text();
  } catch (e) {
    // A gateway that ate the response tells us nothing about the sheet.
    return { report: null, err: e instanceof Error ? e.message : String(e) };
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* non-JSON body: fall through to the status-based message */
  }
  const asRecord = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (!res.ok) {
    const detail = typeof asRecord?.detail === "string" ? ` ${asRecord.detail}` : "";
    const err = typeof asRecord?.error === "string" ? asRecord.error : `HTTP ${res.status}`;
    return { report: null, err: `${err}.${detail}` };
  }
  if (!asRecord || typeof asRecord.drift !== "object") {
    return { report: null, err: "The reconciliation returned a body this screen does not recognise." };
  }
  return { report: body as Report, err: null };
}

export default function SheetReconcileSection() {
  const [state, setState] = useState<Load | null>(null);
  const [loading, setLoading] = useState(true);

  const run = useCallback(async () => {
    setLoading(true);
    try {
      setState(await loadReport());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    run();
  }, [run]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">Sheet reconciliation</h2>
          <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-slate-600">
            What the client management sheet says, against what the platform holds. This screen{" "}
            <span className="font-medium">only reads</span>: every difference below is resolved by a person, because
            creating a client provisions a workspace and retiring one stops that client&rsquo;s reporting.
          </p>
        </div>
        <button
          onClick={run}
          disabled={loading}
          className="inline-flex min-h-[44px] flex-shrink-0 items-center gap-2 rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-4 text-[13px] font-semibold text-slate-700 transition-colors hover:border-[#2f66e5] hover:text-[#2f66e5] disabled:opacity-40"
        >
          {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          {loading ? "Reading the sheet" : "Re-read"}
        </button>
      </div>

      {loading && state === null ? (
        <div className="flex justify-center py-16">
          <Loader2 size={20} className="animate-spin text-[#2f66e5]" />
        </div>
      ) : state === null ? null : state.err !== null ? (
        // THE WHOLE READ FAILED. No counts, no lists, no ticks - none of them
        // would be true, and a screen that renders reassuring zeroes over a
        // failed read is the exact failure this file is built to avoid.
        <div className="rounded-2xl border border-red-200 bg-red-50/60 px-5 py-6">
          <p className="text-[13px] font-semibold text-red-900">The reconciliation could not be read.</p>
          <p className="mt-1.5 max-w-[70ch] text-[12px] leading-relaxed text-red-800">{state.err}</p>
          <p className="mt-2 max-w-[70ch] text-[12px] leading-relaxed text-red-800">
            Nothing is being claimed about the sheet or the platform. This is not the same as
            &ldquo;no differences&rdquo;, and it must not be read as one.
          </p>
        </div>
      ) : (
        <ReportBody report={state.report} />
      )}
    </div>
  );
}

// EXPORTED so it can be really rendered in a proof. The default export above
// fetches in an effect, and a static render of it only ever produces the
// spinner - so the three-state contract this file exists to keep would have
// been asserted by reading the source rather than by rendering it. This is the
// pure half: hand it a report, get the markup.
export function ReportBody({ report }: { report: Report }) {
  const { sheet, counts, drift } = report;
  const unread = sheet.tabsFound.filter((t) => !sheet.tabsRead.includes(t));

  return (
    <div className="space-y-6">
      {/* Which tabs were read. Stated first, because every list below is only
          as trustworthy as the tabs behind it. */}
      <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white p-5 shadow-[0_4px_24px_rgba(15,23,42,0.06)]">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-[14px] font-semibold text-slate-900">
            {sheet.tabsFound.length} tabs in the document, {sheet.tabsRead.length} read here
          </h3>
          <span className="text-[12px] text-slate-600">
            the sync reads {sheet.tabsReadBySyncSheet.length}: {sheet.tabsReadBySyncSheet.join(", ")}
          </span>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {sheet.tabsFound.map((t) => {
            const read = sheet.tabsRead.includes(t);
            return (
              <span
                key={t}
                className={
                  read
                    ? "rounded-full border border-[#2f66e5] px-2.5 py-1 text-[11px] font-medium text-[#1f54cf]"
                    : "rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-[11px] text-slate-600"
                }
              >
                {t}
              </span>
            );
          })}
        </div>
        {unread.length > 0 && (
          <p className="mt-3 max-w-[70ch] text-[12px] leading-relaxed text-slate-600">
            Dashed tabs are not read by anything. Nothing on this screen describes them.
          </p>
        )}
        {sheet.tabsMissing.length > 0 && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-3">
            <p className="text-[12px] font-semibold text-amber-900">
              {sheet.tabsMissing.length} expected {sheet.tabsMissing.length === 1 ? "tab was" : "tabs were"} not read
            </p>
            <ul className="mt-1 space-y-0.5">
              {sheet.tabsMissing.map((m) => (
                <li key={m.name} className="text-[12px] leading-relaxed text-amber-900">
                  <span className="font-medium">{m.name}</span>: {m.error}
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-[12px] leading-relaxed text-amber-900">
              The findings that depend on {sheet.tabsMissing.length === 1 ? "it" : "them"} say so below rather than
              reporting nothing.
            </p>
          </div>
        )}
      </div>

      {/* Counts. Each one can be null on its own if its tab failed. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Count label="Current clients" value={counts.sheetCurrentClients} note="sheet" />
        <Count label="Old clients" value={counts.sheetOldClients} note="sheet" />
        <Count label="Mastermind" value={counts.sheetMastermindClients} note="sheet" />
        <Count label="MA assignments" value={counts.maAssignments} note="sheet" />
        <Count label="Tenants" value={counts.tenantsTotal} note="platform" />
        <Count label="Active tenants" value={counts.tenantsActive} note="platform" />
      </div>

      <Finding
        title="In the sheet, not in the platform"
        blurb="A client with a row in the sheet and no tenant record. Their Asana work still reaches the capacity board, but at a default weight, because nothing knows their services, tier or property count."
        rows={drift.sheetClientsWithNoTenant}
        unreadBecause="Clients - Onboarding"
        render={(c: Client) => (
          <Row
            key={c.name}
            main={c.name}
            side={[c.accountManager ? `AM ${c.accountManager}` : "no account manager", c.marketingAssistant ? `MA ${c.marketingAssistant}` : null]}
          />
        )}
      />

      <Finding
        title="Mastermind clients not in the platform"
        blurb="A second client segment on its own tab, with its own account managers. None of these have a tenant record."
        rows={drift.mastermindClientsWithNoTenant}
        unreadBecause="Mastermind Clients"
        render={(c: Client) => (
          <Row key={c.name} main={c.name} side={[c.accountManager ? `AM ${c.accountManager}` : "no account manager"]} />
        )}
      />

      <Finding
        title="Retired in the sheet, still active here"
        blurb="These sit on the Old Clients tab and are still active tenants, so they are still counted as clients - including on the capacity board."
        rows={drift.activeTenantsOnOldClientsTab}
        unreadBecause="Old Clients"
        render={(c: ChurnRow) => (
          <Row
            key={c.name}
            main={c.name}
            side={[c.accountManager ? `AM ${c.accountManager}` : "no account manager", `Old Clients row: ${c.oldClientsRow}`]}
          />
        )}
      />

      <Finding
        title="Active here, on no tab at all"
        blurb="An active tenant that appears on none of the three client tabs. Its assignment cannot sync, so it keeps whatever it last had."
        rows={drift.activeTenantsOnNoTab}
        unreadBecause="Clients - Onboarding, Old Clients or Mastermind Clients"
        render={(c: OrphanRow) => (
          <Row key={c.name} main={c.name} side={[c.accountManager ? `AM ${c.accountManager}` : "no account manager"]} />
        )}
      />

      <Finding
        title="Named differently in the two places"
        blurb="The sync writes account manager, assistant, tier and type - never the name. So a client renamed in the sheet keeps its old name here for good, while its assignment goes on syncing correctly."
        rows={drift.nameDrift}
        unreadBecause="Clients - Onboarding"
        render={(d: DriftRow) => (
          <Row
            key={`${d.platform}->${d.sheet}`}
            main={
              <>
                <span className="text-slate-500">{d.platform}</span>
                <span className="mx-2 text-slate-400" aria-hidden="true">
                  &rarr;
                </span>
                <span>{d.sheet}</span>
              </>
            }
            side={[`matched on ${d.matchedOn}`]}
          />
        )}
      />

      <Finding
        title="Marketing assistant assignments the platform cannot see"
        blurb="The MA Capacity tab says which assistant runs which services for which client. Nothing has ever read it, which is why every marketing assistant matches zero clients on the capacity board."
        rows={drift.maAssignmentsNotInPlatform}
        unreadBecause="MA Capacity"
        render={(a: MaRow) => (
          <Row
            key={`${a.client}-${a.marketingAssistant}`}
            main={a.client}
            side={[
              `MA ${a.marketingAssistant}`,
              a.accountManager ? `AM ${a.accountManager}` : null,
              a.services.length ? a.services.join(", ") : "no service marked yes",
            ]}
            tag={MA_REASON[a.reason]}
            tagTone={a.reason === "no_tenant" ? "red" : "amber"}
            extra={
              a.reason === "marketing_assistant_differs"
                ? `platform has ${a.storedMarketingAssistant ?? "nobody"}${a.platformClient ? ` on "${a.platformClient}"` : ""}`
                : a.platformClient
                  ? `platform calls it "${a.platformClient}"`
                  : null
            }
          />
        )}
      />
    </div>
  );
}

// ── THE BADGE BORDERS, AND WHY THEY ARE NOT A CONTRAST FAILURE ─────────────
// red-300, amber-300 and emerald-300 on white measure 1.90, 1.44 and 1.52,
// which is well under 3:1. They are not held to it, and the reason is that SC
// 1.4.11 applies to visual information REQUIRED to identify a component or its
// state. Every badge here states its state in words - "none", "not checked",
// or a count - beside an icon, at 9.16, 8.75 and 9.23 against its own fill. The
// border carries nothing the text does not, so it is decoration, and darkening
// it to clear a bar it is not held to would make the screen louder for no gain.
//
// The same reasoning is why colour is never the sole carrier here, which is SC
// 1.4.1: a reader who sees no colour at all still gets "not checked" in words.
// Measured with the same script as the capacity status dots; if a badge ever
// loses its text, this note stops applying and the border becomes load-bearing.
const MA_REASON: Record<MaRow["reason"], string> = {
  no_tenant: "no client record",
  name_differs: "different name here",
  marketing_assistant_differs: "different assistant here",
};

/**
 * A count that can be unknown. The dash is not 0 and must not read as 0.
 *
 * ── TWO THINGS MEASURED HERE ───────────────────────────────────────────────
 * The dash was slate-400, which is 2.56:1 on white. It is the ONLY visual
 * carrier of "this was not read", so it is not decoration, and 2.56 misses even
 * the 3:1 large-text floor - never mind 4.5:1 if a browser treats 22px 600 as
 * body text. slate-600 is 7.58:1 and clears both.
 *
 * And the word is in the DOM, not only in a title attribute. `title` is not
 * exposed on touch, is inconsistently announced, and was the only place this
 * screen said "not read" for a figure whose whole point is that it is unknown.
 * The dash is aria-hidden and the words sit beside it in sr-only text, so the
 * meaning survives without the glyph being read out as punctuation.
 */
function Count({ label, value, note }: { label: string; value: number | null; note: string }) {
  return (
    <div className="rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3.5 py-3">
      <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-slate-600">{label}</div>
      <div className="mt-0.5 text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-slate-900">
        {value === null ? (
          <span className="text-slate-600">
            <span aria-hidden="true">&mdash;</span>
            <span className="sr-only">not read</span>
          </span>
        ) : (
          value
        )}
      </div>
      <div className="text-[11px] text-slate-600">{note}</div>
    </div>
  );
}

/**
 * One finding, in exactly three states.
 *
 *   null   the tab behind it was not read. Says so, and says which tab.
 *   []     read, and clean. This is the ONLY path that may show a tick.
 *   rows   read, and here is what differs.
 *
 * Generic so each finding keeps its own row type and the render function is
 * type-checked against it - a list rendered with the wrong shape would still
 * compile if these were all `unknown[]`.
 */
function Finding<T>({
  title,
  blurb,
  rows,
  unreadBecause,
  render,
}: {
  title: string;
  blurb: string;
  rows: T[] | null;
  unreadBecause: string;
  render: (row: T) => React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)]">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-[rgba(211,223,244,0.5)] px-5 py-4">
        <h3 className="text-[14px] font-semibold text-slate-900">{title}</h3>
        <span
          className={
            rows === null
              ? "inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900"
              : rows.length === 0
                ? "inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900"
                : "inline-flex items-center gap-1.5 rounded-full border border-red-300 bg-red-50 px-2.5 py-0.5 text-[11px] font-semibold text-red-900"
          }
        >
          {rows === null ? (
            <>
              <HelpCircle size={12} aria-hidden="true" /> not checked
            </>
          ) : rows.length === 0 ? (
            <>
              <CheckCircle2 size={12} aria-hidden="true" /> none
            </>
          ) : (
            <>
              <AlertTriangle size={12} aria-hidden="true" /> {rows.length}
            </>
          )}
        </span>
        <p className="w-full max-w-[80ch] text-[12px] leading-relaxed text-slate-600">{blurb}</p>
      </div>

      {rows === null ? (
        <p className="px-5 py-5 text-[12px] leading-relaxed text-amber-900">
          Not checked. <span className="font-medium">{unreadBecause}</span> could not be read this run, so nothing is
          being claimed here in either direction. This is not &ldquo;none&rdquo;.
        </p>
      ) : rows.length === 0 ? (
        <p className="px-5 py-5 text-[12px] text-slate-600">
          Checked, and nothing differs.
        </p>
      ) : (
        <ul className="divide-y divide-[rgba(211,223,244,0.5)]">{rows.map((r) => render(r))}</ul>
      )}
    </section>
  );
}

function Row({
  main,
  side,
  tag,
  tagTone,
  extra,
}: {
  main: React.ReactNode;
  side: (string | null)[];
  tag?: string;
  tagTone?: "red" | "amber";
  extra?: string | null;
}) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-3">
      <span className="min-w-0 flex-1 text-[13px] font-medium text-slate-900">{main}</span>
      {tag && (
        <span
          className={
            tagTone === "red"
              ? "rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-900"
              : "rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900"
          }
        >
          {tag}
        </span>
      )}
      <span className="text-[12px] text-slate-600">{side.filter(Boolean).join(" · ")}</span>
      {extra && <span className="w-full text-[12px] text-slate-600">{extra}</span>}
    </li>
  );
}
