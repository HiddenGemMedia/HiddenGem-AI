// Revenue Intelligence: read side. Loads the last few weekly snapshots for a tenant
// and runs the pure decision rule. Fails soft to null so a missing table (the
// migration is applied by hand) or any read error can never break the
// revenue-intelligence route, the Pricing page, or the chat tool.

import { getServiceClient } from "@/lib/supabase/service";
import { computeSignal, THRESHOLDS, type Signal, type SnapshotRow } from "./signals";

export type { Signal } from "./signals";

export async function getRevenueSignal(tenantId: string): Promise<Signal | null> {
  try {
    const db = getServiceClient();

    const [{ data: snaps, error }, { data: metaAssign }] = await Promise.all([
      db.from("revenue_snapshots")
        .select("week_start, reconstructed, occ_0_30, occ_31_60, occ_61_90, open_nights_0_30, lead_share_0_30, pickup_bookings_7d, cpb_pct_abv, avg_booking_value, meta_spend_7d, meta_cpm_7d, meta_ctr_7d, meta_frequency_7d, coupon_share_pct")
        .eq("tenant_id", tenantId)
        .order("week_start", { ascending: false })
        .limit(THRESHOLDS.windowSnapshots),
      db.from("meta_client_assignments")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("is_active", true)
        .limit(1),
    ]);

    if (error) return null; // table missing (migration not applied) or read error
    const asc = (snaps ?? []).slice().reverse() as SnapshotRow[];
    const metaConnected = (metaAssign ?? []).length > 0;
    return computeSignal(asc, metaConnected);
  } catch {
    return null;
  }
}
