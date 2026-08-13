"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, AlertTriangle, Play, Link2Off, Check } from "lucide-react";

// Maintenance screen for capacity_client_map: which Asana board belongs to which
// client (CAPACITY_SCHEMA.md table 8).
//
// THE JOB THIS SCREEN EXISTS FOR is the tail, not the bulk. The matcher in
// src/lib/capacity/client-map.ts resolves every board whose name exactly matches
// a client, and every board that is a unique prefix of one, and it REFUSES the
// rest rather than guessing - a board called "Treetop" prefix-relates to both
// "Treetop Escapes" and "Treetop Hideaways" and neither is a safe answer. What is
// left after that is a queue of boards that need a person, and this screen is that
// queue, ordered by how much open work is riding on each one so the expensive
// decisions come first.
//
// An unresolved board stays visibly unresolved. It gets no row in the table, the
// sweep keeps reporting its work under `asana:<project gid>`, and it stays at the
// top of this queue until somebody decides it. There is no "probably" state.
//
// The error handling copies CapacityPeopleSection deliberately, including the
// part that looks paranoid: `null` means the review is UNKNOWN, never empty. An
// empty queue is a real and meaningful state here (it means every board is
// resolved), so a failed read that rendered as an empty queue would be a false
// statement about the mapping.

type MatchConfidence = "exact" | "prefix" | "manual";

type ClientRecord = { key: string; name: string; tenantId: string | null };

type Proposal = {
  gid: string;
  boardName: string;
  openTasks: number;
  clientKey: string;
  clientName: string;
  tenantId: string | null;
  confidence: "exact" | "prefix";
};

type Refusal = {
  gid: string;
  boardName: string;
  openTasks: number;
  reason: "ambiguous" | "no_match" | "withheld_incomplete" | "loose_prefix";
  candidates: string[];
};

type MappedBoard = {
  gid: string;
  boardName: string;
  openTasks: number;
  clientName: string | null;
  confidence: MatchConfidence | null;
  manualOverride: boolean;
  note: string | null;
};

type Review = {
  mapped: MappedBoard[];
  matchable: Proposal[];
  needsAHuman: Refusal[];
  clients: ClientRecord[];
  boardsSeen: number;
  unresolvedOpenTasks: number;
  provenanceColumnsLive: boolean;
  warnings: string[];
};

type RunResult = {
  written: number;
  preservedManual: string[];
  unchanged: number;
  errors: string[];
  proposed: number;
  refused: number;
};

const H = { "X-Dashboard-Session": "1" };
const BASE = "/api/v1/admin/capacity-client-map";

type Outcome = {
  review: Review | null;
  result: RunResult | null;
  err: string | null;
  /** undefined = the server never said. See writeBanner. */
  written?: boolean;
};

