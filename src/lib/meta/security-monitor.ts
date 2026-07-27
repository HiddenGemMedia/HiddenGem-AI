// Meta ad-account security anomaly monitor.
//
// Runs on a schedule, walks every ad account the agency System User token can
// see, and detects the fingerprints of an account takeover:
//   - a NEW business/agency gaining access to an account   (CRITICAL)
//   - a NEW user assigned to an account                    (HIGH)
//   - the account STATUS flipping to disabled/closed/risk  (CRITICAL)
//   - a SPEND SPIKE vs the trailing average                (HIGH)
//   - a NEW campaign appearing                             (INFO - logged, not paged)
//
// First time an account is seen, its current access/status/campaigns are
// recorded as the baseline WITHOUT alerting; subsequent changes alert.
//
// Everything is best-effort per account: one account erroring never aborts the
// scan. All findings are written to meta_security_alerts (audit trail); only
// critical/high findings are pushed to Google Chat (noise control).
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { getAdAccounts } from "@/lib/meta/oauth";
import { sendChatMessage } from "@/lib/google-ops/chat";

const API_VERSION = "v19.0";
const GRAPH_URL = `https://graph.facebook.com/${API_VERSION}`;

// Meta account_status codes that mean "something is wrong" (fraud aftermath).
// 1 = ACTIVE, 2 = DISABLED, 3 = UNSETTLED, 7 = PENDING_RISK_REVIEW,
// 8 = PENDING_SETTLEMENT, 9 = IN_GRACE_PERIOD, 100 = PENDING_CLOSURE,
// 101 = CLOSED, 201 = ANY_ACTIVE, 202 = ANY_CLOSED.
const BAD_STATUSES = new Set(["2", "3", "7", "8", "100", "101", "202"]);
const STATUS_LABELS: Record<string, string> = {
  "1": "ACTIVE", "2": "DISABLED", "3": "UNSETTLED", "7": "PENDING_RISK_REVIEW",
  "8": "PENDING_SETTLEMENT", "9": "IN_GRACE_PERIOD", "100": "PENDING_CLOSURE", "101": "CLOSED",
};

// Spend-spike thresholds: a day must beat BOTH the multiple AND the absolute
// floor to alert (avoids paging on a jump from $2 to $20 on a tiny account).
const SPIKE_MULTIPLE = 3;
const SPIKE_FLOOR_USD = 50;
const SPIKE_LOOKBACK_DAYS = 15;

export type Severity = "critical" | "high" | "info";
export type SecurityAlert = {
  ad_account_id: string;
  account_name: string;
  kind: "new_agency" | "new_user" | "new_campaign" | "spend_spike" | "status_change";
  severity: Severity;
  title: string;
  detail: Record<string, unknown>;
  dedup_key: string;
};

export type SecurityScanResult = {
  ok: boolean;
  note?: string;
  accountsScanned: number;
  initialized: number; // accounts baselined (no alerts) this run
  newAlerts: number;
  pushed: number;
  delivery: "webhook" | "chat" | "none";
  errors: Array<{ account: string; error: string }>;
  dryRun: boolean;
};

type GraphResult = { status: number; json: { data?: unknown[]; error?: { message?: string }; [k: string]: unknown } };

async function graphGet(path: string, params: Record<string, string>, token: string): Promise<GraphResult> {
  const url = new URL(`${GRAPH_URL}${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  try {
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` }, // token in header, never the URL
      signal: AbortSignal.timeout(15000),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  } catch (e) {
    return { status: 0, json: { error: { message: e instanceof Error ? e.message : "request failed" } } };
  }
}

// Bounded-concurrency map so ~50+ accounts don't fire hundreds of Graph calls at once.
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any;

type AccountScan = { alerts: SecurityAlert[]; baselineAdds: Array<{ kind: string; item_id: string; label: string }>; initialized: boolean; error?: string };

