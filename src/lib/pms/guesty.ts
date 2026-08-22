import { pmsFetch } from "./safe-fetch";
import type {
  PMSAdapter,
  PMSProperty,
  PMSBooking,
  PMSReview,
  BookingQueryParams,
} from "./adapter";
import { tokenCacheKey, getCachedToken, setCachedToken, clearCachedToken } from "./token-cache";

type GuestyCredentials = {
  clientId?: string;
  clientSecret?: string;
  client_id?: string;
  client_secret?: string;
};

const HOSTS = [
  { auth: "https://open-api.guesty.com/oauth2/token", base: "https://open-api.guesty.com/v1", scope: "open-api" },
  { auth: "https://open-api.guesty.com/oauth2/token", base: "https://open-api.guesty.com/v1", scope: null },
  { auth: "https://booking.guesty.com/oauth2/token",  base: "https://booking.guesty.com/v1",  scope: null },
];

const STATUS_MAP: Record<string, string> = {
  inquiry:     "inquiry",
  pending:     "inquiry",
  reserved:    "confirmed",
  confirmed:   "confirmed",
  checked_in:  "confirmed",
  checked_out: "confirmed",
  closed:      "confirmed",
  canceled:    "cancelled",
  cancelled:   "cancelled",
  declined:    "cancelled",
  expired:     "cancelled",
  blocked:     "blocked",
};

// Fields we request from /listings - Guesty omits most without explicit fields param
const LISTING_FIELDS = [
  "_id title nickname accommodates bedrooms bathrooms",
  "address prices amenities pictures",
  "publicDescription tags active isListed",
  "type cleaningFee defaultCheckInTime defaultCheckOutTime",
].join(" ");

// Heavy reservation sub-objects dropped from the stored payload after revenue/
// platform extraction. Audited as unread by every consumer; ~93% of the bytes.
export const GUESTY_RAWDATA_DROP_KEYS = ["money", "integration", "listing"] as const;

export type GuestyDiscount = { title: string; type: string; amount: number };

/**
 * Coupons and promotions, distilled from a reservation's money object before
 * GUESTY_RAWDATA_DROP_KEYS drops it. Guesty puts them in money.invoiceItems as
 * typed line items - measured on live accounts: a coupon CODE arrives as type
 * "DISCOUNT" with the code as its title ("VIP100", -100), automatic promotions
 * as type "PROMOTION" ("Last minute", "Early bird", "Member Price"), and
 * length-of-stay discounts as type "AFWD". Keeping title/type/amount is what
 * lets getCouponReport grow a guesty arm exactly like the hospitable one, at no
 * extra API call: money already rides every sync.
 *
 * Named and exported rather than left inline so the rule has ONE home. The
 * historical backfill (scripts/guesty-coupon-backfill.ts) reaches it through
 * fetchBookings rather than re-deriving discounts from its own copy: two copies
 * would let backfilled months disagree with live-synced ones about what counts
 * as a coupon, and that disagreement would only ever surface as a quiet gap in
 * a client's report.
 */
export function guestyDiscountsFromMoney(money: Record<string, unknown>): GuestyDiscount[] {
  const invoiceItems = Array.isArray(money?.invoiceItems)
    ? (money.invoiceItems as Array<Record<string, unknown>>)
    : [];
  return invoiceItems
    .filter((it) => {
      const type = String(it.type ?? it.normalType ?? "").toUpperCase();
      return type === "DISCOUNT" || type === "PROMOTION" || type === "COUPON" || type === "AFWD";
    })
    .map((it) => ({
      title: String(it.title ?? "").slice(0, 120),
      type: String(it.type ?? it.normalType ?? "").toUpperCase(),
      amount: Number(it.amount ?? 0),
    }))
    .filter((it) => it.title !== "");
}

