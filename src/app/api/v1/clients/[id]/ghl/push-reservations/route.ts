import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { DIRECT_BOOKING_OR_FILTER, isDirectPlatform } from "@/lib/meta/direct-booking-platforms";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { extractGuestData } from "@/lib/meta/guest-data";
import { upsertGhlContact, setGhlContactSource, GhlAuthError, type GhlBookingContact } from "@/lib/ghl/write";
import { resolveHostawayCouponNames, couponCodeFromRaw } from "@/lib/revenue/coupons";
import { ghlFetch } from "@/lib/ghl/read-only";
import { isSuperPlus } from "@/lib/roles";

// First run drains a client's whole unsent direct-booking backlog one upsert at
// a time — needs more than the 10s default. We still self-bound below so a huge
// backlog spans multiple runs rather than timing out.
export const runtime = "nodejs";
export const maxDuration = 60;

// Bounds: GHL has no batch-upsert, so we push one contact per request. Keep well
// under GHL's rate limit (100 req/10s) and inside the function budget.
const CONCURRENCY = 5;
const MAX_PER_RUN = 400;
const WALL_CLOCK_MS = 45_000;

// The Netlify scheduler authenticates with CRON_SECRET but carries no user email.
function isCronCaller(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  return !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
}

const YMD = (d: string | null | undefined) => (d ? String(d).slice(0, 10) : undefined);
function tsToYmd(ts: number | null): string | undefined {
  if (!ts) return undefined;
  return new Date(ts * 1000).toISOString().slice(0, 10);
}
function splitName(name: string | null): { firstName?: string; lastName?: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { firstName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // Writing to a client's CRM is sensitive — super-admin+ or the internal
  // scheduler only (stricter than the admin-tier read/config surfaces).
  if (!isCronCaller(req) && !(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { id } = await params;
    const db = getServiceClient();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: conn, error: connErr } = await (db as any)
      .from("ghl_connections")
      .select("location_id, access_token, is_active, push_reservations_enabled")
      .eq("tenant_id", id)
      .maybeSingle();

    // Surface DB errors (e.g. a not-yet-applied migration = missing column) rather
    // than swallowing them into a misleading "no connection" 404.
    if (connErr) return NextResponse.json({ error: `GHL connection lookup failed: ${connErr.message}` }, { status: 500 });
    if (!conn) return NextResponse.json({ error: "No GoHighLevel connection for this client" }, { status: 404 });
    if (!conn.is_active) return NextResponse.json({ error: "GoHighLevel connection is inactive" }, { status: 400 });
    // Opt-in gate: never write to a CRM unless the admin explicitly enabled it.
    if (!conn.push_reservations_enabled) {
      return NextResponse.json({ skipped: true, message: "Reservation push is disabled for this client" });
    }

    const token = await decryptToken(conn.access_token);
    const locationId = conn.location_id as string;
    const clientName = (await db.from("tenants").select("name").eq("id", id).maybeSingle()).data?.name ?? "";

    const includedPropertyIds = await resolvePropertyIds(db, id);

    // Same direct-booking selection the Meta CAPI send uses: revenue-bearing
    // confirmed stays on a direct channel that haven't been pushed yet.
    type BookingRow = {
      id: string; external_id: string; check_in: string | null; check_out: string | null;
      total_revenue: number | null; platform: string | null; raw_data: Record<string, unknown> | null;
      property: { name?: string } | null;
    };
    const all: BookingRow[] = [];
    let offset = 0;
    while (true) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q: any = db
        .from("pms_bookings")
        .select("id, external_id, check_in, check_out, total_revenue, platform, raw_data, property:pms_properties(name)")
        .eq("tenant_id", id)
        .in("status", ["confirmed", "checked_in", "checked_out"])
        .is("ghl_pushed_at", null)
        .not("total_revenue", "is", null)
        .gt("total_revenue", 0)
        .or(DIRECT_BOOKING_OR_FILTER)
        // check_in DESC = newest stay first (drives newest-wins per-email dedup);
        // id is a unique tiebreaker so >1000-row backlogs can't skip/dup at page edges.
        .order("check_in", { ascending: false })
        .order("id", { ascending: true })
        .range(offset, offset + 999);
      if (includedPropertyIds) q = q.in("property_id", includedPropertyIds);
      const { data: page } = await q;
      if (!page?.length) break;
      all.push(...(page as BookingRow[]));
      if (page.length < 1000) break;
      offset += 1000;
    }
    // Authoritative direct-only check (the exact-match SQL filter misses per-PMS
    // OTA label variants; OTA bookings must never be pushed as "direct booking").
    const direct = all.filter((b) => isDirectPlatform(b.platform));

    // Group by guest email: one GHL contact per guest (email is GHL's dedup key).
    // `direct` is newest-stay-first, so the FIRST booking seen for an email is the
    // representative whose dates/revenue/property populate the contact — newest
    // stay wins, deterministically (no upsert race, no oldest-overwrites-newest).
    // Every other booking for that email is a duplicate we still dequeue.
    // Coupon codes ride along as a GHL custom field (coupon_code) so the team
    // can segment guests by promo. Hostaway stores an id, so resolve the
    // id->name map once per run; best-effort, never blocks the push.
    const needsHostawayNames = direct.some((b) => (b.raw_data ?? {} as Record<string, unknown>).reservationCouponId != null);
    const hostawayNames = needsHostawayNames ? await resolveHostawayCouponNames(id).catch(() => new Map<string, string>()) : new Map<string, string>();

    type Group = { key: string; contact: GhlBookingContact; repId: string; dupIds: string[] };
    const groups = new Map<string, Group>();
    const noEmailIds: string[] = [];
    for (const b of direct) {
      const g = extractGuestData((b.raw_data ?? {}) as Record<string, unknown>);
      if (!g.email) { noEmailIds.push(b.id); continue; }
      const key = g.email.trim().toLowerCase();
      const existing = groups.get(key);
      if (existing) { existing.dupIds.push(b.id); continue; }
      const { firstName, lastName } = splitName(g.name);
      groups.set(key, {
        key,
        repId: b.id,
        dupIds: [],
        contact: {
          email: g.email,
          firstName,
          lastName,
          phone: g.phoneE164 ?? undefined, // E.164 - GHL validates + rejects bare/intl digits
          propertyName: b.property?.name ?? undefined,
          checkIn: YMD(b.check_in),
          checkOut: YMD(b.check_out),
          bookingDate: tsToYmd(g.reservationTs),
          revenue: b.total_revenue ?? undefined,
          bookingReference: b.external_id || undefined,
          couponCode: couponCodeFromRaw(b.raw_data, hostawayNames),
        },
      });
    }
    const allGroups = [...groups.values()];

    // Bounded, time-budgeted: one upsert PER GUEST (not per booking).
    const batch = allGroups.slice(0, MAX_PER_RUN);
    const deadline = Date.now() + WALL_CLOCK_MS;
    const sentRepIds: string[] = []; // representative booking of each pushed contact -> 'sent'
    const dedupedIds: string[] = []; // that guest's other bookings -> 'deduped' (dequeued, not re-counted)
    let failed = 0;
    let authFailed = false;
    let lastError = "";

    // Contacts that already existed in GHL before our upsert touched them: GHL
    // only applies `source` at CREATE time, so these keep whatever source they
    // had - usually blank (imports / manual adds). Ops wants those to read
    // "HG-AI" instead of empty, so they queue for a source-heal pass below.
    const preexistingIds: string[] = [];

    for (let i = 0; i < batch.length && Date.now() < deadline && !authFailed; i += CONCURRENCY) {
      const slice = batch.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(
        slice.map((grp) => upsertGhlContact({ locationId, token, source: `${clientName} — direct booking`, contact: grp.contact }))
      );
      settled.forEach((r, j) => {
        const grp = slice[j];
        if (r.status === "fulfilled") {
          sentRepIds.push(grp.repId);
          dedupedIds.push(...grp.dupIds);
          // isNew === true -> created by us, source already stamped. Anything
          // else (false, or an API response that didn't say) gets checked.
          if (r.value.id && r.value.isNew !== true) preexistingIds.push(r.value.id);
        } else if (r.reason instanceof GhlAuthError) {
          authFailed = true;
          lastError = r.reason.message;
        } else {
          failed++;
          lastError = r.reason instanceof Error ? r.reason.message : String(r.reason);
        }
      });
    }

    // Source-heal pass: for pre-existing contacts, read the current source and
    // stamp "HG-AI" only where it's blank. Best-effort - a heal failure never
    // fails the push (the contact itself landed fine). Deliberately throttled
    // (lower concurrency, capped per run) so these extra read+write calls don't
    // consume the GHL rate-limit budget the upserts above need - unhealed
    // contacts simply get picked up on a later run.
    let sourcesHealed = 0;
    const HEAL_CONCURRENCY = 2;
    const MAX_HEALS_PER_RUN = 100;
    const healIds = preexistingIds.slice(0, MAX_HEALS_PER_RUN);
    const ghlHeaders = { Authorization: `Bearer ${token}`, Version: "2021-07-28", Accept: "application/json" };
    for (let i = 0; i < healIds.length && Date.now() < deadline && !authFailed; i += HEAL_CONCURRENCY) {
      const slice = healIds.slice(i, i + HEAL_CONCURRENCY);
      await Promise.allSettled(
        slice.map(async (contactId) => {
          const res = await ghlFetch(`https://services.leadconnectorhq.com/contacts/${contactId}`, { headers: ghlHeaders });
          if (!res.ok) return;
          const j = (await res.json().catch(() => ({}))) as { contact?: { source?: string | null } };
          const src = j.contact?.source;
          if (!src || !String(src).trim()) {
            await setGhlContactSource({ token, contactId, source: "HG-AI" });
            sourcesHealed++;
          }
        })
      );
    }

    // Stamp (dequeue) in one pass per status. Only 'sent' rows count as contacts.
    // Failed groups stay unstamped and retry next run; no-email + duplicate rows
    // are dequeued so they never re-process, but are NOT counted as contacts.
    const now = new Date().toISOString();
    const stamp = async (ids: string[], status: string) => {
      for (let i = 0; i < ids.length; i += 500) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (db as any).from("pms_bookings")
          .update({ ghl_pushed_at: now, ghl_push_status: status })
          .in("id", ids.slice(i, i + 500));
      }
    };
    await stamp(sentRepIds, "sent");
    await stamp(dedupedIds, "deduped");
    await stamp(noEmailIds, "skipped_no_email");

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (db as any).from("ghl_connections")
      .update({ last_push_at: now, last_push_error: authFailed || failed > 0 ? lastError.slice(0, 500) : null })
      .eq("tenant_id", id);

    const sent = sentRepIds.length; // GHL contacts upserted (unique guests)
    const remaining = allGroups.length - sent; // guests not yet delivered (failed + not-attempted)

    if (authFailed && sent === 0) {
      return NextResponse.json(
        { error: `GoHighLevel rejected the token — it needs contacts.write scope. ${lastError}`, sent: 0, skipped_no_email: noEmailIds.length },
        { status: 400 }
      );
    }

    return NextResponse.json({
      sent,
      sent_at: sent > 0 ? now : null,
      contacts: sent,
      bookings_covered: sentRepIds.length + dedupedIds.length,
      skipped_no_email: noEmailIds.length,
      sources_healed: sourcesHealed,
      failed,
      remaining,
      total_direct_unsent: direct.length,
      message:
        `${sent} guest${sent === 1 ? "" : "s"} upserted to GoHighLevel` +
        (dedupedIds.length ? ` (covering ${sentRepIds.length + dedupedIds.length} bookings)` : "") +
        (sourcesHealed ? ` · ${sourcesHealed} blank source${sourcesHealed === 1 ? "" : "s"} set to HG-AI` : "") +
        (noEmailIds.length ? ` · ${noEmailIds.length} skipped (no email)` : "") +
        (failed ? ` · ${failed} failed` : "") +
        (remaining > 0 ? ` · ${remaining} still pending (run again to continue)` : ""),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[ghl/push-reservations]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