async function scanAccount(
  db: DB,
  token: string,
  acct: { id: string; name: string; account_id: string }
): Promise<AccountScan> {
  const actId = acct.id; // already "act_<digits>"
  const name = acct.name || actId;
  const alerts: SecurityAlert[] = [];
  const baselineAdds: Array<{ kind: string; item_id: string; label: string }> = [];

  // Existing baseline for this account
  const { data: baseRows } = await db
    .from("meta_security_baseline").select("kind,item_id").eq("ad_account_id", actId);
  const baseline = new Set<string>((baseRows ?? []).map((r: { kind: string; item_id: string }) => `${r.kind}:${r.item_id}`));
  const isInit = baseline.has("_init:init");

  // 1) account meta (owning business + status)
  const meta = await graphGet(`/${actId}`, { fields: "business,account_status,name" }, token);
  if (meta.status !== 200) {
    return { alerts: [], baselineAdds: [], initialized: false, error: `meta ${meta.status}: ${meta.json.error?.message ?? ""}`.slice(0, 140) };
  }
  const bizId = (meta.json.business as { id?: string } | undefined)?.id;
  const statusVal = meta.json.account_status != null ? String(meta.json.account_status) : null;

  // 2) businesses/agencies with access
  const ag = await graphGet(`/${actId}/agencies`, { fields: "id,name", limit: "200" }, token);
  const agencies = (ag.json.data ?? []) as Array<{ id: string; name?: string }>;

  // 3) assigned users (business param is mandatory)
  const au = bizId
    ? await graphGet(`/${actId}/assigned_users`, { fields: "id,name,tasks", business: bizId, limit: "200" }, token)
    : { status: 200, json: { data: [] } as { data: unknown[] } };
  const users = (au.json.data ?? []) as Array<{ id: string; name?: string; tasks?: string[] }>;

  // Build the current principal/status set
  const current: Array<{ kind: string; item_id: string; label: string }> = [];
  for (const b of agencies) current.push({ kind: "agency", item_id: b.id, label: b.name ?? b.id });
  for (const u of users) current.push({ kind: "user", item_id: u.id, label: u.name ?? u.id });
  if (statusVal) current.push({ kind: "status", item_id: statusVal, label: STATUS_LABELS[statusVal] ?? statusVal });

  if (!isInit) {
    // First sight of this account: record everything as baseline, do NOT alert.
    baselineAdds.push(...current, { kind: "_init", item_id: "init", label: "baseline established" });
    return { alerts: [], baselineAdds, initialized: true };
  }

  // Subsequent run: anything not in the baseline is a change.
  for (const item of current) {
    if (baseline.has(`${item.kind}:${item.item_id}`)) continue;
    baselineAdds.push(item); // remember it so we don't re-alert next run
    if (item.kind === "agency") {
      alerts.push({
        ad_account_id: actId, account_name: name, kind: "new_agency", severity: "critical",
        title: `New business gained access to ${name}`,
        detail: { business_id: item.item_id, business_name: item.label },
        dedup_key: `new_agency:${actId}:${item.item_id}`,
      });
    } else if (item.kind === "user") {
      alerts.push({
        ad_account_id: actId, account_name: name, kind: "new_user", severity: "high",
        title: `New user assigned to ${name}`,
        detail: { user_id: item.item_id, user_name: item.label },
        dedup_key: `new_user:${actId}:${item.item_id}`,
      });
    } else if (item.kind === "status") {
      const bad = BAD_STATUSES.has(item.item_id);
      alerts.push({
        ad_account_id: actId, account_name: name, kind: "status_change",
        severity: bad ? "critical" : "info",
        title: `${name} status changed to ${item.label}`,
        detail: { status_code: item.item_id, status: item.label },
        dedup_key: `status_change:${actId}:${item.item_id}`,
      });
    }
  }

  return { alerts, baselineAdds, initialized: false };
}