// Fields we request from /reservations - without this Guesty returns only minimal data
const RESERVATION_FIELDS = [
  "_id status checkInDateLocalized checkOutDateLocalized checkIn checkOut",
  "guestsCount numberOfGuests nightsCount confirmationCode",
  "guest listing listingId money source channel integration",
  "lastUpdatedAt createdAt plannedArrival plannedDeparture notes",
].join(" ");

export class GuestyAdapter implements PMSAdapter {
  readonly provider = "guesty" as const;
  private accessToken: string | null = null;
  private tokenExpiry = 0;
  private hostIdx = 0; // resolved during first successful auth
  private cacheKey: string;

  constructor(private credentials: GuestyCredentials) {
    // All tenants sharing these credentials share one cached token (Guesty
    // allows only 5 token requests per DAY; tokens are valid 24h).
    this.cacheKey = tokenCacheKey(
      "guesty",
      credentials.clientId ?? credentials.client_id,
      credentials.clientSecret ?? credentials.client_secret
    );
  }

  /** Forget the current token everywhere (memory + shared DB cache). */
  private async invalidateToken(): Promise<void> {
    this.accessToken = null;
    this.tokenExpiry = 0;
    await clearCachedToken(this.cacheKey);
  }

  private async getToken(signal?: AbortSignal): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiry) return this.accessToken;

    // Shared cross-process cache - serves every tenant/run on one daily auth
    const cached = await getCachedToken(this.cacheKey);
    if (cached) {
      this.accessToken = cached.accessToken;
      this.tokenExpiry = cached.expiresAt;
      this.hostIdx = cached.hostIdx;
      return this.accessToken;
    }

    // Try each host in order; on a 4xx auth failure, move on to the next
    for (let h = 0; h < HOSTS.length; h++) {
      const host = HOSTS[h];
      const bodyParams: Record<string, string> = {
        grant_type: "client_credentials",
        client_id: this.credentials.clientId ?? this.credentials.client_id ?? "",
        client_secret: this.credentials.clientSecret ?? this.credentials.client_secret ?? "",
      };
      if (host.scope) bodyParams.scope = host.scope;
      const body = new URLSearchParams(bodyParams);
      let delay = 3000;
      for (let attempt = 0; attempt <= 5; attempt++) {
        // 10-second per-request timeout so a hanging host doesn't stall the entire sync
        const reqAbort = new AbortController();
        const reqTimer = setTimeout(() => reqAbort.abort(), 10_000);
        const combined = signal
          ? (() => {
              signal.addEventListener("abort", () => reqAbort.abort(), { once: true });
              return reqAbort.signal;
            })()
          : reqAbort.signal;
        let res: Response;
        try {
          res = await pmsFetch(host.auth, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body,
            signal: combined,
          });
        } catch (err) {
          clearTimeout(reqTimer);
          if (reqAbort.signal.aborted && !(signal?.aborted)) {
            // Per-request timeout - try next host rather than giving up entirely
            if (h < HOSTS.length - 1) break;
            throw new Error(`Guesty auth timed out on all endpoints - Guesty may be unreachable`);
          }
          const cause = err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : "";
          throw new Error(`Guesty auth network error${cause}`);
        } finally {
          clearTimeout(reqTimer);
        }
        if (res.status === 429) {
          // Guesty auth is rate-limited to 5 requests/day per client - fail immediately,
          // never retry, to avoid burning the remaining daily quota on doomed attempts.
          const retryAfter = res.headers.get("Retry-After");
          const waitHours = retryAfter ? Math.ceil(Number(retryAfter) / 3600) : "unknown";
          throw new Error(`Guesty auth rate limited (5/day quota exceeded). Retry after ~${waitHours}h or generate new API credentials in Guesty.`);
        }
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          // On any 4xx (wrong host or invalid scope), try the next host
          if (res.status < 500 && h < HOSTS.length - 1) break;
          throw new Error(`Guesty auth failed (${res.status}): ${text.slice(0, 200)}`);
        }
        const data = await res.json();
        this.hostIdx = h;
        this.accessToken = data.access_token;
        this.tokenExpiry = Date.now() + (data.expires_in - 60) * 1000;
        // Persist for other tenants/runs sharing these credentials (expire 5
        // minutes early so nobody uses a token at the edge of its life)
        await setCachedToken(this.cacheKey, "guesty", this.accessToken!, h, Date.now() + (data.expires_in - 300) * 1000);
        return this.accessToken!;
      }
    }
    throw new Error("Guesty auth failed: credentials rejected on all endpoints");
  }

  private get baseUrl() { return HOSTS[this.hostIdx].base; }

  // Single-shot auth + fetch used only for testConnection - no retries, respects AbortSignal
  private async getWithSignal<T>(path: string, params: Record<string, string>, signal: AbortSignal): Promise<T> {
    // A connection test must not burn the 5/day auth quota when a valid shared
    // token already exists for these credentials.
    const cached = await getCachedToken(this.cacheKey);
    if (cached) {
      const url = new URL(`${HOSTS[cached.hostIdx]?.base ?? HOSTS[0].base}${path}`);
      Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
      const res = await pmsFetch(url.toString(), {
        headers: { Authorization: `Bearer ${cached.accessToken}` },
        signal,
      });
      if (res.ok) {
        this.hostIdx = cached.hostIdx;
        this.accessToken = cached.accessToken;
        this.tokenExpiry = cached.expiresAt;
        return res.json();
      }
      if (res.status === 401 || res.status === 403) {
        await this.invalidateToken(); // stale/revoked - fall through to fresh auth
      } else {
        const text = await res.text().catch(() => "");
        throw new Error(`Guesty API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
      }
    }

    // Try each host with a single auth attempt (no retry loops)
    // Track the open-api error separately - it's the most actionable one to show the user
    let openApiErr = "";
    let lastErr = "Unknown";
    for (let h = 0; h < HOSTS.length; h++) {
      const host = HOSTS[h];
      const bodyParams: Record<string, string> = {
        grant_type: "client_credentials",
        client_id: this.credentials.clientId ?? this.credentials.client_id ?? "",
        client_secret: this.credentials.clientSecret ?? this.credentials.client_secret ?? "",
      };
      if (host.scope) bodyParams.scope = host.scope;

      let authRes: Response;
      try {
        authRes = await pmsFetch(host.auth, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(bodyParams),
          signal,
        });
      } catch (err) {
        throw err; // network error or abort - stop immediately
      }

      if (!authRes.ok) {
        const text = await authRes.text().catch(() => "");
        lastErr = `Guesty auth failed (${authRes.status}): ${text.slice(0, 200)}`;
        // 429 means credentials are recognised but rate-limited - stop trying other hosts
        if (authRes.status === 429) {
          throw new Error("Guesty rate limit hit - please wait a minute and try again.");
        }
        // If booking.guesty.com says "use open-api instead", surface the
        // open-api error. Guard on the CURRENT host being the booking host:
        // the open-api host's own rejection also mentions "open-api.guesty.com"
        // ("this client does not have access to https://open-api.guesty.com,
        // please use https://booking.guesty.com instead"), and matching that
        // here used to abort the loop before booking.guesty.com was ever
        // tried - wrongly rejecting valid Booking Engine API credentials.
        if (!host.auth.includes("open-api") && text.includes("open-api.guesty.com") && openApiErr) {
          throw new Error(`Invalid Guesty Open API credentials. Please use the Client ID and Client Secret from Guesty → Settings → Integrations → API. (${openApiErr})`);
        }
        if (host.auth.includes("open-api") && !openApiErr) openApiErr = lastErr;
        if (authRes.status < 500 && h < HOSTS.length - 1) continue; // try next host
        throw new Error(lastErr);
      }

      const { access_token, expires_in } = await authRes.json();
      const url = new URL(`${host.base}${path}`);
      Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

      const apiRes = await pmsFetch(url.toString(), {
        headers: { Authorization: `Bearer ${access_token}` },
        signal,
      });

      if (!apiRes.ok) {
        const text = await apiRes.text().catch(() => "");
        throw new Error(`Guesty API error ${apiRes.status}: ${path} - ${text.slice(0, 200)}`);
      }

      // Cache the resolved token and host for subsequent calls - in memory
      // and in the shared DB cache so sync runs don't have to re-auth.
      const lifeSec = Number(expires_in) > 0 ? Number(expires_in) : 3600;
      this.hostIdx = h;
      this.accessToken = access_token;
      this.tokenExpiry = Date.now() + (lifeSec - 60) * 1000;
      await setCachedToken(this.cacheKey, "guesty", access_token, h, Date.now() + (lifeSec - 300) * 1000);

      return apiRes.json();
    }
    throw new Error(lastErr);
  }

  private async get<T>(path: string, params?: Record<string, string>): Promise<T> {
    let token = await this.getToken();
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

    let delay = 2000;
    let reauthed = false;
    for (let attempt = 0; attempt <= 5; attempt++) {
      const reqAbort = new AbortController();
      const reqTimer = setTimeout(() => reqAbort.abort(), 30_000);
      let res: Response;
      try {
        res = await pmsFetch(url.toString(), {
          headers: { Authorization: `Bearer ${token}` },
          signal: reqAbort.signal,
        });
      } catch (err) {
        clearTimeout(reqTimer);
        if (reqAbort.signal.aborted) throw new Error(`Guesty API timed out: ${path}`);
        throw err;
      } finally {
        clearTimeout(reqTimer);
      }
      if (res.status === 429) {
        if (attempt === 5) throw new Error(`Guesty API rate limited: ${path}`);
        const retryAfter = Number(res.headers.get("Retry-After") ?? 0) * 1000;
        await new Promise((r) => setTimeout(r, retryAfter || delay));
        delay *= 2;
        continue;
      }
      // A cached token can have been revoked (e.g. credentials regenerated in
      // Guesty) - drop it everywhere and re-auth once instead of failing.
      if (res.status === 401 && !reauthed) {
        reauthed = true;
        await this.invalidateToken();
        token = await this.getToken();
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Guesty API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
      }
      return res.json();
    }
    throw new Error(`Guesty API error: ${path}`);
  }

  private async getAll<T>(path: string, params: Record<string, string> = {}): Promise<T[]> {
    const PAGE = 100;
    // First page - also tells us the total count
    const first = await this.get<{ results: T[]; count: number }>(path, {
      ...params, limit: String(PAGE), skip: "0",
    });
    const total = first.count ?? 0;
    const all: T[] = [...(first.results ?? [])];
    if (all.length >= total || all.length < PAGE) return all;

    // Fetch remaining pages in parallel (Guesty allows ~100 req/min, we stay well under)
    const pages = Math.ceil((total - PAGE) / PAGE);
    const rest = await Promise.all(
      Array.from({ length: pages }, (_, i) =>
        this.get<{ results: T[] }>(path, {
          ...params, limit: String(PAGE), skip: String((i + 1) * PAGE),
        }).then((d) => d.results ?? [])
      )
    );
    return all.concat(...rest);
  }

  async testConnection() {
    // Use a 8-second hard timeout so the serverless function never hangs
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 8000);
    try {
      await this.getWithSignal("/listings", { limit: "1", skip: "0" }, abort.signal);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown";
      if (abort.signal.aborted) {
        return { ok: false, error: "Connection timed out - Guesty did not respond within 8 seconds. Check your credentials and try again." };
      }
      const hint = msg.includes("404")
        ? `${msg} - Make sure you're using Open API credentials (Settings → Integrations → API in Guesty), not Booking Engine credentials.`
        : msg;
      return { ok: false, error: hint };
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const results = await this.getAll<unknown>("/listings", { fields: LISTING_FIELDS });
    return results.map((l: unknown) => {
      const listing = l as Record<string, unknown>;
      const address = (listing.address ?? {}) as Record<string, unknown>;
      const prices = (listing.prices ?? listing.pricing ?? {}) as Record<string, unknown>;
      return {
        externalId: String(listing._id ?? ""),
        name: String(listing.nickname ?? listing.title ?? listing.name ?? ""),
        address: {
          street: String(address.street ?? address.full ?? ""),
          city: String(address.city ?? ""),
          state: String(address.state ?? ""),
          country: String(address.country ?? ""),
        },
        bedrooms: Number(listing.bedrooms ?? listing.bedroomsCount ?? 0),
        bathrooms: Number(listing.bathrooms ?? listing.bathroomsCount ?? 0),
        amenities: Array.isArray(listing.amenities) ? listing.amenities.map(String) : [],
        basePrice: Number(prices.basePrice ?? prices.base ?? 0),
        currency: String(prices.currency ?? "USD"),
        isActive: listing.active !== false && listing.isListed !== false,
        rawData: listing,
      };
    });
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    let results: unknown[];

    if (params?.since) {
      // Delta sync - only reservations updated since last sync
      results = await this.getAll<unknown>("/reservations", {
        fields: RESERVATION_FIELDS,
        "filters[0][field]": "lastUpdatedAt",
        "filters[0][operator]": "$gte",
        "filters[0][value]": params.since,
      });
    } else {
      // Full sync. One filtered query over a multi-month window on a large
      // account exceeds Guesty's response time (and our per-request timeout),
      // so slice the window into calendar months and fetch sequentially -
      // pages within each slice still load in parallel via getAll.
      const from = params?.from ?? new Date(Date.now() - 90 * 86400000).toISOString().split("T")[0];
      const to   = params?.to   ?? new Date(Date.now() + 90 * 86400000).toISOString().split("T")[0];
      const iso = (d: Date) => d.toISOString().split("T")[0];
      const end = new Date(`${to}T00:00:00Z`);
      let sliceStart = new Date(`${from}T00:00:00Z`);
      results = [];
      while (sliceStart <= end) {
        const nextMonth = new Date(Date.UTC(sliceStart.getUTCFullYear(), sliceStart.getUTCMonth() + 1, 1));
        // HALF-OPEN slices: [sliceStart, sliceEndExclusive). This was "$lte
        // <last day of month>", and checkIn is a TIMESTAMP while the filter value
        // is a bare date, which Guesty resolves to 00:00:00Z. So a reservation
        // checking in at 2026-03-31T20:00Z was greater than the "$lte 2026-03-31"
        // bound, and the next slice began "$gte 2026-04-01" - it fell through
        // BOTH slices and was never fetched. Measured on live data 19 Aug 2026:
        // of 247 Mar-Jun reservations checking in on a month's last day, 0 had
        // been seen by this path, against a 15.1% coupon rate on every other day.
        // Silent, recurring, and it hit every tenant. An exclusive upper bound at
        // the next slice's start covers the whole final day with no overlap.
        const sliceEndExclusive = nextMonth <= end ? nextMonth : new Date(end.getTime() + 86400000);
        results.push(...await this.getAll<unknown>("/reservations", {
          fields: RESERVATION_FIELDS,
          "filters[0][field]": "checkIn",
          "filters[0][operator]": "$gte",
          "filters[0][value]": iso(sliceStart),
          "filters[1][field]": "checkIn",
          "filters[1][operator]": "$lt",
          "filters[1][value]": iso(sliceEndExclusive),
        }));
        sliceStart = nextMonth;
      }
    }
    return results.map((r: unknown) => {
      const res = r as Record<string, unknown>;
      const money = (res.money ?? {}) as Record<string, unknown>;
      const listing = (res.listing ?? {}) as Record<string, unknown>;
      const guest = (res.guest ?? {}) as Record<string, unknown>;
      const guestsField = (res.guests ?? {}) as Record<string, unknown>;

      const propertyExternalId = String(
        res.listingId ?? listing._id ?? listing.id ?? ""
      );

      // Revenue: prefer host payout, fall back through other money fields
      const totalRevenue = Number(
        money.hostPayout ?? money.ownerRevenue ?? money.totalPaid ?? money.netIncome ??
        money.fareAccommodation ?? money.totalRevenue ?? 0
      );

      const guestCount = Number(
        res.guestsCount ?? res.numberOfGuests ?? res.guestCount ??
        guestsField.count ?? guestsField.total ??
        ((guestsField.adults !== undefined)
          ? Number(guestsField.adults ?? 0) + Number(guestsField.children ?? 0)
          : undefined) ?? 0
      );

      const checkIn = String(
        res.checkInDateLocalized ?? res.checkIn ?? res.checkInDate ?? ""
      ).slice(0, 10);
      const checkOut = String(
        res.checkOutDateLocalized ?? res.checkOut ?? res.checkOutDate ?? ""
      ).slice(0, 10);

      // Platform/channel: Guesty returns channel as an object { _id, name }
      const channelRaw = res.source ?? res.channel ?? res.integration;
      const platform = channelRaw == null
        ? "direct"
        : typeof channelRaw === "object"
          ? String((channelRaw as Record<string, unknown>).name ?? (channelRaw as Record<string, unknown>)._id ?? "direct")
          : String(channelRaw || "direct");

      const rawStatus = String(res.status ?? res.reservationStatus ?? "").toLowerCase();
      const status = STATUS_MAP[rawStatus] ?? rawStatus;

      // Merge guest name into rawData for AI context
      const guestName = [guest.firstName, guest.lastName].filter(Boolean).join(" ") || undefined;
      const enrichedRawData: Record<string, unknown> = { ...res };
      if (guestName) enrichedRawData._guestName = guestName;
      if (res.confirmationCode) enrichedRawData._confirmationCode = res.confirmationCode;
      if (res.nightsCount) enrichedRawData._nights = res.nightsCount;
      // COUPONS AND PROMOTIONS, extracted before money is dropped (18 Aug 2026).
      const discountItems = guestyDiscountsFromMoney(money);
      if (discountItems.length > 0) enrichedRawData._discounts = discountItems;

      // Trim the three heavy, unread sub-objects (~93% of a Guesty booking's
      // stored payload). money/integration/listing are consumed ONLY here at
      // sync time - totalRevenue, platform and propertyExternalId above are
      // already extracted into dedicated columns; no OTHER read path touches
      // these keys (audited; _discounts above is the one distilled slice that
      // survives). guest contact + timestamps are preserved untouched.
      // Keep in sync with migration 00058's jsonb strip.
      for (const k of GUESTY_RAWDATA_DROP_KEYS) delete enrichedRawData[k];

      return {
        externalId: String(res._id ?? res.id ?? ""),
        propertyExternalId,
        status,
        checkIn,
        checkOut,
        guests: guestCount,
        totalRevenue,
        platform,
        rawData: enrichedRawData,
      };
    });
  }

  async fetchReviews(propertyId: string): Promise<PMSReview[]> {
    const data = await this.get<{ results: unknown[] }>("/reviews", {
      listingId: propertyId,
    });
    return (data.results ?? []).map((r: unknown) => {
      const review = r as Record<string, unknown>;
      return {
        externalId: String(review._id ?? ""),
        propertyExternalId: propertyId,
        rating: Number(review.rating ?? 0),
        reviewerName: String(review.reviewerName ?? ""),
        reviewText: String(review.publicReview ?? ""),
        responseText: String(review.response ?? ""),
        reviewDate: String(review.createdAt ?? ""),
        rawData: review,
      };
    });
  }
}
