"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Trash2, AlertTriangle, X, UserPlus } from "lucide-react";

// Maintenance screen for the email-keyed staff registry (PLAN section 7).
//
// The one job this screen exists for: entering how the CRM sheet spells each
// person. Asana supplies emails, names and gids in a single API call and
// migration 00086 seeds all of it. Nothing supplies the sheet spelling, and
// "Anna" for Ananya Arora is the reason the whole registry exists. So the
// aliases column is the widest thing here and everything else stays out of its
// way.
//
// The error handling copies AccessListSection in ApiAdminView.tsx deliberately,
// including the part that looks paranoid: `null` means the registry is UNKNOWN,
// never empty. An empty registry is a real and meaningful state on this screen
// (every Asana assignee and every sheet name unresolved), so a failed read that
// rendered as an empty table would be a false statement about who works here.

type Person = {
  email: string;
  displayName: string;
  asanaGid: string | null;
  sheetAliases: string[];
  roleTitle: string | null;
  active: boolean;
  onCapacityBoard: boolean;
};

type Collision = { alias: string; emails: string[] };

/**
 * Somebody holding open Asana work whom this registry does not know, as
 * /api/v1/admin/capacity-people reports them.
 *
 * `count` is OPEN TASKS, not occurrences. One unregistered hire holding sixty
 * tasks is one line saying sixty, which is the whole reason the tally on the
 * server deduplicates: sixty identical warnings is how a real one gets ignored.
 * `contexts` holds the name Asana has for them, which is a starting point for
 * the Display name box and nothing more - it is not evidence that the person
 * belongs to us.
 */
type Unregistered = { reason: string; query: string; count: number; contexts: string[] };

/**
 * The sweep's one row that is not a person, as src/lib/capacity/people.ts
 * describes it. Read UnattributedLoad there before changing anything here.
 *
 * The short version: Asana's task parser records "no assignee" and "an assignee
 * whose account carries no email address" identically, as a null email, so both
 * land in one bucket whose gid and name come from whichever task was seen first.
 * It cannot be split from this side. Registering somebody will not clear it, and
 * this card says so rather than offering a Register button that would attribute
 * the entire unassigned pile - 917 open tasks on this workspace - to one name.
 */
type Unattributed = {
  openTasks: number;
  containsNamedAccount: boolean;
  sampleGid: string | null;
  sampleName: string | null;
};

type UnregisteredBlock =
  | {
      status: "ok";
      people: Unregistered[];
      unattributed: Unattributed | null;
      sweptAt: string | null;
    }
  | { status: "unavailable"; reason: string };

// The two titles PLAN 7a hardcodes. Mirrored from src/lib/capacity/people.ts so
// this screen shows what the board will actually show, rather than showing an
// empty override box against Dustin and inviting someone to "fix" it.
const HARDCODED_TITLES: Record<string, string> = {
  "dustin@hiddengem.media": "CEO",
  "gillian@hiddengem.media": "Operations Manager",
};

const H = { "X-Dashboard-Session": "1" };
const BASE = "/api/v1/admin/capacity-people";

type Outcome = {
  people: Person[] | null;
  collisions: Collision[];
  /** null = this response carried no answer about it, so the last one stands. */
  unregistered: UnregisteredBlock | null;
  err: string | null;
  /** undefined = the server never said. See writeBanner. */
  written?: boolean;
};

/**
 * One request, one honest outcome.
 *
 * A non-2xx body is read for `error` and `written` before anything is decided.
 * `people: null` on any failure, so a caller can never mistake a fault for an
 * empty registry.
 */
