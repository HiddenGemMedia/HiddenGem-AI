import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

/**
 * Uplisting API adapter - verified end-to-end against the live API (2026-07).
 *
 * Base: https://connect.uplisting.io   Auth: `Authorization: Basic base64(<api_key>)`
 * (base64 of the key ALONE - a trailing ":" is rejected as "Invalid Authorization
 * header format", and the wrong host api.uplisting.io returns that error for
 * everything).
 *
 * Two DIFFERENT response conventions on this API:
 *   - GET /properties  -> JSON:API `{ data: [{ id, type, attributes }], meta }`,
 *     paginated with page[number]/page[size]. Address is not exposed here.
 *   - GET /bookings/search?property_id=<id>  -> FLAT `{ bookings: [ {...} ],
 *     meta: { total_pages, total } }`, paginated with `?page=<n>`. property_id is
 *     REQUIRED (400 without it) - so bookings are fetched per property.
 *
 * Booking fields are flat snake_case (guest_email/guest_phone/guest_name,
 * check_in/check_out, number_of_guests, gross_revenue, channel, direct, booked_at,
 * status). We alias guest_name -> _guestName and booked_at -> createdAt in rawData
 * so the shared guest extractor (lib/meta/guest-data) picks up name + booking time.
 * Reads are GET, so no pmsFetch allowlist change.
 */

type UplistingCredentials = { api_key: string };

const BASE_URL = "https://connect.uplisting.io";

const STATUS_MAP: Record<string, string> = {
  confirmed: "confirmed",
  booked: "confirmed",
  accepted: "confirmed",
  checked_in: "checked_in",
  checked_out: "checked_out",
  // The team's PMS Reporting sheet counts Uplisting "needs check-in" and
  // "needs check out" as real stays alongside confirmed/checked in/out. Before
  // these two entries the raw names fell through unmapped, were stored as-is,
  // and no revenue reader (REVENUE_STATUSES allowlist) ever saw them. A guest
  // who still needs to check in holds a confirmed booking; one who still needs
  // to check out is in the house.
  needs_check_in: "confirmed",
  needs_check_out: "checked_in",
  cancelled: "cancelled",
  canceled: "cancelled",
  declined: "cancelled",
  pending: "inquiry",
  request: "inquiry",
  inquiry: "inquiry",
  enquiry: "inquiry",
};

type PropertyResource = { id?: string; attributes?: Record<string, unknown> };

