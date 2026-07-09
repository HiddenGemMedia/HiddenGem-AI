import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

/**
 * Uplisting API adapter — verified end-to-end against the live API (2026-07).
 *
 * Base: https://connect.uplisting.io   Auth: `Authorization: Basic base64(<api_key>)`
 * (base64 of the key ALONE — a trailing ":" is rejected as "Invalid Authorization
 * header format", and the wrong host api.uplisting.io returns that error for
 * everything).
 *
 * Two DIFFERENT response conventions on this API:
 *   - GET /properties  -> JSON:API `{ data: [{ id, type, attributes }], meta }`,
 *     paginated with page[number]/page[size]. Address is not exposed here.
 *   - GET /bookings/search?property_id=<id>  -> FLAT `{ bookings: [ {...} ],
 *     meta: { total_pages, total } }`, paginated with `?page=<n>`. property_id is
 *     REQUIRED (400 without it) — so bookings are fetched per property.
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
  cancelled: "cancelled",
  canceled: "cancelled",
  declined: "cancelled",
  pending: "inquiry",
  request: "inquiry",
  inquiry: "inquiry",
  enquiry: "inquiry",
};

type PropertyResource = { id?: string; attributes?: Record<string, unknown> };

export class UplistingAdapter implements PMSAdapter {
  readonly provider = "uplisting" as const;

  constructor(private credentials: UplistingCredentials) {}

  private authHeader(): string {
    // base64 of the API key ALONE (no "user:pass" colon) — verified against the live API.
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

  /** Bookings — flat `{ bookings, meta }`, per property, paginated with ?page=n. */
  async fetchBookings(_params?: BookingQueryParams): Promise<PMSBooking[]> {
    // property_id is required on /bookings/search, so iterate the account's properties.
    const propertyIds = (await this.fetchPropertyResources())
      .map((r) => String(r.id ?? ""))
      .filter(Boolean);

    // /bookings/search returns an EMPTY page when only property_id is sent (it
    // still reports meta.total) - a check_in date range is REQUIRED to get rows.
    // Use a wide window (past stays + far-future bookings) so nothing is missed.
    const now = new Date();
    const checkInFrom = `${now.getUTCFullYear() - 10}-01-01`;
    const checkInTo = `${now.getUTCFullYear() + 3}-12-31`;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const out: PMSBooking[] = [];
    for (const pid of propertyIds) {
      let page = 1;
      while (true) {
        const query = { property_id: pid, page: String(page), check_in_from: checkInFrom, check_in_to: checkInTo };
        let body = await this.get<{ bookings?: Record<string, unknown>[]; meta?: { total_pages?: number; total?: number } }>(
          "/bookings/search",
          query
        );
        let bs = Array.isArray(body.bookings) ? body.bookings : [];
        // Soft-throttle guard: under load Uplisting can return 200 with an empty
        // page while meta.total > 0. Retrying (with backoff) prevents silently
        // recording 0 bookings for a property that actually has some.
        for (let attempt = 0; bs.length === 0 && Number(body.meta?.total ?? 0) > 0 && attempt < 3; attempt++) {
          await sleep(500 * (attempt + 1));
          body = await this.get("/bookings/search", query);
          bs = Array.isArray(body.bookings) ? body.bookings : [];
        }
        for (const b of bs) out.push(this.mapBooking(b));
        const totalPages = Number(body.meta?.total_pages ?? 1);
        if (bs.length === 0 || page >= totalPages) break;
        page++;
        await sleep(150);
      }
      await sleep(200); // gap between properties so a burst doesn't trip the throttle
    }
    return out;
  }

  private mapBooking(b: Record<string, unknown>): PMSBooking {
    const rawStatus = String(b.status ?? "").toLowerCase();
    const channel = String(b.channel ?? b.source ?? "");
    return {
      externalId: String(b.id ?? ""),
      propertyExternalId: String(b.property_id ?? ""),
      status: STATUS_MAP[rawStatus] ?? (rawStatus || "confirmed"),
      checkIn: String(b.check_in ?? "").slice(0, 10),
      checkOut: String(b.check_out ?? "").slice(0, 10),
      guests: Number(b.number_of_guests ?? 0),
      totalRevenue: Number(b.gross_revenue ?? b.subtotal ?? b.accommodation_total ?? b.total_payout ?? 0),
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