async function call(url: string, init: RequestInit, failMsg: string): Promise<Outcome> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => null)) as
      | {
          people?: Person[];
          collisions?: Collision[];
          unregistered?: UnregisteredBlock;
          error?: string;
          written?: boolean;
        }
      | null;
    if (!res.ok || !body || !Array.isArray(body.people)) {
      return {
        people: null,
        collisions: [],
        unregistered: null,
        err: `${failMsg}: ${body?.error ?? `HTTP ${res.status}`}`,
        written: body?.written,
      };
    }
    return {
      people: body.people,
      collisions: body.collisions ?? [],
      unregistered: body.unregistered ?? null,
      err: null,
    };
  } catch (e) {
    // A network fault on a mutation is the ambiguous case: the request may or
    // may not have reached the server, so `written` stays undefined rather than
    // claiming nothing changed.
    return {
      people: null,
      collisions: [],
      unregistered: null,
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
  return `${r.err}. The server did not say whether the change saved, so the registry is unknown until the list below loads.`;
}

export default function CapacityPeopleSection() {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [collisions, setCollisions] = useState<Collision[]>([]);
  const [unregistered, setUnregistered] = useState<UnregisteredBlock | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newGid, setNewGid] = useState("");

  // A failed read wipes the list back to unknown rather than leaving a stale
  // one up: a stale list is a second way of stating something we can no longer
  // stand behind.
  const load = useCallback(async () => {
    const r = await call(BASE, { headers: H, cache: "no-store" }, "Could not read the registry");
    setPeople(r.people);
    setCollisions(r.collisions);
    setUnregistered(r.unregistered);
    setErr(r.err);
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // The read is inlined here rather than calling load(), because the React
    // compiler lint rule treats "effect calls a function that setStates" as a
    // cascading render even when every write is behind an await. The awaited
    // form is the one it accepts, and the cancellation flag it makes room for
    // is worth having: two reads can be in flight (mount, then Reload), and
    // applying the slower one last would put an older registry on screen than
    // the one already there.
    (async () => {
      const r = await call(BASE, { headers: H, cache: "no-store" }, "Could not read the registry");
      if (cancelled) return;
      setPeople(r.people);
      setCollisions(r.collisions);
      setUnregistered(r.unregistered);
      setErr(r.err);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Returns whether the mutation committed - not whether the request succeeded.
  // Those are different questions and only the first one is about the registry.
  function applyWrite(r: Outcome, saved: string): boolean {
    if (r.err === null) {
      setPeople(r.people);
      setCollisions(r.collisions);
      setUnregistered(r.unregistered);
    } else if (r.written !== false) {
      // Unknown beats stale. A list left on screen after a write that may have
      // landed is a claim about identity bindings we can no longer stand behind.
      setPeople(null);
      setCollisions([]);
      // The unregistered list is the registry subtracted from Asana, so it is
      // no more knowable than the registry is.
      setUnregistered(null);
    }
    setErr(writeBanner(r, saved));
    setBusy(null);
    return r.err === null || r.written === true;
  }

  async function save(person: Person, patch: Partial<Person>, saved: string): Promise<boolean> {
    setBusy(person.email);
    setErr(null);
    const next = { ...person, ...patch };
    const r = await call(
      BASE,
      {
        method: "POST",
        headers: { ...H, "Content-Type": "application/json" },
        body: JSON.stringify({
          email: next.email,
          displayName: next.displayName,
          asanaGid: next.asanaGid,
          sheetAliases: next.sheetAliases,
          roleTitle: next.roleTitle,
          active: next.active,
          onCapacityBoard: next.onCapacityBoard,
        }),
      },
      `Saving ${person.displayName} failed`
    );
    return applyWrite(r, saved);
  }

  async function addAlias(person: Person) {
    const raw = (aliasDraft[person.email] ?? "").trim();
    if (!raw) return;
    const alias = raw.toLowerCase().replace(/\s+/g, " ");
    if (person.sheetAliases.includes(alias)) {
      setAliasDraft((d) => ({ ...d, [person.email]: "" }));
      return;
    }
    const ok = await save(
      person,
      { sheetAliases: [...person.sheetAliases, alias] },
      `"${alias}" now maps to ${person.email}`
    );
    // Clear the box only if it committed, so a rejected duplicate leaves the
    // text in place to correct instead of vanishing as though it worked.
    if (ok) setAliasDraft((d) => ({ ...d, [person.email]: "" }));
  }

  async function removeAlias(person: Person, alias: string) {
    await save(
      person,
      { sheetAliases: person.sheetAliases.filter((a) => a !== alias) },
      `"${alias}" no longer maps to ${person.email}`
    );
  }

  /**
   * Add a person who is not here yet - and only one who is not here yet.
   *
   * This form used to be a loaded gun pointed at the one column nothing can
   * rebuild. It posts empty aliases, no title and board=false, so re-adding an
   * already-registered email answered 200, cleared the form, and wiped that
   * person's hand-entered sheet spellings, their title and their board setting
   * with no warning and no undo. Re-pasting 00086 would not have brought the
   * alias back either, because the seed is on-conflict-do-nothing and the row
   * still exists.
   *
   * Two gates, and the server one is the real one. This local check exists to
   * answer instantly and to leave the typing in place; the list it reads can be
   * stale, so `intent: "create"` goes on the wire and the library refuses
   * against a fresh read.
   */
  async function addPerson() {
    const email = newEmail.trim().toLowerCase();
    const name = newName.trim();
    if (!email.includes("@") || !name) return;

    const clash = people?.find((p) => p.email === email);
    if (clash) {
      setErr(
        `${email} is already registered as "${clash.displayName}". Edit that row instead - ` +
          `adding them again would overwrite their sheet names, title and board setting. ` +
          `Nothing has been changed.`
      );
      return;
    }

    setBusy("new");
    setErr(null);
    const r = await call(
      BASE,
      {
        method: "POST",
        headers: { ...H, "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          displayName: name,
          asanaGid: newGid.trim() || null,
          sheetAliases: [],
          active: true,
          // Off the board by default. Arriving in the registry must never be
          // the same act as appearing on a management capacity view.
          onCapacityBoard: false,
          intent: "create",
        }),
      },
      `Adding ${email} failed`
    );
    if (applyWrite(r, `${email} was added`)) {
      setNewEmail("");
      setNewName("");
      setNewGid("");
      setAdding(false);
    }
  }

  /** Prefill the add form from an unregistered Asana assignee. */
  function startAdding(email: string, name: string, gid: string) {
    setNewEmail(email);
    setNewName(name);
    setNewGid(gid);
    setAdding(true);
    setErr(null);
  }

  async function remove(person: Person) {
    setBusy(person.email);
    setErr(null);
    const r = await call(
      `${BASE}?email=${encodeURIComponent(person.email)}`,
      { method: "DELETE", headers: H },
      `Could not remove ${person.email}`
    );
    applyWrite(r, `${person.email} was removed from the registry`);
  }

  const board = people?.filter((p) => p.onCapacityBoard && p.active).length ?? 0;
  const noAlias = people?.filter((p) => p.onCapacityBoard && p.sheetAliases.length === 0).length ?? 0;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">
          Capacity staff registry
        </h2>
        <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-slate-600">
          People are joined by email, never by name. Asana calls her{" "}
          <span className="font-medium text-slate-700">Ananya Arora</span>; the client sheet calls
          her <span className="font-medium text-slate-700">Anna</span>. Add every spelling the CRM
          sheet uses below. A name that is not listed here resolves to nobody, which is deliberate:
          the sheet&apos;s Marketing Assistant column also holds client-side contacts who are not our
          staff, and an unlisted name must never be guessed onto the board.
        </p>
      </div>

      {/* Summary. Only rendered from a successful read; see the null branch below. */}
      {people !== null && (
        <div className="flex flex-wrap gap-3">
          <Stat label="Registered" value={String(people.length)} />
          <Stat label="On the capacity board" value={String(board)} />
          <Stat
            label="On the board, no sheet alias"
            value={String(noAlias)}
            warn={noAlias > 0}
            hint="These resolve only if the sheet spells the full display name."
          />
        </div>
      )}

      {collisions.length > 0 && (
        <div className="flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="text-[12.5px] leading-relaxed text-amber-900">
            <span className="font-semibold">Two people claim the same sheet name.</span> Every lookup
            for it returns unresolved rather than picking one. Remove the alias from whichever row is
            wrong.
            <ul className="mt-1.5 space-y-0.5">
              {collisions.map((c) => (
                <li key={c.alias}>
                  <span className="font-mono">&ldquo;{c.alias}&rdquo;</span> is claimed by{" "}
                  {c.emails.join(" and ")}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Unresolved, made visible. Until this existed, an unregistered person
          carrying Asana work produced no line anywhere a human looks: the sweep
          drops their tasks by design, the weekly tables therefore cannot record
          them, and the only trace was a console.warn in a cron log. This reads
          capacity_person_load, which is the one table that sees every Asana
          assignee whether we know them or not. */}
      {unregistered !== null && (
        <div className="rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white p-4">
          <div className="flex items-center gap-2">
            <UserPlus size={15} className="text-slate-500" />
            <h3 className="text-[13px] font-semibold text-slate-800">
              Carrying Asana work, not registered
            </h3>
          </div>
          {unregistered.status === "unavailable" ? (
            <p className="mt-2 text-[12px] leading-relaxed text-slate-500">
              Cannot be checked: {unregistered.reason}. This list comes from{" "}
              <span className="font-mono">capacity_person_load</span>, written by the 30-minute
              sweep and defined in{" "}
              <span className="font-mono">00087_capacity_sweep_state.sql</span>. Until that
              migration is applied and a sweep has run, nobody can be shown here - which is not
              the same as nobody being missing.
            </p>
          ) : unregistered.people.length === 0 ? (
            <p className="mt-2 text-[12px] leading-relaxed text-slate-500">
              {/* "Every assignee resolves" is a claim about the assignees the sweep
                  could name. It is deliberately no longer a claim about all open
                  work: the unattributed card below covers the rest, and the two
                  sentences must not be allowed to merge back into one. */}
              Every Asana assignee the sweep could name resolves to a row above.
              {unregistered.sweptAt
                ? ` Last sweep ${new Date(unregistered.sweptAt).toLocaleString()}.`
                : ""}
            </p>
          ) : (
            <>
              <p className="mt-2 text-[12px] leading-relaxed text-slate-500">
                Their tasks are dropped from every weekly figure until somebody registers them.
                The count is open tasks, not warnings.
              </p>
              <ul className="mt-3 space-y-1.5">
                {unregistered.people.map((u) => {
                  const isEmail = u.query.includes("@");
                  const name = u.contexts[0] ?? "";
                  return (
                    <li
                      key={`${u.reason}:${u.query}`}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-amber-50/60 px-3 py-2 text-[12.5px]"
                    >
                      <span className="font-medium text-slate-800">{name || "no name in Asana"}</span>
                      {/* break-all, because an assignee_email is arbitrary text
                          from Asana and the card is 256px wide at a 320px
                          viewport. A long address wraps rather than pushing the
                          page into a horizontal scroll. */}
                      <span className="min-w-0 break-all font-mono text-[11.5px] text-slate-500">
                        {u.query}
                      </span>
                      <span className="text-[11.5px] text-amber-700">
                        {u.count} open {u.count === 1 ? "task" : "tasks"}
                      </span>
                      {!isEmail && (
                        <span className="text-[11.5px] text-slate-500">
                          Asana has no email for this account, so it is matched by gid.
                        </span>
                      )}
                      {/* min-h-[28px] rather than letting padding decide it: at
                          text-[11.5px] with a normal line height, px-2.5 py-1
                          computes to about 22px tall, which is under WCAG 2.2
                          AA's 24px minimum target. The height is stated so it
                          cannot drift with the font. */}
                      <button
                        onClick={() =>
                          startAdding(isEmail ? u.query : "", name, isEmail ? "" : u.query)
                        }
                        className="ml-auto inline-flex min-h-[28px] items-center rounded-lg border border-[rgba(211,223,244,0.92)] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-slate-600 transition-colors hover:border-[#2f66e5] hover:text-[#2f66e5]"
                      >
                        Register
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          {/* WORK THAT CANNOT BE ATTRIBUTED TO ANYBODY, stated as exactly that.
              This card replaces a line that used to appear in the list above as
              though it were a person: the sweep's null-assignee row was looked up
              by its stamped gid, so whenever that gid happened to be present the
              screen reported one unregistered assignee holding the entire pile -
              917 open tasks on this workspace - and invited someone to register
              them. Reversing the order of two tasks in Asana flipped it to
              reporting nothing at all and hiding a real person. Neither reading is
              available now, because the row is no longer treated as a person in
              either direction. There is deliberately no Register button here. */}
          {unregistered.status === "ok" && unregistered.unattributed !== null && (
            <div className="mt-3 rounded-xl border border-[rgba(211,223,244,0.92)] bg-slate-50 px-3 py-2.5">
              <p className="text-[12px] leading-relaxed text-slate-600">
                <span className="font-semibold text-slate-800">
                  {unregistered.unattributed.openTasks} open{" "}
                  {unregistered.unattributed.openTasks === 1 ? "task" : "tasks"} are not
                  attributed to anyone.
                </span>{" "}
                The sweep records a task with no assignee and a task whose assignee has no
                email address on their Asana account in the same place, so this figure is
                the two of them added together and nothing here can separate them.
                Registering somebody will not reduce it.
                {unregistered.unattributed.containsNamedAccount ? (
                  <>
                    {" "}
                    At least one of them <span className="font-semibold">is</span> a real
                    Asana account with no email address
                    {unregistered.unattributed.sampleName
                      ? ` (${unregistered.unattributed.sampleName})`
                      : ""}
                    {unregistered.unattributed.sampleGid ? (
                      <>
                        , gid{" "}
                        <span className="font-mono">{unregistered.unattributed.sampleGid}</span>
                      </>
                    ) : null}
                    . Add an email address to that account in Asana and the next sweep will
                    name them here.
                  </>
                ) : (
                  <>
                    {" "}
                    Nothing in this row proves a person is inside it, and nothing proves one
                    is not: the identity stamped on it is whichever task the sweep saw first.
                    Check the unassigned column in Asana.
                  </>
                )}
              </p>
            </div>
          )}
        </div>
      )}

      {err && <p className="text-[12px] font-medium leading-relaxed text-red-700">{err}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setAdding((v) => !v)}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3.5 py-2 text-[13px] font-semibold text-slate-700 transition-colors hover:border-[#2f66e5] hover:text-[#2f66e5]"
        >
          <Plus size={14} /> Add someone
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
      </div>

      {adding && (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white p-4">
          <Field label="Email (the identity)">
            <input
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="name@hiddengem.media"
              className={inputCls}
            />
          </Field>
          <Field label="Display name">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="As they should read on screen"
              className={inputCls}
            />
          </Field>
          <Field label="Asana gid (optional)">
            <input
              value={newGid}
              onChange={(e) => setNewGid(e.target.value)}
              placeholder="1210381119159015"
              className={`${inputCls} font-mono`}
            />
          </Field>
          <button
            onClick={addPerson}
            disabled={busy === "new" || !newEmail.includes("@") || !newName.trim()}
            className="inline-flex min-h-[40px] items-center rounded-xl bg-[#2f66e5] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1f54cf] disabled:opacity-40"
          >
            Add
          </button>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_4px_24px_rgba(15,23,42,0.06)]">
        {loading ? (
          <div className="flex justify-center py-12">
            <Loader2 size={18} className="animate-spin text-[#2f66e5]" />
          </div>
        ) : people === null ? (
          // Unknown, NOT empty.
          <div className="px-5 py-12 text-center text-[13px] text-slate-500">
            The registry could not be read, so it is not shown. This is not the same as it being
            empty. Nothing has been changed.
          </div>
        ) : people.length === 0 ? (
          <div className="px-5 py-12 text-center text-[13px] text-slate-500">
            No one is registered. Every Asana assignee and every sheet name will resolve to nobody
            until someone is added. If you expected the seeded team here, migration{" "}
            <span className="font-mono">00086_capacity_people.sql</span> has not been applied to this
            database yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[rgba(211,223,244,0.92)] bg-slate-50/60 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3">Person</th>
                  <th className="px-4 py-3">Asana</th>
                  <th className="w-[38%] px-4 py-3">Sheet names</th>
                  <th className="px-4 py-3">Title</th>
                  <th className="px-4 py-3 text-center">Board</th>
                  <th className="px-4 py-3 text-center">Active</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {people.map((p) => {
                  const hardcoded = HARDCODED_TITLES[p.email];
                  const rowBusy = busy === p.email;
                  return (
                    <tr
                      key={p.email}
                      className={`border-b border-[rgba(211,223,244,0.55)] last:border-0 ${
                        // A TINTED ROW, NOT A FADED ONE. opacity-55 multiplied every colour in
        // the row by 0.55 against the white panel behind it, which put the
        // person's name at 3.99:1, their email at 2.13:1 and the amber "not
        // linked" note below 3:1 - a whole row under the floor, and invisible to
        // any audit that only reads class names. bg-slate-50 keeps every
        // foreground at full strength: the name is 17.04:1, the email 4.55:1,
        // the alias chips 5.52:1. Inactive is still legible as a state because
        // the Active toggle in that row reads aria-checked="false".
        p.active ? "" : "bg-slate-50"
                      }`}
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-slate-900">{p.displayName}</div>
                        <div className="text-[11.5px] text-slate-500">{p.email}</div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        {p.asanaGid ? (
                          <span className="font-mono text-[11.5px] text-slate-600">{p.asanaGid}</span>
                        ) : (
                          <span className="text-[11.5px] text-amber-700">
                            not linked, Asana work will not attribute
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {/* The display name always matches, so it is shown as
                              the alias it effectively is rather than left
                              implicit and re-entered by hand. */}
                          <span className="inline-flex min-h-[28px] items-center rounded-lg bg-slate-100 px-2 py-1 text-[11.5px] text-slate-600">
                            {p.displayName.toLowerCase()}
                            <span className="ml-1.5 text-[10px] uppercase tracking-wide text-slate-600">
                              auto
                            </span>
                          </span>
                          {p.sheetAliases.map((a) => (
                            <span
                              key={a}
                              className="inline-flex min-h-[28px] items-center gap-1 rounded-lg bg-[rgba(47,102,229,0.09)] px-2 py-0.5 text-[11.5px] font-medium text-[#1f54cf]"
                            >
                              {a}
                              {/* h-6 w-6, not a bare 11px icon. Tailwind v4's preflight
                                  zeroes button padding at the universal rule and sets
                                  svg to display:block, so this button's box was exactly
                                  the icon: 11x11 CSS px, against WCAG 2.2 AA SC 2.5.8's
                                  24x24 minimum. It is the only way to remove a sheet
                                  alias, and an alias is the one fact in this table no
                                  API can supply. The chip absorbs the height with
                                  py-0.5 so the row does not grow. */}
                              <button
                                onClick={() => removeAlias(p, a)}
                                disabled={rowBusy}
                                aria-label={`Remove sheet name ${a} from ${p.displayName}`}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-[#1f54cf] transition-colors hover:text-red-700"
                              >
                                <X size={11} />
                              </button>
                            </span>
                          ))}
                          {/* placeholder:text-slate-500 is NOT decoration and NOT
                              inherited. This box does not use inputCls, so without an
                              explicit placeholder colour Tailwind v4 preflight paints
                              it color-mix(in oklab, currentcolor 50%, transparent)
                              over --foreground #0f172a: #878b95 on white, 3.41:1, and
                              3.38:1 on an inactive row's bg-slate-50. Both are under
                              4.5:1, on the one control this whole screen exists to
                              provide. It carries no colour token at all when it is
                              wrong, which is why the proof enumerates INPUTS rather
                              than colour tokens. */}
                          <input
                            value={aliasDraft[p.email] ?? ""}
                            onChange={(e) =>
                              setAliasDraft((d) => ({ ...d, [p.email]: e.target.value }))
                            }
                            onKeyDown={(e) => e.key === "Enter" && addAlias(p)}
                            onBlur={() => addAlias(p)}
                            disabled={rowBusy}
                            placeholder="+ sheet name"
                            aria-label={`Add a sheet name for ${p.displayName}`}
                            className="min-h-[28px] w-[128px] rounded-lg border border-dashed border-[rgba(211,223,244,0.92)] px-2 py-1 text-[11.5px] text-slate-900 outline-none transition-colors placeholder:text-slate-500 focus:border-[#2f66e5]"
                          />
                        </div>
                      </td>

                      <td className="px-4 py-3 align-top">
                        {hardcoded ? (
                          <span className="text-slate-700">
                            {hardcoded}
                            <span className="block text-[10.5px] uppercase tracking-wide text-slate-600">
                              fixed
                            </span>
                          </span>
                        ) : p.roleTitle ? (
                          <span className="text-slate-700">{p.roleTitle}</span>
                        ) : (
                          <span className="text-[11.5px] text-slate-600">from the sheet</span>
                        )}
                      </td>

                      <td className="px-4 py-3 text-center align-top">
                        <Toggle
                          on={p.onCapacityBoard}
                          disabled={rowBusy}
                          label={`Show ${p.displayName} on the capacity board`}
                          onClick={() =>
                            save(
                              p,
                              { onCapacityBoard: !p.onCapacityBoard },
                              `${p.displayName} is ${p.onCapacityBoard ? "off" : "on"} the board`
                            )
                          }
                        />
                      </td>

                      <td className="px-4 py-3 text-center align-top">
                        <Toggle
                          on={p.active}
                          disabled={rowBusy}
                          label={`Mark ${p.displayName} active`}
                          onClick={() =>
                            save(
                              p,
                              { active: !p.active },
                              `${p.displayName} is now ${p.active ? "inactive" : "active"}`
                            )
                          }
                        />
                      </td>

                      <td className="px-4 py-3 text-right align-top">
                        {rowBusy ? (
                          <Loader2 size={14} className="ml-auto animate-spin text-[#2f66e5]" />
                        ) : (
                          <button
                            onClick={() => remove(p)}
                            aria-label={`Remove ${p.displayName} from the registry`}
                            title="Prefer switching Active off: deleting turns every past Asana task of theirs into an unresolved warning."
                            /* slate-500, not slate-300. This is an icon-only
                               button, so WCAG 2.2 SC 1.4.11 asks 3:1 of it as a
                               user interface component and there is no text
                               beside it to read instead. slate-300 on white is
                               1.48:1; slate-500 is 4.76:1, which clears the text
                               floor as well. hover is red-700 (6.42:1) rather
                               than red-500 (3.81:1). */
                            className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 transition-colors hover:text-red-700"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* slate-600 on the page's bg-[#f6f8fc] is 7.13:1. It was slate-400, which
          is 2.47:1 - the least readable text on the screen was the paragraph
          explaining that titles are never guessed. */}
      <p className="max-w-3xl text-[12px] leading-relaxed text-slate-600">
        Titles come from the CRM sheet, gated by this list, so only registered people can be titled.
        Dustin and Gillian are fixed in code because neither carries clients and so neither appears
        in the sheet. Everyone else with no sheet title renders with no title. Nothing is guessed.
      </p>
    </div>
  );
}

// min-h-[40px] is stated rather than left to padding, for the reason the Register
// button states it: WCAG 2.2 AA SC 2.5.8 wants 24 CSS px and a height that is the
// sum of a font size and two paddings drifts the moment either changes.
const inputCls =
  "min-h-[40px] min-w-[200px] rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-3 py-2.5 text-[13px] text-slate-900 outline-none transition-all placeholder:text-slate-500 focus:border-[#2f66e5] focus:ring-2 focus:ring-[rgba(47,102,229,0.12)]";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      {children}
    </label>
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
      <div className="text-[11.5px] text-slate-500">{label}</div>
    </div>
  );
}

function Toggle({
  on,
  onClick,
  disabled,
  label,
}: {
  on: boolean;
  onClick: () => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      /* The OFF track is slate-500, not slate-200. A switch is a user interface
         component under SC 1.4.11 and its state is carried by where the knob
         sits, so both the track against the panel and the knob against the track
         have to clear 3:1. slate-200 was 1.23:1 on white and the white knob was
         1.23:1 on the track - the control and its state were both effectively
         invisible. slate-500 makes it 4.76:1 both ways, and the ON state stays
         5.06:1 both ways. State is still primarily position, not hue.

         h-[24px] w-[40px] p-[4px], not h-[22px] w-[38px] p-[3px]. The old box was
         22px tall by explicit arbitrary value, which is under WCAG 2.2 AA SC
         2.5.8's 24x24 CSS px minimum target - the same measurement this file
         already applied to the Register button and did not apply here. The
         padding moves with it so the 16px knob still lands flush: 4 + 16 + 4 =
         24 vertically and 4 + 16 + 16 (translate-x-4) + 4 = 40 horizontally. */
      className={`h-[24px] w-[40px] rounded-full p-[4px] transition-colors disabled:opacity-40 ${
        on ? "bg-[#2f66e5]" : "bg-slate-500"
      }`}
    >
      <span
        className={`block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
          on ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}