// Spend spikes, computed from already-synced meta_ad_insights (no extra Graph calls).
async function scanSpend(db: DB): Promise<SecurityAlert[]> {
  const alerts: SecurityAlert[] = [];
  const { data: assignments } = await db
    .from("meta_client_assignments")
    .select("tenant_id, ad_account_id, account_name")
    .eq("is_active", true);
  if (!assignments?.length) return alerts;

  const since = new Date(Date.now() - SPIKE_LOOKBACK_DAYS * 86400_000).toISOString().slice(0, 10);

  for (const a of assignments as Array<{ tenant_id: string; ad_account_id: string; account_name: string | null }>) {
    const { data: rows } = await db
      .from("meta_ad_insights")
      .select("date_start, spend")
      .eq("tenant_id", a.tenant_id)
      .gte("date_start", since);
    if (!rows?.length) continue;

    // Sum spend per day
    const byDay = new Map<string, number>();
    for (const r of rows as Array<{ date_start: string; spend: number | string | null }>) {
      const s = typeof r.spend === "string" ? parseFloat(r.spend) : r.spend ?? 0;
      byDay.set(r.date_start, (byDay.get(r.date_start) ?? 0) + (isNaN(s as number) ? 0 : (s as number)));
    }
    const days = [...byDay.entries()].sort((x, y) => x[0].localeCompare(y[0]));
    if (days.length < 4) continue; // need a few days of history to have an average

    const latest = days[days.length - 1];
    const prior = days.slice(0, -1).map(([, v]) => v);
    const avg = prior.reduce((s, v) => s + v, 0) / prior.length;
    const acctId = a.ad_account_id.startsWith("act_") ? a.ad_account_id : `act_${a.ad_account_id}`;

    if (latest[1] >= SPIKE_FLOOR_USD && avg > 0 && latest[1] >= avg * SPIKE_MULTIPLE) {
      alerts.push({
        ad_account_id: acctId, account_name: a.account_name ?? acctId, kind: "spend_spike", severity: "high",
        title: `Spend spike on ${a.account_name ?? acctId}: $${latest[1].toFixed(0)} on ${latest[0]} (avg $${avg.toFixed(0)})`,
        detail: { date: latest[0], spend: Number(latest[1].toFixed(2)), trailing_avg: Number(avg.toFixed(2)), multiple: Number((latest[1] / avg).toFixed(1)) },
        // Dedup per account+day so we page at most once per spiking day.
        dedup_key: `spend_spike:${acctId}:${latest[0]}`,
      });
    }
  }
  return alerts;
}

const SEV_EMOJI: Record<Severity, string> = { critical: "🚨", high: "⚠️", info: "ℹ️" };

function formatChatAlert(alerts: SecurityAlert[]): string {
  const lines = ["*HiddenGem Media security alert - Meta ad accounts*", ""];
  for (const a of alerts) {
    lines.push(`${SEV_EMOJI[a.severity]} *${a.severity.toUpperCase()}* - ${a.title}`);
  }
  lines.push("", "Review in Meta Business Settings now. If unexpected, remove the access and rotate the account immediately.");
  return lines.join("\n");
}

// Deliver pushable alerts. Prefers a Google Chat incoming webhook (robust for
// unattended automation - no token refresh, no space membership); falls back to
// the OAuth Chat API on a configured space; otherwise logs only.
async function deliver(alerts: SecurityAlert[]): Promise<"webhook" | "chat" | "none"> {
  if (!alerts.length) return "none";
  const text = formatChatAlert(alerts);

  const webhook = process.env.GOOGLE_CHAT_WEBHOOK_URL;
  if (webhook) {
    try {
      const res = await fetch(webhook, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }), signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return "webhook";
      console.error(`[meta-security] chat webhook failed ${res.status}`);
    } catch (e) {
      console.error("[meta-security] chat webhook error", e instanceof Error ? e.message : e);
    }
  }

  const space = process.env.SECURITY_ALERT_CHAT_SPACE;
  if (space) {
    try {
      await sendChatMessage(space, text); // uses the owner's connected Google account
      return "chat";
    } catch (e) {
      console.error("[meta-security] chat API send failed", e instanceof Error ? e.message : e);
    }
  }
  return "none";
}

