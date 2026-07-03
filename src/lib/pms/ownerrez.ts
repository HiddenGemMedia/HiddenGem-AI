import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

const BASE_URL = "https://api.ownerreservations.com/v2";

// v2 BookingStatus enum is lowercase: active | canceled | pending.
// "active" = a real stay -> map to our confirmed. Legacy PascalCase values
// kept as fallbacks in case any v1-era payloads resurface.
const STATUS_MAP: Record<string, string> = {
  active: "confirmed", canceled: "cancelled", cancelled: "cancelled", pending: "pending",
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

    // Booking payloads carry guest NAMES only; emails and phones live on the
    // guest record (GET /v2/guests/{id}: email_addresses[], phones[]). Fetch
    // each unique guest once and inject the contact info into rawData.guest,
    // where extractGuestData (Meta CAPI + reports) already looks. Read-only
    // GETs; a failed guest fetch never fails the sync.
    const guestIds = [
      ...new Set(
        results
          .map((r) => String((r as Record<string, unknown>).guest_id ?? ""))
          .filter(Boolean)
      ),
    ];
    const guestContact = new Map<string, { email: string | null; phone: string | null }>();
    const CONCURRENCY = 4;
    for (let i = 0; i < guestIds.length; i += CONCURRENCY) {
      await Promise.all(
        guestIds.slice(i, i + CONCURRENCY).map(async (gid) => {
          try {
            const g = await this.get<Record<string, unknown>>(`/guests/${gid}`);
            const emails = (g.email_addresses as Array<{ address?: string; is_default?: boolean }> | undefined) ?? [];
            const phones = (g.phones as Array<{ number?: string; is_default?: boolean }> | undefined) ?? [];
            guestContact.set(gid, {
              email: emails.find((e) => e.is_default)?.address ?? emails[0]?.address ?? null,
              phone: phones.find((p) => p.is_default)?.number ?? phones[0]?.number ?? null,
            });
          } catch {
            /* guest lookup failure - booking still syncs, just without contact info */
          }
        })
      );
      if (i + CONCURRENCY < guestIds.length) await new Promise((r) => setTimeout(r, 150));
    }

    return results.map((r: unknown) => {
      const res = r as Record<string, unknown>;
      // OwnerRez v2 returns snake_case fields (property_id, arrival,
      // departure, total_amount, listing_site); the old camelCase names were
      // v1-era and never matched, so every booking was dropped by the
      // property-id filter. camelCase kept as fallback only.
      const rawStatus = String(res.status ?? "");
      const contact = guestContact.get(String(res.guest_id ?? ""));
      const guest = {
        ...((res.guest && typeof res.guest === "object" ? res.guest : {}) as Record<string, unknown>),
        ...(contact?.email ? { email: contact.email } : {}),
        ...(contact?.phone ? { phone: contact.phone } : {}),
      };
      return {
        externalId: String(res.id ?? ""),
        propertyExternalId: String(res.property_id ?? res.propertyId ?? res.propertyID ?? ""),
        status: STATUS_MAP[rawStatus] ?? rawStatus.toLowerCase(),
        checkIn: String(res.arrival ?? res.arrivalDate ?? res.checkIn ?? "").slice(0, 10),
        checkOut: String(res.departure ?? res.departureDate ?? res.checkOut ?? "").slice(0, 10),
        guests: Number(res.adults ?? res.adultCount ?? res.guests ?? 0),
        totalRevenue: Number(res.total_amount ?? res.totalAmount ?? res.totalPrice ?? 0),
        // listing_site identifies the OTA; empty/null = direct booking
        platform: String(res.listing_site ?? res.channelName ?? res.source ?? "") || "direct",
        rawData: { ...res, guest },
      };
    });
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> { return []; }
}
