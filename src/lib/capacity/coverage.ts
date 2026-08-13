// Capacity: the estimates coverage gate. Pure - no I/O, no clock, no database.
//
// PLAN 8b. Hours switch on by DATA COVERAGE, not by a flag somebody remembers to
// flip. Coverage is the share of currently open tasks whose mapped task type has an
// estimate. Below 95% the page uses the proxy and says nothing about hours; at or
// above it, hours appear on their own with no deploy.
//
// Why the gate and not a flag, in the plan's own words: flip a flag at half coverage
// and hours come out roughly 40% light, which reads as confident and correct.
// Understated hours are worse than no hours, because a manager who looks fine on
// hours and drowning on tasks gets no help.
//
// NOTE: relative imports only inside src/lib/capacity/.

import { CAPACITY_THRESHOLDS, MAPPER_TYPE_TARGET } from "./config";
import type { WeightMode } from "./weight";

/** Open task volume by mapped task type. A null type means the mapper had no match. */
export type TaskTypeVolume = {
  task_type: string | null;
  open_tasks: number;
};

/**
 * task type -> estimated hours. A null, zero, negative or non-finite value is NOT an
 * estimate: somebody opened the row and did not fill it in. Treating a blank as zero
 * is exactly the understatement the gate exists to prevent.
 */
export type EstimateTable = Record<string, number | null | undefined> | Map<string, number | null | undefined>;

export type EstimateCoverage = {
  openTasks: number;
  coveredTasks: number;
  unmappedTasks: number;
  /** 0..1, or null when there are no open tasks to measure. */
  coverage: number | null;
  gate: number;
  mode: WeightMode;
  /** Plain words for the page and for whoever is filling the form in. */
  reason: string;
  distinctTypes: number;
  typesWithEstimate: number;
  typesMissingEstimate: number;
  /** PLAN 8b: 15 to 30 types, or the form never gets filled in. */
  rollupWithinTarget: boolean;
};

export function normalizeTaskType(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim().toLowerCase();
  return t === "" ? null : t;
}

function estimateFor(table: EstimateTable, key: string): number | null {
  const raw = table instanceof Map ? table.get(key) : table[key];
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
  return raw;
}

/** Case- and whitespace-insensitive copy of the estimate table. */
function normalizeTable(table: EstimateTable): Map<string, number> {
  const out = new Map<string, number>();
  const entries: Array<[string, number | null | undefined]> =
    table instanceof Map ? [...table.entries()] : Object.entries(table);
  for (const [k, v] of entries) {
    const key = normalizeTaskType(k);
    if (key === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) continue;
    out.set(key, v);
  }
  return out;
}

/**
 * The gate. Counts TASKS, not types: ten types covering 78% of open work is the
 * number that matters, not "ten of thirty rows filled in".
 *
 * Two failure modes handled explicitly:
 *   - Zero open tasks. 0/0 is not 100%. Coverage is null and the mode stays proxy,
 *     because an empty read must never be the thing that switches the units of every
 *     number on the board.
 *   - Unmapped tasks (task_type null). They count in the denominator and never in
 *     the numerator. A mapper that stops recognising a third of the work has to drag
 *     coverage down, not quietly shrink the question.
 */
export function computeEstimateCoverage(volumes: TaskTypeVolume[], estimates: EstimateTable): EstimateCoverage {
  const table = normalizeTable(estimates);
  const gate = CAPACITY_THRESHOLDS.hoursCoverageGate;

  let openTasks = 0;
  let coveredTasks = 0;
  let unmappedTasks = 0;
  const seen = new Set<string>();
  const withEstimate = new Set<string>();

  for (const v of volumes) {
    const n = typeof v?.open_tasks === "number" && Number.isFinite(v.open_tasks) && v.open_tasks > 0 ? v.open_tasks : 0;
    if (n === 0) continue;
    openTasks += n;
    const key = normalizeTaskType(v.task_type);
    if (key === null) {
      unmappedTasks += n;
      continue;
    }
    seen.add(key);
    if (estimateFor(table, key) !== null) {
      withEstimate.add(key);
      coveredTasks += n;
    }
  }

  const distinctTypes = seen.size;
  const typesWithEstimate = withEstimate.size;
  const rollupWithinTarget = distinctTypes >= MAPPER_TYPE_TARGET.min && distinctTypes <= MAPPER_TYPE_TARGET.max;

  if (openTasks === 0) {
    return {
      openTasks: 0,
      coveredTasks: 0,
      unmappedTasks: 0,
      coverage: null,
      gate,
      mode: "proxy",
      reason: "No open tasks to measure, so coverage is unknown and the load stays on the proxy.",
      distinctTypes,
      typesWithEstimate,
      typesMissingEstimate: distinctTypes - typesWithEstimate,
      rollupWithinTarget,
    };
  }

  const coverage = coveredTasks / openTasks;
  const mode: WeightMode = coverage >= gate ? "hours" : "proxy";
  const pct = Math.round(coverage * 100);
  const gatePct = Math.round(gate * 100);

  const reason =
    mode === "hours"
      ? `Estimates cover ${pct}% of ${openTasks} open tasks, at or above the ${gatePct}% gate, so load reads in hours.`
      : `Estimates cover ${pct}% of ${openTasks} open tasks, below the ${gatePct}% gate, so load stays on the proxy` +
        (unmappedTasks > 0 ? `. ${unmappedTasks} open ${unmappedTasks === 1 ? "task has" : "tasks have"} no mapped task type.` : ".");

  return {
    openTasks,
    coveredTasks,
    unmappedTasks,
    coverage: Math.round(coverage * 10000) / 10000,
    gate,
    mode,
    reason,
    distinctTypes,
    typesWithEstimate,
    typesMissingEstimate: distinctTypes - typesWithEstimate,
    rollupWithinTarget,
  };
}

