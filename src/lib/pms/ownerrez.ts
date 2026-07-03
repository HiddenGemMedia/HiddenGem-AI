import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

const BASE_URL = "https://api.ownerreservations.com/v2";

const STATUS_MAP: Record<string, string> = {
  Booked: "confirmed", Confirmed: "confirmed", Inquiry: "inquiry",
  Cancelled: "cancelled", Blocked: "blocked", Closed: "confirmed",
};

export class OwnerRezAdapter implements PMSAdapter {
  readonly provider = "ownerrez" as const;
  private authHeader: string;

  constructor(private credentials: { client_id: string; client_secret: string }) {
    this.authHeader = "Basic " + btoa(`${credentials.client_id}:${credentials.client_secret}`);
  }

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await pmsFetch(url.toString(), {
      headers: { Authorization: this.authHeader, Accept: "application/json" },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`OwnerRez API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
    }
    return res.json();
  }

  // OwnerRez v2 pages with limit/offset and returns an { items, limit,
  // offset, next_page_url } envelope (pageSize/page are not v2 params).
  private async getAll<T>(path: string, params: Record<string, string> = {}): Promise<T[]> {
    const LIMIT = 100;
    let offset = 0;
    const all: T[] = [];
    while (true) {
      const data = await this.get<{ items?: T[]; data?: T[] }>(path, {
        ...params, limit: String(LIMIT), offset: String(offset),
      });
      const items = data.items ?? data.data ?? [];
      all.push(...(items as T[]));
      if (items.length < LIMIT) break;
      offset += LIMIT;
      await new Promise((r) => setTimeout(r, 200));
    }
    return all;
  }

  async testConnection() {
    try { await this.get("/properties", { pageSize: "1" }); return { ok: true }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : "Unknown" }; }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const results = await this.getAll<unknown>("/properties");
    return results.map((l: unknown) => {
      const p = l as Record<string, unknown>;
      const addr = (p.address ?? {}) as Record<string, unknown>;
      return {
        externalId: String(p.id ?? ""),
        name: String(p.name ?? p.title ?? ""),
        address: {
          street: String(addr.street ?? addr.address1 ?? ""),
          city: String(addr.city ?? ""),
          state: String(addr.state ?? addr.stateProvince ?? ""),
          country: String(addr.country ?? addr.countryCode ?? ""),
        },
        bedrooms: Number(p.bedroomsCount ?? p.bedrooms ?? 0),
        bathrooms: Number(p.bathroomsCount ?? p.bathrooms ?? 0),
        amenities: Array.isArray(p.amenities) ? p.amenities.map(String) : [],
        basePrice: Number(p.basePrice ?? p.nightlyRate ?? 0),
        currency: String(p.currency ?? p.currencyCode ?? "USD"),
        rawData: p,
      };
    });
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    // include_guest adds guest names to the booking payload for match keys
    const query: Record<string, string> = { include_guest: "true" };
    if (params?.since) {
      // "Filter for bookings created or changed since a specific date"
      query.since_utc = params.since;
    } else {
      const from = params?.from ?? new Date(Date.now() - 90 * 86400000).toISOString().split("T")[0];
      const to   = params?.to   ?? new Date(Date.now() + 90 * 86400000).toISOString().split("T")[0];
      // /v2/bookings REQUIRES property_ids or since_utc even for date-window
      // queries ("Either 'property_ids' or 'since_utc' is required."). An
      // epoch since_utc satisfies the requirement; from/to then bound the
      // stays: from = departures on or after, to = arrivals on or before.
      query.since_utc = "2000-01-01T00:00:00Z";
      query.from = from;
      query.to   = to;
    }
    const results = await this.getAll<unknown>("/bookings", query);
    return results.map((r: unknown) => {
      const res = r as Record<string, unknown>;
      const rawStatus = String(res.status ?? "");
      return {
        externalId: String(res.id ?? ""),
        propertyExternalId: String(res.propertyId ?? res.propertyID ?? ""),
        status: STATUS_MAP[rawStatus] ?? rawStatus.toLowerCase(),
        checkIn: String(res.arrivalDate ?? res.checkIn ?? ""),
        checkOut: String(res.departureDate ?? res.checkOut ?? ""),
        guests: Number(res.adultCount ?? res.guests ?? 0),
        totalRevenue: Number(res.totalAmount ?? res.totalPrice ?? 0),
        platform: String(res.channelName ?? res.source ?? "direct"),
        rawData: res,
      };
    });
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> { return []; }
}