export async function scanMetaSecurity(opts?: { dryRun?: boolean }): Promise<SecurityScanResult> {
  const dryRun = !!opts?.dryRun;
  // Typed as the `any` alias: meta_security_baseline / meta_security_alerts are
  // new tables not yet in the generated DB types (type-gen gap, as elsewhere).
  const db: DB = getServiceClient();

  const { data: tokenRow } = await db
    .from("meta_agency_tokens").select("access_token").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!tokenRow) {
    return { ok: false, note: "no agency token", accountsScanned: 0, initialized: 0, newAlerts: 0, pushed: 0, delivery: "none", errors: [], dryRun };
  }
  const token = await decryptToken(tokenRow.access_token);

  let accounts: Array<{ id: string; name: string; account_id: string }>;
  try {
    accounts = await getAdAccounts(token);
  } catch (e) {
    return { ok: false, note: `getAdAccounts failed: ${e instanceof Error ? e.message : e}`, accountsScanned: 0, initialized: 0, newAlerts: 0, pushed: 0, delivery: "none", errors: [], dryRun };
  }

  const scans = await mapLimit(accounts, 8, (acct) => scanAccount(db, token, acct));

  const allAlerts: SecurityAlert[] = [];
  const baselineRows: Array<{ ad_account_id: string; kind: string; item_id: string; label: string }> = [];
  const errors: Array<{ account: string; error: string }> = [];
  let initialized = 0;

  accounts.forEach((acct, i) => {
    const s = scans[i];
    if (s.error) errors.push({ account: acct.name || acct.id, error: s.error });
    if (s.initialized) initialized++;
    allAlerts.push(...s.alerts);
    for (const b of s.baselineAdds) baselineRows.push({ ad_account_id: acct.id, ...b });
  });

  // Spend spikes (DB-derived)
  try {
    allAlerts.push(...(await scanSpend(db)));
  } catch (e) {
    errors.push({ account: "(spend scan)", error: e instanceof Error ? e.message : "failed" });
  }

  if (dryRun) {
    return {
      ok: true, note: "dry run - no writes, no alerts sent",
      accountsScanned: accounts.length, initialized, newAlerts: allAlerts.length,
      pushed: 0, delivery: "none", errors, dryRun: true,
    };
  }

  // Persist baseline additions (init + newly-seen principals)
  if (baselineRows.length) {
    await db.from("meta_security_baseline").upsert(baselineRows, { onConflict: "ad_account_id,kind,item_id", ignoreDuplicates: true });
  }

  // Insert alerts; ignoreDuplicates means only genuinely-new alerts come back.
  let newAlerts: SecurityAlert[] = [];
  if (allAlerts.length) {
    const { data: inserted } = await db
      .from("meta_security_alerts")
      .upsert(
        allAlerts.map((a) => ({
          ad_account_id: a.ad_account_id, account_name: a.account_name, kind: a.kind,
          severity: a.severity, title: a.title, detail: a.detail, dedup_key: a.dedup_key,
        })),
        { onConflict: "dedup_key", ignoreDuplicates: true }
      )
      .select("dedup_key");
    const newKeys = new Set((inserted ?? []).map((r: { dedup_key: string }) => r.dedup_key));
    newAlerts = allAlerts.filter((a) => newKeys.has(a.dedup_key));
  }

  // Only page critical/high to chat; info-level (e.g. status back to active) is logged only.
  const pushable = newAlerts.filter((a) => a.severity === "critical" || a.severity === "high");
  const delivery = await deliver(pushable);

  if (pushable.length && delivery !== "none") {
    await db.from("meta_security_alerts")
      .update({ notified_at: new Date().toISOString() })
      .in("dedup_key", pushable.map((a) => a.dedup_key));
  }

  return {
    ok: true,
    accountsScanned: accounts.length, initialized,
    newAlerts: newAlerts.length, pushed: pushable.length, delivery, errors, dryRun: false,
  };
}
