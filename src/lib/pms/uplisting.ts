import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

/**
 * Uplisting API adapter.
 *
 * Docs: https://support.uplisting.io/docs/api (API access is invite-only - the
 * customer generates a key under Connect > API and Uplisting enables access).
 *
 * Host + auth VERIFIED against the live API (2026-07): base is
 * `https://connect.uplisting.io` and auth is `Authorization: Basic base64(<api_key>)`
 * (base64 of the key ALONE - a trailing ":" makes Uplisting return 401
 * {"error":"Invalid Authorization header format"}). The wrong host
 * (api.uplisting.io) returns that same format error for every request.
 *
 * Endpoints (verified valid, 401 with a dummy key = path exists, auth-first):
 *   - GET /properties          -> listings (JSON:API collection)
 *   - GET /bookings/search     -> query bookings (date-range window)
 *   - GET /bookings/upcoming   -> upcoming bookings (fallback)
 * Responses follow JSON:API: { data: [{ id, type, attributes, relationships }],
 * links: { next }, meta }. Reads are GET, so no pmsFetch allowlist change.
 *
 * Booking filter-param + attribute names are mapped defensively and should be
 * confirmed against a live payload on the first real sync.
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
};

type JsonApiResource = {
  id?: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { id?: string } | null }>;
};

export class UplistingAdapter implements PMSAdapter {
  readonly provider = "uplisting" as const;

  constructor(private credentials: UplistingCredentials) {}

  private authHeader(): string {
    // base64 of the API key ALONE (no "user:pass" colon) - verified against the
    // live API; a trailing ":" is rejected as "Invalid Authorization header format".
    return "Basic " + btoa(this.credentials.api_key);
  }

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await pmsFetch(url.toString(), {
      headers: {
        Authorization: this.authHeader(),
        Accept: "application/vnd.api+json, application/json",
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Uplisting API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
    }
    return res.json();
  }

  /** Page through a JSON:API collection via page[number]/page[size]. */
  private async getAll(path: string, params: Record<string, string> = {}): Promise<JsonApiResource[]> {
    const PAGE_SIZE = 100;
    let page = 1;
    const all: JsonApiResource[] = [];
    while (true) {
      const body = await this.get<{ data?: JsonApiResource[]; links?: { next?: string | null } }>(path, {
        ...params,
        "page[number]": String(page),
        "page[size]": String(PAGE_SIZE),
      });
      const rows = Array.isArray(body.data) ? body.data : [];
      all.push(...rows);
      const hasNext = Boolean(body.links?.next);
      if (rows.length === 0 || (!hasNext && rows.length < PAGE_SIZE)) break;
      page++;
      await new Promise((r) => setTimeout(r, 200));
    }
    return all;
  }

  async testConnection() {
    try {
      await this.get("/properties", { "page[size]": "1" });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Unknown" };
    }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const rows = await this.getAll("/properties");
    return rows.map((r) => {
      const a = r.attributes ?? {};
      return {
        externalId: String(r.id ?? a.id ?? ""),
        name: String(a.name ?? a.nickname ?? a.title ?? ""),
        address: {
          street: String(a.address ?? a.street ?? a.address_line_1 ?? ""),
          city: String(a.city ?? ""),
          state: String(a.state ?? a.region ?? ""),
          country: String(a.country ?? a.country_code ?? ""),
          lat: Number(a.latitude ?? a.lat ?? 0),
          lng: Number(a.longitude ?? a.lng ?? 0),
        },
        bedrooms: Number(a.bedrooms ?? a.number_of_bedrooms ?? 0),
        bathrooms: Number(a.bathrooms ?? a.number_of_bathrooms ?? 0),
        amenities: Array.isArray(a.amenities) ? (a.amenities as unknown[]).map(String) : [],
        basePrice: Number(a.base_price ?? a.nightly_price ?? a.price ?? 0),
        currency: String(a.currency ?? a.currency_code ?? "USD"),
        rawData: r as unknown as Record<string, unknown>,
      };
    });
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    // /bookings/search is the query endpoint; pass a check-in window (or an
    // updated-since filter for delta syncs). If search rejects the query we fall
    // back to /bookings/upcoming (upcoming-only) rather than fail the whole sync.
    const query: Record<string, string> = {};
    if (params?.since) {
      query["filter[updated_since]"] = params.since;
    } else {
      const from = params?.from ?? new Date(Date.now() - 400 * 86400000).toISOString().split("T")[0];
      const to   = params?.to   ?? new Date(Date.now() + 400 * 86400000).toISOString().split("T")[0];
      query["check_in_from"] = from;
      query["check_in_to"]   = to;
    }

    let rows: JsonApiResource[];
    try {
      rows = await this.getAll("/bookings/search", query);
    } catch {
      rows = await this.getAll("/bookings/upcoming");
    }
    return rows.map((r) => {
      const a = r.attributes ?? {};
      const rawStatus = String(a.status ?? "").toLowerCase();
      // JSON:API links the listing via relationships.listing.data.id; fall back
      // to a flat attribute if the payload is denormalised.
      const listingId =
        r.relationships?.listing?.data?.id ??
        r.relationships?.property?.data?.id ??
        a.listing_id ??
        a.property_id ??
        "";
      return {
        externalId: String(r.id ?? a.id ?? ""),
        propertyExternalId: String(listingId),
        status: STATUS_MAP[rawStatus] ?? (rawStatus || "confirmed"),
        checkIn: String(a.check_in ?? a.check_in_date ?? a.arrival ?? "").slice(0, 10),
        checkOut: String(a.check_out ?? a.check_out_date ?? a.departure ?? "").slice(0, 10),
        guests: Number(a.number_of_guests ?? a.guests ?? a.total_guests ?? 0),
        totalRevenue: Number(a.total_price ?? a.payout ?? a.total ?? a.revenue ?? 0),
        platform: String(a.channel ?? a.source ?? a.booking_channel ?? "direct"),
        rawData: r as unknown as Record<string, unknown>,
      };
    });
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> {
    return [];
  }
}
