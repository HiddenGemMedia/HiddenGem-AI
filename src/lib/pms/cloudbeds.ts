import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

/**
 * Cloudbeds API v1.2 adapter.
 *
 * Docs: https://developers.cloudbeds.com/reference  (endpoint
 * https://hotels.cloudbeds.com/api/v1.2/<method>).
 *
 * Auth: either a self-service API key sent as `x-api-key`, or an OAuth 2.0
 * access token sent as `Authorization: Bearer`. A property can generate a
 * self-service API key themselves (Cloudbeds > Apps & Integrations > API), which
 * is the simplest path; org-level OAuth tokens work too via `access_token`.
 *
 * All reads are GET, so no change to the read-only pmsFetch allowlist is needed.
 */

type CloudbedsCredentials = {
  api_key?: string; // self-service API key -> x-api-key
  access_token?: string; // OAuth 2.0 access token -> Bearer
};

const BASE_URL = "https://hotels.cloudbeds.com/api/v1.2";

// Cloudbeds reservation statuses -> our canonical set (lib/pms/statuses.ts).
const STATUS_MAP: Record<string, string> = {
  confirmed: "confirmed",
  checked_in: "checked_in",
  checked_out: "checked_out",
  canceled: "cancelled",
  cancelled: "cancelled",
  no_show: "cancelled",
  not_confirmed: "inquiry",
};

export class CloudbedsAdapter implements PMSAdapter {
  readonly provider = "cloudbeds" as const;

  constructor(private credentials: CloudbedsCredentials) {}

  private authHeaders(): Record<string, string> {
    if (this.credentials.access_token) {
      return { Authorization: `Bearer ${this.credentials.access_token}` };
    }
    return { "x-api-key": this.credentials.api_key ?? "" };
  }

  private async get<T>(method: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${BASE_URL}/${method}`);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await pmsFetch(url.toString(), {
      headers: { ...this.authHeaders(), Accept: "application/json" },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Cloudbeds API error ${res.status}: ${method} - ${text.slice(0, 200)}`);
    }
    const json = (await res.json()) as { success?: boolean; message?: string } & Record<string, unknown>;
    if (json && json.success === false) {
      throw new Error(`Cloudbeds ${method} failed: ${String(json.message ?? "unknown error").slice(0, 200)}`);
    }
    return json as T;
  }

  /** Page through a list method using pageNumber/pageSize (max 100). */
  private async getAll(method: string, params: Record<string, string> = {}): Promise<Record<string, unknown>[]> {
    const PAGE_SIZE = 100;
    let page = 1;
    const all: Record<string, unknown>[] = [];
    while (true) {
      const json = await this.get<{ data?: unknown[] }>(method, {
        ...params,
        pageNumber: String(page),
        pageSize: String(PAGE_SIZE),
      });
      const rows = Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
      all.push(...rows);
      if (rows.length < PAGE_SIZE) break;
      page++;
      await new Promise((r) => setTimeout(r, 200));
    }
    return all;
  }

  async testConnection() {
    try {
      await this.get("getHotels");
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Unknown" };
    }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const hotels = await this.getAll("getHotels");
    return Promise.all(
      hotels.map(async (h) => {
        const propertyID = String(h.propertyID ?? h.id ?? "");
        // getHotels returns id + name; enrich with address/currency from
        // getHotelDetails (typically 1 property per self-service key). Failure to
        // enrich is non-fatal - we still return the property with its name.
        let d: Record<string, unknown> = {};
        try {
          const det = await this.get<{ data?: Record<string, unknown> }>("getHotelDetails", { propertyID });
          d = (det.data ?? {}) as Record<string, unknown>;
        } catch {
          /* address enrichment optional */
        }
        return {
          externalId: propertyID,
          name: String(h.propertyName ?? d.propertyName ?? d.name ?? ""),
          address: {
            street: String(d.propertyAddress1 ?? d.propertyAddress ?? d.address ?? ""),
            city: String(d.propertyCity ?? d.city ?? ""),
            state: String(d.propertyState ?? d.state ?? ""),
            country: String(d.propertyCountry ?? d.country ?? ""),
            lat: Number(d.propertyLatitude ?? d.latitude ?? 0),
            lng: Number(d.propertyLongitude ?? d.longitude ?? 0),
          },
          bedrooms: 0,
          bathrooms: 0,
          amenities: [],
          basePrice: 0,
          currency: String(d.propertyCurrencyCode ?? d.currency ?? "USD"),
          rawData: { ...h, ...d },
        };
      })
    );
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    const query: Record<string, string> = {};
    if (params?.since) {
      // Delta sync: only reservations modified since the last run.
      query.modifiedFrom = String(params.since).slice(0, 10);
    } else {
      if (params?.from) query.checkInFrom = params.from;
      if (params?.to) query.checkInTo = params.to;
    }

    const rows = await this.getAll("getReservations", query);
    return rows.map((r) => {
      const rawStatus = String(r.status ?? "").toLowerCase();
      return {
        externalId: String(r.reservationID ?? r.reservationId ?? r.id ?? ""),
        propertyExternalId: String(r.propertyID ?? r.propertyId ?? ""),
        status: STATUS_MAP[rawStatus] ?? (rawStatus || "confirmed"),
        checkIn: String(r.startDate ?? r.checkIn ?? "").slice(0, 10),
        checkOut: String(r.endDate ?? r.checkOut ?? "").slice(0, 10),
        guests: Number(r.adults ?? 0) + Number(r.children ?? r.kids ?? 0),
        totalRevenue: Number(r.total ?? r.balance ?? r.grandTotal ?? 0),
        platform: String(r.sourceName ?? r.source ?? "direct"),
        rawData: r,
      };
    });
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> {
    return [];
  }
}
