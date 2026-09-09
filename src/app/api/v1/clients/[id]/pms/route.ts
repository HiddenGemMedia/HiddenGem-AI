import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { encryptCredentials } from "@/lib/crypto/credentials";
import { createPMSAdapter } from "@/lib/pms/factory";
import type { PMSProvider } from "@/lib/pms/adapter";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { REVENUE_STATUSES, CALENDAR_BLOCKING_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";
import { isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";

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
      revenueByMonth: [] as Array<{ key: string; monthShort: string; revenueDirect: number; revenueAllChannels: number; nights: number; nightsDirect: number; adrDirect: number; adrAllChannels: number }>,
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

      // Both charts answer "of what we've SOLD in a period, what does it look
      // like?" - so they window on booked_at, not on the stay date. The period
      // is either "mtd" (day 1 of this month through today) or an explicit
      // YYYY-MM past month; anything else means the default all-time sample.
      // Both params accept the same values and are parsed the same way; the
      // dashboard drives them from one selector but they stay independent so
      // an existing caller passing only one still behaves.
      const nowForLead = new Date();
      function parsePeriod(raw: string | null): { mode: "all" | "period"; startStr: string; endExStr: string } {
        const ALL = { mode: "all" as const, startStr: "", endExStr: "" };
        if (!raw) return ALL;
        if (raw === "mtd") {
          return {
            mode: "period",
            startStr: new Date(Date.UTC(nowForLead.getUTCFullYear(), nowForLead.getUTCMonth(), 1))
              .toISOString().split("T")[0],
            // Exclusive: tomorrow, so bookings made today are included.
            endExStr: new Date(nowForLead.getTime() + 86400000).toISOString().split("T")[0],
          };
        }
        if (/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) {
          const [y, m] = raw.split("-").map(Number);
          return {
            mode: "period",
            startStr: new Date(Date.UTC(y, m - 1, 1)).toISOString().split("T")[0],
            endExStr: new Date(Date.UTC(y, m, 1)).toISOString().split("T")[0],
          };
        }
        return ALL; // malformed - fall back rather than 500
      }
      const leadPeriod = parsePeriod(req.nextUrl.searchParams.get("lead_window"));
      const stayPeriod = parsePeriod(req.nextUrl.searchParams.get("stay_window"));
      const leadWindow = leadPeriod.mode === "period" ? "mtd" : "all";
      const stayWindow = stayPeriod.mode === "period" ? "mtd" : "all";

      // Fire the MTD stay-length sample now too (independent of the lead-time
      // sample above) so it overlaps with the revenue paging loop below.
      const mtdStaySamplePromise = stayWindow === "mtd"
        ? (() => {
            let q = db.from("pms_bookings")
              .select("check_in, check_out, platform")
              .eq("tenant_id", id)
              .in("status", REVENUE_STATUSES)
              // booked_at with a check_in fallback for the <3% of rows that
              // have none, the same two-arm rule as every booked-date read.
              .or(
                `and(booked_at.gte.${stayPeriod.startStr},booked_at.lt.${stayPeriod.endExStr}),` +
                  `and(booked_at.is.null,check_in.gte.${stayPeriod.startStr},check_in.lt.${stayPeriod.endExStr})`
              )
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
            .select("check_in, booked_at, platform")
            .eq("tenant_id", id)
            .in("status", REVENUE_STATUSES)
            .gte("booked_at", leadPeriod.startStr)
            .lt("booked_at", leadPeriod.endExStr)
            .limit(2000)
        : db.from("pms_bookings")
            .select("check_in, raw_data, platform")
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
      // platform drives the direct-vs-OTA split and booked_at the booked-month
      // buckets. raw_data is no longer loaded here: the team's PMS Reporting
      // sheet dates revenue by the reservation's booked-on date, which is the
      // canonical booked_at column, so re-parsing the payload for it only
      // added a heavy JSONB blob per row and a second, adapter-specific answer.
      const bookings: Array<{ check_in: string | null; check_out: string | null; total_revenue: number | null; status: string | null; platform: string | null; booked_at: string | null }> = [];
      let pageOffset = 0;
      while (true) {
        let q = db
          .from("pms_bookings")
          .select("check_in, check_out, total_revenue, status, platform, booked_at")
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
        bookings.push(...(page ?? []));
        if ((page ?? []).length < PAGE) break;
        pageOffset += PAGE;
      }
      // Two separate attributions keyed by UTC month:
      //  - stayMap  (by CHECK-IN month): nights + revenue → drives ADR and the
      //    ADR/pricing trend chart, which must stay stay-based (a stay's rate
      //    belongs to the month it's occupied, incl. future months).
      //  - madeRevMap (by the month the booking was MADE): revenue only → the
      //    "Revenue by Month" bar chart (marketing/booking-pace view).
      // Both carry an all-channel and a direct-only pair. Direct is what the
      // account managers' PMS Reporting sheet (27 Aug 2026) produces by hand -
      // OTA bookings excluded via the shared classifier - and is what the
      // dashboard renders; nights stay all-channel because a stay is a stay
      // whatever channel sold it. Direct ADR divides direct revenue by direct
      // nights so it is a real per-night rate, not direct money over all nights.
      // The booked-on month comes from the canonical booked_at column (check_in
      // fallback for the <3% of old payloads without one), which is the sheet's
      // date basis, rather than a re-parse of raw_data.
      type StayAgg = { revenue: number; nights: number; revenueDirect: number; nightsDirect: number };
      const stayMap = new Map<string, StayAgg>();
      const madeRevMap = new Map<string, { revenue: number; revenueDirect: number }>();
      const stayBuckets = [0, 0, 0, 0, 0];
      let nightsSum = 0;
      let nightsCount = 0;

      for (const b of bookings) {
        if (!b.check_in || !b.check_out) continue;
        // Owner stays are not guest bookings: out of revenue, nights and the
        // stay-length buckets alike (same rule as the revenue snapshot).
        if (isOwnerStay(b.platform)) continue;
        const nights = Math.round(
          (new Date(b.check_out).getTime() - new Date(b.check_in).getTime()) / 86400000
        );
        if (nights <= 0) continue;
        // Floored at zero like the MTD KPI (clampBookingRevenue), so a refund
        // row cannot pull a month's bar or its direct ADR below the KPI card.
        const rev = clampBookingRevenue(b.total_revenue);
        const direct = isDirectPlatform(b.platform);
        // The widened pull carries rows merely BOOKED in the window whose stays
        // are outside it; they feed madeRevMap below but must not move the
        // stay-month series, the nights average, or the stay-length buckets.
        const inStayWindow = b.check_in >= windowStart && b.check_in <= windowEnd;

        // Nights + ADR → stay (check-in) month.
        if (inStayWindow) {
          const stayKey = String(b.check_in).slice(0, 7);
          const s = stayMap.get(stayKey) ?? { revenue: 0, nights: 0, revenueDirect: 0, nightsDirect: 0 };
          s.revenue += rev;
          s.nights += nights;
          if (direct) { s.revenueDirect += rev; s.nightsDirect += nights; }
          stayMap.set(stayKey, s);
        }

        // Revenue bars → the month the booking was MADE, on booked_at with a
        // check_in fallback (the sheet's rule; the fallback only touches the
        // <3% tail of old Hospitable payloads with no booked-on date).
        // booked_at is a UTC timestamptz string, so slice(0, 7) is the UTC
        // month and matches the keys built above.
        const madeKey = String(b.booked_at ?? b.check_in).slice(0, 7);
        const m = madeRevMap.get(madeKey) ?? { revenue: 0, revenueDirect: 0 };
        m.revenue += rev;
        if (direct) m.revenueDirect += rev;
        madeRevMap.set(madeKey, m);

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
        const s = stayMap.get(key) ?? { revenue: 0, nights: 0, revenueDirect: 0, nightsDirect: 0 };
        const m = madeRevMap.get(key) ?? { revenue: 0, revenueDirect: 0 };
        return {
          key,
          monthShort,
          // revenue*: attributed to the booking-made month (marketing view).
          // Direct is what the dashboard shows; AllChannels is carried so the
          // old all-channel number is not lost for anyone who wants both.
          revenueDirect: Math.round(m.revenueDirect),
          revenueAllChannels: Math.round(m.revenue),
          // nights + adr*: attributed to the stay (check-in) month
          nights: s.nights,
          nightsDirect: s.nightsDirect,
          adrDirect: s.nightsDirect > 0 ? Math.round(s.revenueDirect / s.nightsDirect) : 0,
          adrAllChannels: s.nights > 0 ? Math.round(s.revenue / s.nights) : 0,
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
        for (const b of (mtdStayRows ?? []) as Array<{ check_in: string | null; check_out: string | null; platform: string | null }>) {
          if (!b.check_in || !b.check_out) continue;
          if (isOwnerStay(b.platform)) continue; // not a guest stay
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
        for (const b of (leadSample ?? []) as Array<{ check_in: string | null; booked_at: string | null; platform: string | null }>) {
          if (!b.check_in || !b.booked_at) continue;
          if (isOwnerStay(b.platform)) continue; // not a guest booking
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
        for (const b of (leadSample ?? []) as Array<{ check_in: string | null; raw_data: Record<string, unknown> | null; platform: string | null }>) {
          if (!b.check_in || !b.raw_data) continue;
          if (isOwnerStay(b.platform)) continue; // not a guest booking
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
            if (!b.check_in || isOwnerStay(b.platform)) continue;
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
        // Guest bookings only: owner stays are out of every figure above, so
        // they must not inflate the count either (same rule as public/pms).
        bookingCount: bookings.filter((b) => !isOwnerStay(b.platform)).length,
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