// ── the join: task-type estimates -> per-client estimated hours ────────────────
//
// THE DEFECT THIS SECTION EXISTS FOR. The gate above measures coverage in TASK TYPES.
// computeClientWeight consumes `estimated_hours` PER CLIENT. Nothing joined them, so
// the gate could report 100% coverage and flip the board to hours while every single
// client still had estimated_hours: null and fell back to its proxy weight. The page
// then relabelled a pure proxy number as hours, with a confident "estimates cover 100%
// of open tasks" underneath it. PLAN 8b names that exact failure: understated hours
// that read as confident and correct are worse than no hours at all, because a manager
// who looks fine on hours and is drowning on tasks gets no help.
//
// Two things fix it and both are needed:
//   1. estimateClientHours() actually performs the join, so a client's hours are the
//      sum of its open tasks priced by their task type's estimate.
//   2. selectWeightMode() will not return "hours" unless the gate passed AND every
//      load-bearing client came out of that join with a number. The units on the board
//      cannot switch while any client is still on the proxy.

/** Open task volume by mapped task type, per client. The join's left-hand side. */
export type ClientTaskTypeVolume = {
  client_id: string;
  task_type: string | null;
  open_tasks: number;
};

export type ClientHoursEstimate = {
  client_id: string;
  openTasks: number;
  coveredTasks: number;
  /** 0..1, or null when the client has no open tasks. */
  coverage: number | null;
  /**
   * Estimated hours per week for this client, or null when NOT every open task could
   * be priced. Partial is null on purpose: an hours figure covering three quarters of
   * a client's tasks is understated, and PLAN 8c says err toward showing more load,
   * never less. A null sends the client to its proxy weight, which is honest.
   */
  estimated_hours: number | null;
  /** Open tasks with no mapped type, or a type with no estimate. */
  unpricedTasks: number;
};

/**
 * The join. Prices each client's open tasks through the task-type estimate table so
 * that `estimated_hours` on ClientWeightInput and the coverage gate are computed from
 * one input and cannot disagree.
 */
export function estimateClientHours(
  rows: ClientTaskTypeVolume[],
  estimates: EstimateTable,
): ClientHoursEstimate[] {
  const table = normalizeTable(estimates);
  const acc = new Map<string, { open: number; covered: number; hours: number; unpriced: number }>();

  for (const r of Array.isArray(rows) ? rows : []) {
    const id = typeof r?.client_id === "string" ? r.client_id : null;
    if (id === null) continue;
    const n = typeof r.open_tasks === "number" && Number.isFinite(r.open_tasks) && r.open_tasks > 0 ? r.open_tasks : 0;
    if (n === 0) continue;
    const cur = acc.get(id) ?? { open: 0, covered: 0, hours: 0, unpriced: 0 };
    cur.open += n;
    const key = normalizeTaskType(r.task_type);
    const per = key === null ? null : estimateFor(table, key);
    if (per === null) cur.unpriced += n;
    else { cur.covered += n; cur.hours += n * per; }
    acc.set(id, cur);
  }

  return [...acc.entries()].map(([client_id, a]) => ({
    client_id,
    openTasks: a.open,
    coveredTasks: a.covered,
    coverage: a.open === 0 ? null : Math.round((a.covered / a.open) * 10000) / 10000,
    estimated_hours: a.open > 0 && a.unpriced === 0 ? Math.round(a.hours * 100) / 100 : null,
    unpricedTasks: a.unpriced,
  }));
}

/**
 * Write the joined hours onto a book of clients. Returns a new array; a client with no
 * priced hours keeps estimated_hours: null and will fall back to its proxy weight.
 */