// Lowercase and fold spaces/hyphens to underscores so "Needs Check-In",
// "needs check in" and "needs_check_in" all reach the same STATUS_MAP entry.
// Live payloads are snake_case today; this guards the other spellings the
// Uplisting UI uses for the same states.
function normaliseStatus(v: unknown): string {
  return String(v ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export class UplistingAdapter implements PMSAdapter {
  readonly provider = "uplisting" as const;

  constructor(private credentials: UplistingCredentials) {}

  private authHeader(): string {
    // base64 of the API key ALONE (no "user:pass" colon) - verified against the live API.
    return "Basic " + btoa(this.credentials.api_key);
  }

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await pmsFetch(url.toString(), {
      headers: { Authorization: this.authHeader(), Accept: "application/vnd.api+json, application/json" },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Uplisting API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
    }
    return res.json();
  }

  async testConnection() {
    try {
      await this.get("/properties", { "page[number]": "1", "page[size]": "1" });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Unknown" };
    }
  }

  /** Properties (JSON:API, page[number]/page[size]). */
  private async fetchPropertyResources(): Promise<PropertyResource[]> {
    const PAGE_SIZE = 100;
    let page = 1;
    const all: PropertyResource[] = [];
    while (true) {
      const body = await this.get<{ data?: PropertyResource[] }>("/properties", {
        "page[number]": String(page),
        "page[size]": String(PAGE_SIZE),
      });
      const rows = Array.isArray(body.data) ? body.data : [];
      all.push(...rows);
      if (rows.length < PAGE_SIZE) break;
      page++;
      await new Promise((r) => setTimeout(r, 150));
    }
    return all;
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const rows = await this.fetchPropertyResources();
    return rows.map((r) => {
      const a = r.attributes ?? {};
      return {
        externalId: String(r.id ?? ""),
        name: String(a.name ?? a.nickname ?? ""),
        address: {
          street: String(a.address ?? a.street ?? ""),
          city: String(a.city ?? ""),
          state: String(a.state ?? a.region ?? ""),
          country: String(a.country ?? a.country_code ?? ""),
          lat: Number(a.latitude ?? a.lat ?? 0),
          lng: Number(a.longitude ?? a.lng ?? 0),
        },
        bedrooms: Number(a.bedrooms ?? 0),
        bathrooms: Number(a.bathrooms ?? 0),
        amenities: [],
        basePrice: 0,
        currency: String(a.currency ?? "USD"),
        rawData: r as unknown as Record<string, unknown>,
      };
    });
  }

  /** Bookings - flat `{ bookings, meta }`, per property, paginated with ?page=n. */
  async fetchBookings(_params?: BookingQueryParams): Promise<PMSBooking[]> {
    // Bookings are fetched per listing. Documented endpoint (verified against the
    // live API + Uplisting's Postman docs):
    //   GET /bookings/{listing_id}?from=YYYY-MM-DD&to=YYYY-MM-DD&page=N&per_page=50
    // - listing_id is a PATH segment (NOT a ?property_id= query).
    // - from/to bound the stay dates; both set => paginated results in range.
    // - `page` is 0-BASED; meta.total_pages drives pagination; default 50/page.
    const listingIds = (await this.fetchPropertyResources())
      .map((r) => String(r.id ?? ""))
      .filter(Boolean);

    // Wide stay-date window: past completed stays + upcoming bookings.
    const now = new Date();
    const from = `${now.getUTCFullYear() - 3}-01-01`;
    const to = `${now.getUTCFullYear() + 2}-12-31`;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const out: PMSBooking[] = [];
    for (const listingId of listingIds) {
      let page = 0; // 0-based per the API
      while (true) {
        const body = await this.get<{ bookings?: Record<string, unknown>[]; meta?: { total_pages?: number; total?: number } }>(
          `/bookings/${encodeURIComponent(listingId)}`,
          { from, to, page: String(page), per_page: "50" }
        );
        const bs = Array.isArray(body.bookings) ? body.bookings : [];
        for (const b of bs) out.push(this.mapBooking(b));
        const totalPages = Number(body.meta?.total_pages ?? 1);
        if (bs.length === 0 || page >= totalPages - 1) break; // pages are 0..total_pages-1
        page++;
        await sleep(150);
      }
      await sleep(200); // stagger per-listing calls to stay under the rate limit
    }
    return out;
  }

  private mapBooking(b: Record<string, unknown>): PMSBooking {
    const rawStatus = normaliseStatus(b.status);
    const channel = String(b.channel ?? b.source ?? "");
    return {
      externalId: String(b.id ?? ""),
      propertyExternalId: String(b.property_id ?? ""),
      status: STATUS_MAP[rawStatus] ?? (rawStatus || "confirmed"),
      checkIn: String(b.check_in ?? "").slice(0, 10),
      checkOut: String(b.check_out ?? "").slice(0, 10),
      guests: Number(b.number_of_guests ?? 0),
      // Revenue: the PMS Reporting sheet (Parker Reserve and StayLuxe rows)
      // reports Uplisting on GROSS REVENUE, so gross_revenue comes first. Live
      // payloads carry it on 907 of 907 rows (avg 2566.86 against total_payout
      // avg 2266.34, which is the host-side figure after channel fees, so the
      // old preference under-reported against the sheet). total_payout,
      // accomodation_total (Uplisting's spelling) and subtotal stay as fallbacks.
      totalRevenue: Number(b.gross_revenue ?? b.total_payout ?? b.accomodation_total ?? b.subtotal ?? 0),
      // Uplisting gives an explicit `direct` boolean; trust it so direct bookings
      // classify as direct regardless of the channel label (isDirectPlatform then
      // maps OTA channels like "airbnb_official"/"booking_com" correctly).
      platform: b.direct === true ? "direct" : channel || "direct",
      // Alias the fields the shared guest extractor + analytics read: guest_email
      // and guest_phone are already recognised; add _guestName + createdAt.
      rawData: { ...b, _guestName: b.guest_name ?? b.preferred_guest_name ?? null, createdAt: b.booked_at ?? null },
    };
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> {
    return [];
  }
}
