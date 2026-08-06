// Config for the Asana upcoming-ticket alerts, read from app_config key
// "asana_alert_config" so changes (e.g. widening the assignee focus list)
// apply on the next hourly run with NO deploy.
//   { "assignee_emails": ["leshan@hiddengem.media", ...] }
// An empty/missing list means NO filter - every assignee alerts.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import { getOpsDb } from "../supabase/ops-service";

const CONFIG_KEY = "asana_alert_config";

export type AsanaAlertConfig = {
  /** Lowercased emails; alerts cover ONLY these assignees when non-empty. */
  assigneeEmails: string[];
};

export async function getAsanaAlertConfig(): Promise<AsanaAlertConfig> {
  try {
    const { data } = await getOpsDb()
      .from("app_config")
      .select("value")
      .eq("key", CONFIG_KEY)
      .maybeSingle();
    let value: unknown = data?.value ?? null;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        value = null;
      }
    }
    const raw = (value as { assignee_emails?: unknown } | null)?.assignee_emails;
    const assigneeEmails = Array.isArray(raw)
      ? raw.filter((e): e is string => typeof e === "string").map((e) => e.trim().toLowerCase()).filter(Boolean)
      : [];
    return { assigneeEmails };
  } catch {
    // Fail-open to "no filter" would page people Leshan excluded; fail-closed
    // to "filter everything" would silence alerts on a transient DB error.
    // Missing config row = no filter (default); read ERROR = alert nothing
    // this run and let the next hourly run retry.
    throw new Error("asana_alert_config read failed");
  }
}