export function applyEstimatedHours<T extends { client_id: string; estimated_hours: number | null }>(
  clients: T[],
  hours: ClientHoursEstimate[],
): T[] {
  const byClient = new Map(hours.map((h) => [h.client_id, h.estimated_hours]));
  return (Array.isArray(clients) ? clients : []).map((c) => ({
    ...c,
    estimated_hours: byClient.get(c.client_id) ?? null,
  }));
}

export type WeightModeDecision = {
  mode: WeightMode;
  reason: string;
  /** Load-bearing clients that would have fallen back to the proxy in hours mode. */
  clientsWithoutHours: number;
  /** True when the type-level gate passed but the per-client join did not. */
  blockedByUnjoinedClients: boolean;
};

/**
 * The switch, with the join enforced. `clients` is the same book that will be handed
 * to computePersonLoad, AFTER applyEstimatedHours has run over it.
 *
 * The clients argument is required, not optional. An optional one would have left the
 * old unsafe call shape working, and the whole defect was that the two halves were
 * never joined.
 */
export function selectWeightMode(
  coverage: EstimateCoverage,
  clients: ReadonlyArray<{ estimated_hours: number | null }>,
): WeightModeDecision {
  const book = Array.isArray(clients) ? clients : [];
  const withoutHours = book.filter(
    (c) => typeof c?.estimated_hours !== "number" || !Number.isFinite(c.estimated_hours) || c.estimated_hours <= 0,
  ).length;

  if (coverage.mode !== "hours") {
    return { mode: "proxy", reason: coverage.reason, clientsWithoutHours: withoutHours, blockedByUnjoinedClients: false };
  }
  if (book.length === 0) {
    return {
      mode: "proxy",
      reason: "Estimates cover the open work, but no client book was supplied to price, so the load stays on the proxy.",
      clientsWithoutHours: 0,
      blockedByUnjoinedClients: true,
    };
  }
  if (withoutHours > 0) {
    return {
      mode: "proxy",
      reason:
        `Estimates cover the open task types, but ${withoutHours} of ${book.length} ` +
        `${book.length === 1 ? "client" : "clients"} still has no priced hours, so the load stays on the proxy. ` +
        `Switching now would report proxy points as hours and understate the work.`,
      clientsWithoutHours: withoutHours,
      blockedByUnjoinedClients: true,
    };
  }
  return { mode: "hours", reason: coverage.reason, clientsWithoutHours: 0, blockedByUnjoinedClients: false };
}

export type TaskTypeRow = {
  task_type: string | null;
  open_tasks: number;
  hasEstimate: boolean;
  estimatedHours: number | null;
  /** Share of all open tasks this one type accounts for, 0..1. */
  share: number;
  /**
   * Coverage reached once this row and every row above it has an estimate. This is
   * the running figure PLAN 8b asks for at the top of the form: ten rows in, "these
   * cover 78% of open work", so an open-ended chore becomes something finishable.
   */
  cumulativeCoverage: number;
};

/**
 * The estimates form's row order: highest volume first, so the person filling it in
 * spends their effort where it moves coverage. Unmapped tasks are surfaced as a row
 * with a null type rather than dropped, because they are the reason coverage can
 * stall at 94% with every visible row filled in.
 */
export function rankTaskTypesByCoverage(volumes: TaskTypeVolume[], estimates: EstimateTable): TaskTypeRow[] {
  const table = normalizeTable(estimates);

  const merged = new Map<string, number>();
  let unmapped = 0;
  let total = 0;
  for (const v of volumes) {
    const n = typeof v?.open_tasks === "number" && Number.isFinite(v.open_tasks) && v.open_tasks > 0 ? v.open_tasks : 0;
    if (n === 0) continue;
    total += n;
    const key = normalizeTaskType(v.task_type);
    if (key === null) { unmapped += n; continue; }
    merged.set(key, (merged.get(key) ?? 0) + n);
  }

  const rows: Array<{ task_type: string | null; open_tasks: number; estimatedHours: number | null }> = [
    ...merged.entries(),
  ]
    .map(([task_type, open_tasks]) => ({ task_type, open_tasks, estimatedHours: estimateFor(table, task_type) }))
    .sort((a, b) => b.open_tasks - a.open_tasks || a.task_type.localeCompare(b.task_type));

  if (unmapped > 0) rows.push({ task_type: null, open_tasks: unmapped, estimatedHours: null });

  let running = 0;
  return rows.map((r) => {
    running += r.open_tasks;
    return {
      task_type: r.task_type,
      open_tasks: r.open_tasks,
      hasEstimate: r.estimatedHours !== null,
      estimatedHours: r.estimatedHours,
      share: total === 0 ? 0 : Math.round((r.open_tasks / total) * 10000) / 10000,
      // An unmapped row can never be covered by typing a number into the form, so it
      // caps the cumulative figure rather than adding to it.
      cumulativeCoverage:
        total === 0 ? 0 : Math.round(((r.task_type === null ? running - r.open_tasks : running) / total) * 10000) / 10000,
    };
  });
}