/** One request, one honest outcome. `review: null` on any failure. */
async function call(url: string, init: RequestInit, failMsg: string): Promise<Outcome> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => null)) as
      | { review?: Review; result?: RunResult; error?: string; written?: boolean }
      | null;
    if (!res.ok || !body || !body.review) {
      return {
        review: null,
        result: body?.result ?? null,
        err: `${failMsg}: ${body?.error ?? `HTTP ${res.status}`}`,
        written: body?.written,
      };
    }
    return { review: body.review, result: body.result ?? null, err: null };
  } catch (e) {
    // A network fault on a mutation is the ambiguous case: the request may or may
    // not have reached the server, so `written` stays undefined rather than
    // claiming nothing changed.
    return {
      review: null,
      result: null,
      err: `${failMsg}: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** Three server states, three different sentences, and undefined is NOT "no". */
function writeBanner(r: Outcome, saved: string): string | null {
  if (r.err === null) return null;
  if (r.written === false) return `${r.err}. Nothing was changed.`;
  if (r.written === true) {
    return `${r.err}. The change DID save - ${saved}. Only the list below could not be re-read, so it is hidden rather than shown stale.`;
  }
  return `${r.err}. The server did not say whether the change saved, so the mapping is unknown until the list below loads.`;
}

function whyLine(r: Refusal): string {
  if (r.reason === "ambiguous") {
    return `More than one client answers to this name, so nothing was written: ${r.candidates.join(", ")}.`;
  }
  if (r.reason === "withheld_incomplete") {
    return `One client answered (${r.candidates.join(", ")}) but the client list was read only in part this run, so the match was withheld. A name looks unique the moment the client that made it ambiguous is missing.`;
  }
  if (r.reason === "loose_prefix") {
    return `One client answered (${r.candidates.join(", ")}) and the only thing it shares with this board is the middle of a word, or a name too short to mean anything. "Stay" starts "Staybridge Suites" without being any part of it, so this is a refusal rather than a mapping. Map it by hand if it is right.`;
  }
  return "No client answers to this name. Usually an internal board, or a client with no record in tenants yet.";
}

export default function CapacityClientMapSection() {
  const [review, setReview] = useState<Review | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<RunResult | null>(null);
  const [pick, setPick] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const r = await call(BASE, { headers: H, cache: "no-store" }, "Could not read the client map");
    setReview(r.review);
    setErr(r.err);
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Inlined rather than calling load(), for the reason CapacityPeopleSection
    // states: the React compiler lint rule treats "effect calls a function that
    // setStates" as a cascading render even when every write is behind an await,
    // and the cancellation flag it makes room for matters here - two reads can be
    // in flight (mount, then a run) and applying the slower one last would put an
    // older queue on screen than the one already there.
    (async () => {
      const r = await call(BASE, { headers: H, cache: "no-store" }, "Could not read the client map");
      if (cancelled) return;
      setReview(r.review);
      setErr(r.err);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function applyWrite(r: Outcome, saved: string) {
    if (r.err === null) {
      setReview(r.review);
    } else if (r.written !== false) {
      // Unknown beats stale. A queue left on screen after a write that may have
      // landed is a claim about mappings we can no longer stand behind.
      setReview(null);
    }
    setErr(writeBanner(r, saved));
    setBusy(null);
  }

  async function runMatcher() {
    setBusy("run");
    setErr(null);
    setLastRun(null);
    const r = await call(
      BASE,
      { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ action: "run" }) },
      "The match run failed"
    );
    setLastRun(r.result);
    applyWrite(r, "the boards it was sure of were mapped");
  }

  async function mapBoard(row: Refusal | Proposal, clientKey: string) {
    const client = review?.clients.find((c) => c.key === clientKey);
    if (!client) return;
    setBusy(row.gid);
    setErr(null);
    const r = await call(
      BASE,
      {
        method: "POST",
        headers: { ...H, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "map",
          gid: row.gid,
          boardName: row.boardName,
          clientKey: client.key,
          clientName: client.name,
          tenantId: client.tenantId,
        }),
      },
      `Mapping ${row.boardName || row.gid} failed`
    );
    applyWrite(r, `${row.boardName || row.gid} now maps to ${client.name}`);
  }

  async function unmap(row: MappedBoard) {
    setBusy(row.gid);
    setErr(null);
    const r = await call(
      `${BASE}?gid=${encodeURIComponent(row.gid)}`,
      { method: "DELETE", headers: H },
      `Could not unmap ${row.boardName || row.gid}`
    );
    applyWrite(r, `${row.boardName || row.gid} is back in the queue`);
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">
          Asana boards to clients
        </h2>
        <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-slate-600">
          Every board whose name matches a client exactly, or is a unique prefix of one, is matched
          automatically. Everything else is <span className="font-medium text-slate-700">refused</span>{" "}
          rather than guessed: a board called{" "}
          <span className="font-medium text-slate-700">Treetop</span> relates to both{" "}
          <span className="font-medium text-slate-700">Treetop Escapes</span> and{" "}
          <span className="font-medium text-slate-700">Treetop Hideaways</span>, and neither is a safe
          answer. A board nobody has resolved keeps reporting its work under its own project name,
          which is true and not very useful, and stays at the top of the queue below until somebody
          decides it. Nothing here runs on a schedule.
        </p>
      </div>

      {review !== null && (
        <div className="flex flex-wrap gap-3">
          <Stat label="Boards with open work" value={String(review.boardsSeen)} />
          <Stat label="Mapped" value={String(review.mapped.length)} />
          <Stat label="Ready to match" value={String(review.matchable.length)} />
          <Stat
            label="Need a person"
            value={String(review.needsAHuman.length)}
            warn={review.needsAHuman.length > 0}
            hint="Ambiguous, or matching no client at all. Ordered by open tasks."
          />
          <Stat
            label="Open tasks unresolved"
            value={String(review.unresolvedOpenTasks)}
            warn={review.unresolvedOpenTasks > 0}
            hint="Work currently counted against a project rather than against a client."
          />
        </div>
      )}

      {review !== null && review.warnings.length > 0 && (
        <div className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          {/* amber-700, not amber-600. This icon is a graphic under SC 1.4.11 and needs
              3:1; amber-600 is 3.09:1 on white but 2.92:1 on the slate-100 this file also
              paints, and the proof bounds every colour against every surface rather than
              against the one it happens to sit on today. */}
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700" />
          <div className="text-[12.5px] leading-relaxed text-amber-900">
            <span className="font-semibold">This answer is not complete.</span>
            <ul className="mt-1.5 space-y-1">
              {review.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {err && <p className="text-[12px] font-medium leading-relaxed text-red-700">{err}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={runMatcher}
          disabled={busy !== null || review === null}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#2f66e5] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1f54cf] disabled:opacity-40"
        >
          {busy === "run" ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
          Run the matcher
        </button>
        <button
          onClick={() => {
            setLoading(true);
            void load();
          }}
          className="inline-flex min-h-[36px] items-center rounded-xl px-3 py-2 text-[13px] font-medium text-slate-600 transition-colors hover:text-slate-800"
        >
          Reload
        </button>
        {/* The result of the last run, stated as four separate numbers rather than
            one. "Wrote 12" alone hides the two decisions it deliberately left
            alone and the nine it refused, and those are the interesting halves. */}
        {lastRun && (
          <p className="text-[12px] leading-relaxed text-slate-600">
            Wrote <span className="font-semibold text-slate-800">{lastRun.written}</span>, left{" "}
            <span className="font-semibold text-slate-800">{lastRun.preservedManual.length}</span>{" "}
            manual {lastRun.preservedManual.length === 1 ? "decision" : "decisions"} alone,{" "}
            <span className="font-semibold text-slate-800">{lastRun.unchanged}</span> already
            correct, refused{" "}
            <span className="font-semibold text-slate-800">{lastRun.refused}</span>.
            {lastRun.errors.length > 0 ? ` Errors: ${lastRun.errors.join(" | ")}` : ""}
          </p>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white py-12">
          <Loader2 size={18} className="animate-spin text-[#2f66e5]" />
        </div>
      ) : review === null ? (
        // Unknown, NOT empty.
        <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white px-5 py-12 text-center text-[13px] text-slate-600">
          The client map could not be read, so it is not shown. This is not the same as it being
          empty. Nothing has been changed.
        </div>
      ) : (
        <>
          {/* ── the queue ─────────────────────────────────────────────────── */}
          <Panel
            title="Needs a person"
            body="These boards were refused, not missed. Heaviest first: the number is open tasks currently counted against a project rather than against a client."
          >
            {review.needsAHuman.length === 0 ? (
              <p className="px-4 py-6 text-[12.5px] leading-relaxed text-slate-600">
                Every board with open work either resolves to a client or has already been decided.
                {review.boardsSeen === 0
                  ? " Although no board has been seen at all yet, which is what the warning above is about."
                  : ""}
              </p>
            ) : (
              <ul className="divide-y divide-[rgba(211,223,244,0.55)]">
                {review.needsAHuman.map((r) => (
                  <li key={r.gid} className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium text-slate-900">
                        {r.boardName || "(a board with no name)"}
                      </span>
                      <span className="font-mono text-[11.5px] text-slate-600">{r.gid}</span>
                      <span className="text-[11.5px] font-semibold text-amber-700">
                        {r.openTasks} open {r.openTasks === 1 ? "task" : "tasks"}
                      </span>
                    </div>
                    <p className="mt-1 max-w-3xl text-[12px] leading-relaxed text-slate-600">
                      {whyLine(r)}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <label className="sr-only" htmlFor={`client-${r.gid}`}>
                        Client for {r.boardName || r.gid}
                      </label>
                      <select
                        id={`client-${r.gid}`}
                        value={pick[r.gid] ?? ""}
                        disabled={busy !== null}
                        onChange={(e) => setPick((p) => ({ ...p, [r.gid]: e.target.value }))}
                        className="min-h-[32px] min-w-[220px] rounded-lg border border-[rgba(211,223,244,0.92)] bg-white px-2 py-1 text-[12.5px] text-slate-900 outline-none transition-colors focus:border-[#2f66e5]"
                      >
                        <option value="">Choose a client...</option>
                        {review.clients.map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => mapBoard(r, pick[r.gid] ?? "")}
                        disabled={busy !== null || !(pick[r.gid] ?? "")}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[rgba(211,223,244,0.92)] bg-white px-3 py-1 text-[12px] font-semibold text-slate-700 transition-colors hover:border-[#2f66e5] hover:text-[#2f66e5] disabled:opacity-40"
                      >
                        {busy === r.gid ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Check size={12} />
                        )}
                        Map it
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {/* ── what the next run would do ────────────────────────────────── */}
          {review.matchable.length > 0 && (
            <Panel
              title="Ready to match"
              body="The matcher is sure of these. Nothing is written until you press Run, and a board a person has already decided is never overwritten by a run."
            >
              <ul className="divide-y divide-[rgba(211,223,244,0.55)]">
                {review.matchable.map((p) => (
                  <li key={p.gid} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                    <span className="font-medium text-slate-900">{p.boardName}</span>
                    <span aria-hidden="true" className="text-slate-600">
                      &rarr;
                    </span>
                    <span className="text-slate-800">{p.clientName}</span>
                    <Badge>{p.confidence}</Badge>
                    <span className="ml-auto text-[11.5px] text-slate-600">
                      {p.openTasks} open {p.openTasks === 1 ? "task" : "tasks"}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          {/* ── what is already decided ───────────────────────────────────── */}
          <Panel
            title="Mapped"
            body="A board with no open tasks reads as 0 here: the board list comes from the sweep's open-task mirror, so a quiet board is mapped but invisible to the counter."
          >
            {review.mapped.length === 0 ? (
              <p className="px-4 py-6 text-[12.5px] leading-relaxed text-slate-600">
                Nothing is mapped yet, so every board reports its work under its own project name.
              </p>
            ) : (
              <ul className="divide-y divide-[rgba(211,223,244,0.55)]">
                {review.mapped.map((m) => (
                  <li key={m.gid} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                    <span className="font-medium text-slate-900">
                      {m.boardName || <span className="font-mono text-[11.5px]">{m.gid}</span>}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      &rarr;
                    </span>
                    <span className="text-slate-800">{m.clientName ?? "(no client name stored)"}</span>
                    <Badge>{m.confidence ?? "unlabelled"}</Badge>
                    {m.manualOverride && <Badge>decided by a person</Badge>}
                    <span className="text-[11.5px] text-slate-600">
                      {m.openTasks} open {m.openTasks === 1 ? "task" : "tasks"}
                    </span>
                    <button
                      onClick={() => unmap(m)}
                      disabled={busy !== null}
                      aria-label={`Unmap ${m.boardName || m.gid}`}
                      title="The board goes straight back into the queue and its work reports under its own project name again."
                      className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 transition-colors hover:text-red-700 disabled:opacity-40"
                    >
                      {busy === m.gid ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Link2Off size={12} />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}

      <p className="max-w-3xl text-[12px] leading-relaxed text-slate-600">
        Boards come from the sweep&apos;s open-task mirror, so a board with no open work does not
        appear at all - it is also not a board that needs mapping this week, because nothing would be
        attributed through it. One task can sit on several boards, so it is counted once against each
        of them and the totals here add up to more than the workspace holds; that is the right unit
        for the question &ldquo;how much rides on this board&rdquo; and the wrong one for
        &ldquo;how many tasks are there&rdquo;. Clients come from the platform&apos;s own client records, which the CRM
        sheet sync fills in every four hours. A client on the sheet with no record here cannot be
        matched, and the fix for that is to create the client, not to invent a mapping.
      </p>
    </div>
  );
}

function Panel({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  children: React.ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)]">
      <div className="border-b border-[rgba(211,223,244,0.92)] bg-slate-50/60 px-4 py-3">
        <h3 className="text-[13px] font-semibold text-slate-800">{title}</h3>
        <p className="mt-0.5 max-w-3xl text-[11.5px] leading-relaxed text-slate-600">{body}</p>
      </div>
      {children}
    </div>
  );
}

/* slate-600 on slate-100, not slate-500: slate-500 there is 4.35:1, which is
   under WCAG 2.2 AA's 4.5:1 for text. It is the same pair that made an inactive
   registry row fail one screen over. */
function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex min-h-[20px] items-center rounded-md bg-slate-100 px-1.5 text-[10.5px] font-medium uppercase tracking-wide text-slate-600">
      {children}
    </span>
  );
}

function Stat({
  label,
  value,
  warn,
  hint,
}: {
  label: string;
  value: string;
  warn?: boolean;
  hint?: string;
}) {
  return (
    <div
      className={`rounded-xl border px-4 py-3 ${
        warn ? "border-amber-200 bg-amber-50" : "border-[rgba(211,223,244,0.92)] bg-white"
      }`}
      title={hint}
    >
      <div className={`text-[20px] font-semibold ${warn ? "text-amber-700" : "text-slate-900"}`}>
        {value}
      </div>
      {/* slate-600, not slate-500: slate-500 is 4.35:1 on the slate-100 this file
         paints, and the bound in scripts/capacity-registry-proof.ts A8 judges a
         colour against every light surface in the file rather than the one it is
         on today. */}
      <div className="text-[11.5px] text-slate-600">{label}</div>
    </div>
  );
}
