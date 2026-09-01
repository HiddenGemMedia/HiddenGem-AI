import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { encryptCredentials } from "@/lib/crypto/credentials";
import { createPMSAdapter } from "@/lib/pms/factory";
import type { PMSProvider } from "@/lib/pms/adapter";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { REVENUE_STATUSES, CALENDAR_BLOCKING_STATUSES } from "@/lib/pms/statuses";
import { extractGuestData } from "@/lib/meta/guest-data";

export const maxDuration = 30;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getServiceClient();
  const dataType = req.nextUrl.searchParams.get("data_type");

  // analytics - revenue by month, length of stay, booking lead time, ADR
  if (dataType === "analytics") {
    // Always return a valid shape - never 500. Errors are embedded in the response.
    const empty = {
      revenueByMonth: [] as Array<{ key: string; monthShort: string; revenue: number; nights: number; adr: number }>,
      stayDistribution: [
        { label: "1 night",            pct: 0 },
        { label: "2 nights (weekend)", pct: 0 },
        { label: "3–4 nights",         pct: 0 },
        { label: "5–7 nights",         pct: 0 },
        { label: "7+ nights",          pct: 0 },
      ],
      leadDistribution: [
        { label: "0–7 days (last-minute)", pct: 0 },
        { label: "8–21 days",              pct: 0 },
        { label: "22–45 days",             pct: 0 },
        { label: "46–90 days",             pct: 0 },
        { label: "90+ days (early bird)",  pct: 0 },
      ],
      hasLeadData: false,
      bookingCount: 0,
      avgNights: 0,
    };

    try {
      // Rolling 25-month window: 12 months back → 12 months forward, current month at index 12
      const months12: Array<{ key: string; monthShort: string }> = Array.from({ length: 25 }, (_, i) => {
        const d = new Date();
        d.setDate(1);
        d.setMonth(d.getMonth() - 12 + i); // -12 to +12 relative to current month
        const monthName = d.toLocaleDateString("en-US", { month: "short" });
        const yr = String(d.getFullYear()).slice(2);
        return {
          key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
          monthShort: `${monthName} '${yr}`,
        };
      });

      // Optional single-property filter (when a specific listing is selected in the UI)
      const singlePropertyId = req.nextUrl.searchParams.get("property_id");

      // Resolve property filter: single property > explicit selection > keyword filter > all
      let propertyIds: string[] | null = null;
      if (singlePropertyId) {
        propertyIds = [singlePropertyId];
      } else {
        propertyIds = await resolvePropertyIds(db, id);
        if (propertyIds?.length === 0) return NextResponse.json({ ...empty, bookingCount: 0 });
      }

      // "mtd" scopes the Booking Lead Time chart to bookings MADE (booked_at)
      // day 1 of this month through today, instead of the default rolling
      // sample of the most recent bookings regardless of when they were made -
      // answers "of what we've sold so far this month, how far ahead do they arrive?"
      const leadWindow = req.nextUrl.searchParams.get("lead_window") === "mtd" ? "mtd" : "all";
      // Same idea for Length of Stay: "of what we've sold so far this month,
      // how long are those stays?" - independent toggle, same month bounds.
      const stayWindow = req.nextUrl.searchParams.get("stay_window") === "mtd" ? "mtd" : "all";
      const nowForLead = new Date();
      const leadMonthStartStr = new Date(Date.UTC(nowForLead.getUTCFullYear(), nowForLead.getUTCMonth(), 1))
        .toISOString().split("T")[0];
      const leadTomorrowStr = new Date(nowForLead.getTime() + 86400000).toISOString().split("T")[0];

      // Fire the MTD stay-length sample now too (independent of the lead-time
      // sample above) so it overlaps with the revenue paging loop below.
      const mtdStaySamplePromise = stayWindow === "mtd"
        ? (() => {
            let q = db.from("pms_bookings")
              .select("check_in, check_out")
              .eq("tenant_id", id)
              .in("status", REVENUE_STATUSES)
              .gte("booked_at", leadMonthStartStr)
              .lt("booked_at", leadTomorrowStr)
              .limit(2000);
            if (propertyIds) q = q.in("property_id", propertyIds);
            return q;
          })()
        : Promise.resolve({ data: null });

      // Date bounds for the rolling 25-month window (months12 already built above)
      const windowStart = months12[0].key + "-01";
      const [wLastYear, wLastMonth] = months12[24].key.split("-").map(Number);
      const windowEnd = new Date(Date.UTC(wLastYear, wLastMonth, 0)).toISOString().split("T")[0];

      // Fire the lead-time sample NOW so it runs concurrently with the revenue
      // paging below (the two queries are independent). Calling .then() starts
      // the request; we await the result after the paging loop completes.
      // Two shapes: "all" samples the most recent bookings and reads raw_data
      // for a creation date (unreliable JSONB extraction in .select(), so the
      // blob is loaded and parsed in JS); "mtd" filters directly on the
      // canonical booked_at column - no raw_data parsing needed.
      let leadQuery = leadWindow === "mtd"
        ? db.from("pms_bookings")
            .select("check_in, booked_at")
            .eq("tenant_id", id)
            .in("status", REVENUE_STATUSES)
            .gte("booked_at", leadMonthStartStr)
            .lt("booked_at", leadTomorrowStr)
            .limit(2000)
        : db.from("pms_bookings")
            .select("check_in, raw_data")
            .eq("tenant_id", id)
            .in("status", REVENUE_STATUSES)
            .not("raw_data", "is", null)
            .order("check_in", { ascending: false })
            .limit(singlePropertyId ? 500 : 150); // larger sample for single property
      if (propertyIds) leadQuery = leadQuery.in("property_id", propertyIds);
      const leadSamplePromise = leadQuery.then((r) => r);

      // Supabase PostgREST hard-caps at 1000 rows regardless of .limit(); page
      // in 1000-row batches until exhausted (large tenants exceed 4000 rows in
      // a 12-month window, so a fixed page count would silently truncate).
      const PAGE = 1000;
      const bookings: Array<{ check_in: string | null; check_out: string | null; total_revenue: number | null; status: string | null; raw_data: Record<string, unknown> | null }> = [];
      let pageOffset = 0;
      while (true) {
        let q = db
          .from("pms_bookings")
          .select("check_in, check_out, total_revenue, status, raw_data")
          .eq("tenant_id", id)
          .in("status", REVENUE_STATUSES)
          // BOTH populations in one window (24 Aug 2026): the stay series needs
          // rows whose CHECK-IN is in the window; the "Revenue by Month" bar
          // chart is a BOOKED-month view (madeRevMap below) and needs rows
          // BOOKED in the window even when their stay is beyond it. Windowing
          // on check_in alone left the bars short - Stay on 30a's July bar was
          // missing $34,216 of revenue booked in July for later stays. The
          // timestamptz arm gets an exclusive next-day bound.
          .or(
            `and(check_in.gte.${windowStart},check_in.lte.${windowEnd}),` +
              `and(booked_at.gte.${windowStart},booked_at.lt.${new Date(new Date(`${windowEnd}T00:00:00Z`).getTime() + 86400000).toISOString().split("T")[0]})`
          )
          .order("check_in", { ascending: true })
          .range(pageOffset, pageOffset + PAGE - 1);
        if (propertyIds) q = q.in("property_id", propertyIds);
        const { data: page, error: qErr } = await q;
        if (qErr) {
          console.error("[pms/analytics] db error:", qErr.message);
          return NextResponse.json({ ...empty, dbError: qErr.message });
        }
        // raw_data is Json in the generated types; this loader treats it as an
        // object blob (extractGuestData guards non-object values), so cast here.
        bookings.push(...((page ?? []) as unknown as typeof bookings));
        if ((page ?? []).length < PAGE) break;
        pageOffset += PAGE;
      }
      // Two separate attributions keyed by UTC month:
      //  - stayMap  (by CHECK-IN month): nights + revenue → drives ADR and the
      //    ADR/pricing trend chart, which must stay stay-based (a stay's rate
      //    belongs to the month it's occupied, incl. future months).
      //  - madeRevMap (by the month the booking was MADE): revenue only → the
      //    "Revenue by Month" bar chart (marketing/booking-pace view).
      // Booking-made date comes from extractGuestData (canonical, ~16 per-PMS
      // field names) instead of a hand-rolled 5-field probe, and uses UTC to
      // match the month keys built above (and the rest of the codebase).
      const stayMap = new Map<string, { revenue: number; nights: number }>();
      const madeRevMap = new Map<string, number>();
      const stayBuckets = [0, 0, 0, 0, 0];
      let nightsSum = 0;
      let nightsCount = 0;

      function madeMonthKey(raw: Record<string, unknown> | null): string | null {
        if (!raw) return null;
        const { reservationTs } = extractGuestData(raw);
        if (!reservationTs) return null;
        const d = new Date(reservationTs * 1000);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      }

      for (const b of bookings) {
        if (!b.check_in || !b.check_out) continue;
        const nights = Math.round(
          (new Date(b.check_out).getTime() - new Date(b.check_in).getTime()) / 86400000
        );
        if (nights <= 0) continue;
        const rev = Number(b.total_revenue) || 0;
        // The widened pull carries rows merely BOOKED in the window whose stays
        // are outside it; they feed madeRevMap below but must not move the
        // stay-month series, the nights average, or the stay-length buckets.
        const inStayWindow = b.check_in >= windowStart && b.check_in <= windowEnd;

        // Nights + ADR → stay (check-in) month.
        if (inStayWindow) {
          const stayKey = String(b.check_in).slice(0, 7);
          const s = stayMap.get(stayKey) ?? { revenue: 0, nights: 0 };
          s.revenue += rev;
          s.nights += nights;
          stayMap.set(stayKey, s);
        }

        // Revenue bars → the month the booking was MADE. No fallback: a booking
        // with no recorded creation date is left out of this chart rather than
        // misattributed to its (possibly future) stay month.
        const madeKey = madeMonthKey(b.raw_data);
        if (madeKey) madeRevMap.set(madeKey, (madeRevMap.get(madeKey) ?? 0) + rev);

        if (inStayWindow) {
          nightsSum += nights;
          nightsCount++;

          if (nights === 1)      stayBuckets[0]++;
          else if (nights === 2) stayBuckets[1]++;
          else if (nights <= 4)  stayBuckets[2]++;
          else if (nights <= 7)  stayBuckets[3]++;
          else                   stayBuckets[4]++;
        }
      }

      const revenueByMonth = months12.map(({ key, monthShort }) => {
        const s = stayMap.get(key) ?? { revenue: 0, nights: 0 };
        return {
          key,
          monthShort,
          // revenue: attributed to the booking-made month (marketing view)
          revenue: Math.round(madeRevMap.get(key) ?? 0),
          // nights + adr: attributed to the stay (check-in) month
          nights: s.nights,
          adr: s.nights > 0 ? Math.round(s.revenue / s.nights) : 0,
        };
      });

      let finalStayBuckets = stayBuckets;
      let finalNightsSum = nightsSum;
      let finalNightsCount = nightsCount;
      let stayBookingCount = nightsCount;

      if (stayWindow === "mtd") {
        // Of bookings MADE this month, how long are those stays? Independent
        // sample from the 25-month check-in-based one above.
        const mtdBuckets = [0, 0, 0, 0, 0];
        let mtdNightsSum = 0;
        let mtdNightsCount = 0;
        const { data: mtdStayRows } = await mtdStaySamplePromise;
        for (const b of (mtdStayRows ?? []) as Array<{ check_in: string | null; check_out: string | null }>) {
          if (!b.check_in || !b.check_out) continue;
          const nights = Math.round((new Date(b.check_out).getTime() - new Date(b.check_in).getTime()) / 86400000);
          if (nights <= 0) continue;
          mtdNightsSum += nights;
          mtdNightsCount++;
          if (nights === 1)      mtdBuckets[0]++;
          else if (nights === 2) mtdBuckets[1]++;
          else if (nights <= 4)  mtdBuckets[2]++;
          else if (nights <= 7)  mtdBuckets[3]++;
          else                   mtdBuckets[4]++;
        }
        finalStayBuckets = mtdBuckets;
        finalNightsSum = mtdNightsSum;
        finalNightsCount = mtdNightsCount;
        stayBookingCount = mtdNightsCount;
      }

      const totalStay = Math.max(finalStayBuckets.reduce((a, b) => a + b, 0), 1);
      const stayDistribution = [
        { label: "1 night",            pct: Math.round(finalStayBuckets[0] / totalStay * 100) },
        { label: "2 nights (weekend)", pct: Math.round(finalStayBuckets[1] / totalStay * 100) },
        { label: "3–4 nights",         pct: Math.round(finalStayBuckets[2] / totalStay * 100) },
        { label: "5–7 nights",         pct: Math.round(finalStayBuckets[3] / totalStay * 100) },
        { label: "7+ nights",          pct: Math.round(finalStayBuckets[4] / totalStay * 100) },
      ];

      // Lead time - extract creation date from raw_data in JS (PostgREST JSONB extraction
      // in .select() is unreliable across versions; safer to load raw_data for a small sample).
      // The query was fired before the paging loop above so it overlaps with it.
      const leadBuckets = [0, 0, 0, 0, 0];
      let hasLeadData = false;
      // True only when a sampled creation date actually filled a bucket - the
      // basis for leadMode (a createdAt field merely existing is not enough).
      let usedCreationDates = false;
      const { data: leadSample } = await leadSamplePromise;

      if (leadWindow === "mtd") {
        // booked_at is the canonical creation-date column - no raw_data parsing.
        for (const b of (leadSample ?? []) as Array<{ check_in: string | null; booked_at: string | null }>) {
          if (!b.check_in || !b.booked_at) continue;
          const created = new Date(b.booked_at);
          if (isNaN(created.getTime())) continue;
          const leadDays = Math.round(
            (new Date(String(b.check_in)).getTime() - created.getTime()) / 86400000
          );
          if (leadDays >= 0 && leadDays < 1000) {
            hasLeadData = true;
            usedCreationDates = true;
            if (leadDays <= 7)       leadBuckets[0]++;
            else if (leadDays <= 21) leadBuckets[1]++;
            else if (leadDays <= 45) leadBuckets[2]++;
            else if (leadDays <= 90) leadBuckets[3]++;
            else                     leadBuckets[4]++;
          }
        }
        // No arrival-window fallback here: the point of "mtd" is bookings MADE
        // this month specifically - falling back to "arrives soon regardless of
        // when it was booked" would silently defeat the scope the user asked for.
      } else {
        for (const b of (leadSample ?? []) as Array<{ check_in: string | null; raw_data: Record<string, unknown> | null }>) {
          if (!b.check_in || !b.raw_data) continue;
          const raw = b.raw_data as Record<string, unknown>;
          const createdStr = String(
            raw.createdAt ?? raw.bookingDate ?? raw.insertedOn ?? raw.created_at ??
            (raw.reservation ? (raw.reservation as Record<string,unknown>).createdAt : null) ?? ""
          );
          if (!createdStr || createdStr === "undefined" || createdStr === "null" || createdStr === "") continue;
          const created = new Date(createdStr);
          if (isNaN(created.getTime())) continue;
          const leadDays = Math.round(
            (new Date(String(b.check_in)).getTime() - created.getTime()) / 86400000
          );
          if (leadDays >= 0 && leadDays < 1000) {
            hasLeadData = true;
            usedCreationDates = true;
            if (leadDays <= 7)       leadBuckets[0]++;
            else if (leadDays <= 21) leadBuckets[1]++;
            else if (leadDays <= 45) leadBuckets[2]++;
            else if (leadDays <= 90) leadBuckets[3]++;
            else                     leadBuckets[4]++;
          }
        }

        // Fallback: if PMS doesn't store booking creation dates in raw_data,
        // show arrival-window distribution - how far ahead upcoming bookings check in.
        // Equally useful for campaign timing decisions. Only applies to the "all"
        // mode - "mtd" has no equivalent fallback (see comment above).
        if (!hasLeadData) {
          const todayMs = Date.now();
          for (const b of bookings) {
            if (!b.check_in) continue;
            const checkInMs = new Date(String(b.check_in) + "T00:00:00Z").getTime();
            if (checkInMs <= todayMs) continue;
            const daysAhead = Math.round((checkInMs - todayMs) / 86400000);
            if (daysAhead <= 7)       leadBuckets[0]++;
            else if (daysAhead <= 21) leadBuckets[1]++;
            else if (daysAhead <= 45) leadBuckets[2]++;
            else if (daysAhead <= 90) leadBuckets[3]++;
            else                      leadBuckets[4]++;
          }
          hasLeadData = leadBuckets.some(v => v > 0);
        }
      }

      // leadMode: 'creation' = actual lead time from booking date, 'arrival' = days until check-in (fallback).
      // Derived from the same flag that filled the buckets so the label always matches the data.
      const leadMode = usedCreationDates ? "creation" : "arrival";

      const totalLead = Math.max(leadBuckets.reduce((a, b) => a + b, 0), 1);
      // The booking-behaviour qualifiers only apply in creation mode; arrival
      // mode measures days until check-in, not when guests booked.
      const leadLabels = leadMode === "creation"
        ? ["0-7 days (last-minute)", "8-21 days", "22-45 days", "46-90 days", "90+ days (early bird)"]
        : ["0-7 days", "8-21 days", "22-45 days", "46-90 days", "90+ days"];
      const leadDistribution = leadLabels.map((label, i) => ({
        label,
        pct: Math.round(leadBuckets[i] / totalLead * 100),
      }));

      return NextResponse.json({
        revenueByMonth,
        stayDistribution,
        leadDistribution,
        hasLeadData,
        leadMode,
        leadWindow,
        stayWindow,
        // How many bookings fed stayDistribution/avgNights above - "all" uses
        // the 25-month rolling count, "mtd" uses the booked_at-scoped count.
        // Distinct from bookingCount (always the 25-month total) so the
        // frontend can gate the Length of Stay card correctly in mtd mode.
        stayBookingCount,
        bookingCount: bookings.length,
        // True average stay length - more accurate than reconstructing from rounded bucket pcts
        avgNights: finalNightsCount > 0 ? Math.round(finalNightsSum / finalNightsCount * 10) / 10 : 0,
      });
    } catch (err) {
      console.error("[pms/analytics] unexpected error:", err instanceof Error ? err.message : String(err));
      return NextResponse.json(empty); // always 200, never hang the frontend
    }
  }

  // bookings_range - returns bookings within a date range for the calendar
  if (dataType === "bookings_range") {
    const from       = req.nextUrl.searchParams.get("from");
    const to         = req.nextUrl.searchParams.get("to");
    const propertyId = req.nextUrl.searchParams.get("property_id");

    let query = db
      .from("pms_bookings")
      .select("check_in, check_out, status, total_revenue, platform")
      .eq("tenant_id", id)
      // Real stays (incl. legacy "closed") + owner blocks make dates unavailable;
      // checked_out = guest already left, don't mark as booked
      .in("status", CALENDAR_BLOCKING_STATUSES)
      .order("check_in", { ascending: true })
      .limit(2000);

    if (propertyId) {
      query = query.eq("property_id", propertyId);
    } else {
      // Scope to the tenant's own properties - tenants sharing a PMS account
      // sync the whole account's bookings under each tenant_id, and without
      // this the calendar shows other clients' stays.
      const includedPropertyIds = await resolvePropertyIds(db, id);
      if (includedPropertyIds) query = query.in("property_id", includedPropertyIds);
    }
    if (from) query = query.gte("check_out", from);
    if (to)   query = query.lte("check_in",  to);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ bookings: data ?? [] });
  }

  const { data, error } = await db
    .from("pms_connections")
    .select("id, provider, last_sync_at, sync_status, is_active, last_error")
    .eq("tenant_id", id)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ connection: data ?? null });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;

  let body: { provider: string; credentials: Record<string, string> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body.provider || !body.credentials) {
    return NextResponse.json({ error: "'provider' and 'credentials' are required" }, { status: 400 });
  }

  // Test the credentials before storing them
  try {
    const adapter = createPMSAdapter(body.provider as PMSProvider, body.credentials);
    const test = await adapter.testConnection();
    if (!test.ok) {
      return NextResponse.json({ error: `Connection test failed: ${test.error ?? "Invalid credentials"}` }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json(
      { error: `Connection test failed: ${err instanceof Error ? err.message : "Invalid credentials"}` },
      { status: 400 }
    );
  }

  const db = getServiceClient();

  const encryptedCredentials = await encryptCredentials(body.credentials);

  const { data, error } = await db
    .from("pms_connections")
    .upsert(
      {
        tenant_id: id,
        provider: body.provider as PMSProvider,
        credentials: encryptedCredentials,
        is_active: true,
        sync_status: "idle",
      },
      { onConflict: "tenant_id" }
    )
    .select("id, provider, last_sync_at, sync_status, is_active")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ connection: data });
}

// PATCH - reset a stuck sync back to idle
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getServiceClient();

  const { error } = await db
    .from("pms_connections")
    .update({ sync_status: "idle" })
    .eq("tenant_id", id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ reset: true });
}
