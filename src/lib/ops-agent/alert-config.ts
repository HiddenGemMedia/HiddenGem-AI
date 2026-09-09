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
  /**
   * Lowercased emails of operations managers. They get the twice-weekly Asana
   * health update, which names people and reports the whole board, and they are
   * NOT sent the personal quiet-ticket check-in, which asks somebody about their
   * own stalled work. Being on this list is what permits a message to name
   * colleagues, so it is configuration rather than a hardcoded address.
   */
  opsManagerEmails: string[];
};

const emailList = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? raw.filter((e): e is string => typeof e === "string").map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"))
    : [];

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
    const cfg = value as { assignee_emails?: unknown; ops_manager_emails?: unknown } | null;
    return {
      assigneeEmails: emailList(cfg?.assignee_emails),
      opsManagerEmails: emailList(cfg?.ops_manager_emails),
    };
  } catch {
    // Fail-open to "no filter" would page people Leshan excluded; fail-closed
    // to "filter everything" would silence alerts on a transient DB error.
    // Missing config row = no filter (default); read ERROR = alert nothing
    // this run and let the next hourly run retry.
    throw new Error("asana_alert_config read failed");
  }
}
