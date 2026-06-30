import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

type HostfullyCredentials = { api_key: string; agency_uid: string };

const BASE_URL = "https://platform.hostfully.com/api/v3.3";

const STATUS_MAP: Record<string, string> = {
  NEW: "inquiry", NEW_INQUIRY: "inquiry", REQUEST_TO_BOOK: "inquiry",
  BOOKED: "confirmed", CHECKED_IN: "confirmed", CHECKED_OUT: "confirmed",
  CLOSED: "confirmed",
  CANCELLED: "cancelled", DECLINED: "cancelled", EXPIRED: "cancelled",
  BLOCKED: "blocked",
};

const REVENUE_STATUSES = new Set(["BOOKED", "CHECKED_IN", "CHECKED_OUT", "CLOSED"]);

export class HostfullyAdapter implements PMSAdapter {
  readonly provider = "hostfully" as const;
  constructor(private credentials: HostfullyCredentials) {}

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    url.searchParams.set("agencyUid", this.credentials.agency_uid);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    // Hostfully's gateway intermittently 502/504s under load - retry transient
    // 5xx (and network errors) with backoff instead of failing the whole sync.
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 2000 * attempt));
      let res: Response;
      try {
        res = await pmsFetch(url.toString(), {
          headers: { "X-HOSTFULLY-APIKEY": this.credentials.api_key, Accept: "application/json" },
        });
      } catch (err) {
        lastErr = new Error(`Hostfully network error: ${path} - ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (res.ok) return res.json();
      const text = await res.text().catch(() => "");
      lastErr = new Error(`Hostfully API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
      if (res.status < 500 && res.status !== 429) break; // 4xx (except 429) won't heal on retry
    }
    throw lastErr ?? new Error(`Hostfully API error: ${path}`);
  }

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    url.searchParams.set("agencyUid", this.credentials.agency_uid);
    const res = await pmsFetch(url.toString(), {
      method: "POST",
      headers: {
        "X-HOSTFULLY-APIKEY": this.credentials.api_key,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Hostfully API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
    }
    return res.json();
  }

  private async getAll<T>(path: string, listKey: string, params: Record<string, string> = {}): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | null = null;
    while (true) {
      const reqParams: Record<string, string> = { ...params, _limit: "100" };
      if (cursor) reqParams._cursor = cursor;
      const data = await this.get<Record<string, unknown>>(path, reqParams);
      const page = (data[listKey] ?? []) as T[];
      all.push(...page);
      cursor = (data._paging as Record<string, unknown>)?._nextCursor as string ?? null;
      if (!cursor || page.length === 0) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    return all;
  }

  private extractRevenue(obj: Record<string, unknown>): number {
    return (
      Number(obj.totalGuestPayment) ||
      Number(obj.totalPrice)        ||
      Number(obj.total)             ||
      Number(obj.totalAmount)       ||
      Number(obj.ownerPayment)      ||
      Number(obj.price)             ||
      Number(obj.amount)            ||
      0
    );
  }

  /**
   * POST /quotes calculates what a stay would cost given property + dates + guests.
   * This is the only Hostfully endpoint that reliably returns pricing data.
   * For historical bookings the rate may differ from what was actually charged if
   * pricing rules changed, but it's far better than $0.
   */
  private async calculateQuote(lead: Record<string, unknown>): Promise<number> {
    const propertyUid = String(lead.propertyUid ?? lead.propertyId ?? "");
    const checkIn  = String(lead.checkInLocalDateTime  ?? lead.checkInDate  ?? "").slice(0, 10);
    const checkOut = String(lead.checkOutLocalDateTime ?? lead.checkOutDate ?? "").slice(0, 10);
    const guests   = Math.max(1, Number(lead.numberOfGuests ?? lead.guestCount ?? 2));
    if (!propertyUid || !checkIn || !checkOut) return 0;
    try {
      const data = await this.post<Record<string, unknown>>("/quotes", {
        agencyUid: this.credentials.agency_uid,
        propertyUid,
        checkInDate:  checkIn,
        checkOutDate: checkOut,
        guests,
      });
      return this.extractRevenue(data) ||
        this.extractRevenue((data.quote   as Record<string, unknown>) ?? {}) ||
        this.extractRevenue((data.pricing as Record<string, unknown>) ?? {});
    } catch {
      return 0;
    }
  }

  async testConnection() {
    try { await this.get("/properties", { _limit: "1" }); return { ok: true }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : "Unknown" }; }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const results = await this.getAll<unknown>("/properties", "properties");
    return results.map((l: unknown) => {
      const p = l as Record<string, unknown>;
      const amenities = Array.isArray(p.amenities)
        ? p.amenities.map((a: unknown) =>
            typeof a === "string" ? a : String((a as Record<string, unknown>).amenityType ?? (a as Record<string, unknown>).name ?? a))
        : [];
      return {
        externalId: String(p.uid ?? p.id ?? ""),
        name: String(p.name ?? ""),
        address: {
          street: String(p.address ?? ""),
          city: String(p.city ?? ""),
          state: String(p.state ?? ""),
          country: String(p.country ?? ""),
        },
        bedrooms: Number(p.bedrooms ?? 0),
        bathrooms: Number(p.bathrooms ?? 0),
        amenities,
        basePrice: Number(p.baseGuestNbPricePerNight ?? p.basePrice ?? 0),
        currency: String(p.currencyCode ?? p.currency ?? "USD"),
        rawData: p,
      };
    });
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    const fromDate = params?.since
      ? params.since.split("T")[0]
      : new Date(Date.now() - 2 * 365 * 86400000).toISOString().split("T")[0];
    const toDate = new Date(Date.now() + 3 * 365 * 86400000).toISOString().split("T")[0];

    // Step 1: Fetch all leads - no pricing fields in list response
    const results = await this.getAll<unknown>("/leads", "leads", { fromDate, toDate });

    // Step 2: Try bulk quote/order list endpoints (fast, O(1) requests)
    const bulkEndpoints = [
      { path: "/priceQuotes", key: "priceQuotes" },
      { path: "/quotes",      key: "quotes"       },
      { path: "/orders",      key: "orders"       },
    ];
    const priceByLead = new Map<string, number>();

    for (const ep of bulkEndpoints) {
      try {
        const data = await this.getAll<unknown>(ep.path, ep.key, { fromDate, toDate });
        if (data.length > 0) {
          for (const q of data) {
            const quote = q as Record<string, unknown>;
            const leadUid = String(
              quote.leadUid ?? quote.lead_uid ?? quote.bookingUid ??
              quote.reservationUid ?? ""
            );
            if (!leadUid) continue;
            const amount = this.extractRevenue(quote);
            if (amount > (priceByLead.get(leadUid) ?? 0)) priceByLead.set(leadUid, amount);
          }
          if (priceByLead.size > 0) break;
        }
      } catch { /* try next */ }
    }

    // Step 3: Use POST /quotes for any revenue-eligible booking not covered by bulk pricing.
    // Runs even when some bulk data exists - bulk may not cover all statuses (e.g. CLOSED).
    // Batch at 5 concurrent to respect Hostfully rate limits.
    const needsQuote = results
      .map((r) => r as Record<string, unknown>)
      .filter((l) => {
        const uid = String(l.uid ?? l.id ?? "");
        return REVENUE_STATUSES.has(String(l.status ?? "")) && !priceByLead.has(uid);
      });

    if (needsQuote.length > 0) {
      const CONCURRENCY = 5;
      for (let i = 0; i < needsQuote.length; i += CONCURRENCY) {
        const batch = needsQuote.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (lead) => {
            const uid = String(lead.uid ?? lead.id ?? "");
            if (!uid) return;
            const amount = await this.calculateQuote(lead);
            if (amount > 0) priceByLead.set(uid, amount);
          })
        );
        if (i + CONCURRENCY < needsQuote.length) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    }

    return results.map((r: unknown) => {
      const lead = r as Record<string, unknown>;
      const uid = String(lead.uid ?? lead.id ?? "");
      const status = STATUS_MAP[String(lead.status ?? "")] ?? String(lead.status ?? "").toLowerCase();
      const channelRaw = lead.source ?? lead.bookingSource;
      const platform = channelRaw == null ? "direct"
        : typeof channelRaw === "object"
          ? String((channelRaw as Record<string, unknown>).name ?? "direct")
          : String(channelRaw || "direct");
      const checkIn  = String(lead.checkInLocalDateTime  ?? lead.checkInDate  ?? "").slice(0, 10);
      const checkOut = String(lead.checkOutLocalDateTime ?? lead.checkOutDate ?? "").slice(0, 10);

      const totalRevenue = priceByLead.get(uid) || this.extractRevenue(lead);

      return {
        externalId: uid,
        propertyExternalId: String(lead.propertyUid ?? lead.propertyId ?? ""),
        status,
        checkIn,
        checkOut,
        guests: Number(lead.numberOfGuests ?? lead.guestCount ?? 0),
        totalRevenue,
        platform,
        rawData: lead,
      };
    });
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> { return []; }
}
