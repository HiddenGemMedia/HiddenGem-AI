import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

/**
 * Newbook (Storable Newbook) REST API v2 adapter.
 *
 * Docs: https://developers.newbook.cloud/rest/v2/  (access must be provisioned
 * by Newbook Support - see the Newbook KB "How do I get access to the REST API").
 *
 * Shape of the API (all faithfully modelled here from the v2 OpenAPI spec):
 *  - Every request is a POST of `application/json` to
 *    `https://api.newbook.cloud/rest/v2/<action>` (staging host is
 *    apistaging.newbook.cloud).
 *  - Auth is HTTP Basic (a username + password issued by Newbook) AND every body
 *    must carry `region` + `apiKey` identifying the Newbook Region and Instance.
 *  - `*_list` actions are offset-paginated: request `dataOffset`/`dataLimit`
 *    (max 1000), the response returns `dataCount` (rows returned) and `dataTotal`
 *    (rows available). Envelope is `{ success, data: [...], dataCount, dataTotal }`.
 *
 * Because these reads are POSTs, the read-only pmsFetch guard allowlists exactly
 * these `*_list`/`*_get` action paths (see lib/pms/safe-fetch.ts) - write actions
 * on the same host stay blocked.
 */

// Which Newbook object we treat as a sellable "property".
//  - "category" (default): a Newbook Category is an accommodation type, which is
//    how most vacation-rental instances model each cabin/home; bookings link via
//    `categoryId`.
//  - "site": an individual physical unit. Flip this to "site" (the adapter then
//    lists sites_list and maps `siteId`) only if a client models each home as one
//    Site under a shared Category. One-line change, confirmed on the live instance.
const PROPERTY_LEVEL: "category" | "site" = "category";

type NewbookCredentials = {
  region: string;
  api_key: string;
  username: string;
  password: string;
};

const LIVE_BASE = "https://api.newbook.cloud/rest/v2";

// Newbook booking statuses -> our canonical set (see lib/pms/statuses.ts).
const STATUS_MAP: Record<string, string> = {
  Arrived: "checked_in",
  Departed: "checked_out",
  Confirmed: "confirmed",
  Unconfirmed: "confirmed", // real held booking (Newbook confirms on payment)
  Cancelled: "cancelled",
  "No-Show": "cancelled",
  "Owner Occupied": "blocked",
  Quote: "inquiry",
  Waitlist: "inquiry",
  "No Guest Data (Incomplete)": "inquiry",
};

// Newbook datetimes are "YYYY-MM-DD HH:MM:SS" -> keep the date part only.
function toDate(v: unknown): string {
  const s = String(v ?? "");
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
}

// Our ISO/date string -> Newbook "YYYY-MM-DD HH:MM:SS".
function toNewbookTs(v: string, endOfDay = false): string {
  const d = new Date(v);
  if (!isNaN(d.getTime()) && /T|:/.test(v)) return d.toISOString().slice(0, 19).replace("T", " ");
  const day = String(v).slice(0, 10);
  return `${day} ${endOfDay ? "23:59:59" : "00:00:00"}`;
}

function isoDaysFromNow(days: number): string {
  return new Date(Date.now() + days * 86400000).toISOString().split("T")[0];
}

export class NewbookAdapter implements PMSAdapter {
  readonly provider = "newbook" as const;

  constructor(private credentials: NewbookCredentials) {}

  private authHeader(): string {
    // btoa is available in the Node/edge runtimes this app targets; credentials
    // are ASCII. Matches the Basic-auth style used by generic-rest.ts.
    return "Basic " + btoa(`${this.credentials.username}:${this.credentials.password}`);
  }

  private async post<T>(action: string, body: Record<string, unknown>): Promise<T> {
    const res = await pmsFetch(`${LIVE_BASE}/${action}`, {
      method: "POST",
      headers: {
        Authorization: this.authHeader(),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        region: this.credentials.region,
        apiKey: this.credentials.api_key,
        ...body,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Newbook API error ${res.status}: ${action} - ${text.slice(0, 200)}`);
    }
    const json = (await res.json()) as { success?: boolean; message?: string } & Record<string, unknown>;
    if (json && json.success === false) {
      throw new Error(`Newbook ${action} failed: ${String(json.message ?? "unknown error").slice(0, 200)}`);
    }
    return json as T;
  }

  /** Page through any `*_list` action using dataOffset/dataLimit/dataTotal. */
  private async postAll(action: string, params: Record<string, unknown>): Promise<Record<string, unknown>[]> {
    const LIMIT = 1000;
    let offset = 0;
    const all: Record<string, unknown>[] = [];
    while (true) {
      const json = await this.post<{ data?: unknown[]; dataCount?: number; dataTotal?: number }>(action, {
        ...params,
        dataOffset: offset,
        dataLimit: LIMIT,
      });
      const rows = Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : [];
      all.push(...rows);
      const total = Number(json.dataTotal ?? all.length);
      if (rows.length === 0 || all.length >= total || rows.length < LIMIT) break;
      offset += LIMIT;
      await new Promise((r) => setTimeout(r, 200));
    }
    return all;
  }

  async testConnection() {
    try {
      // Validates Basic auth + region + apiKey with a single lightweight read.
      await this.post("categories_list", { dataLimit: 1 });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Unknown" };
    }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const action = PROPERTY_LEVEL === "site" ? "sites_list" : "categories_list";
    const rows = await this.postAll(action, { active: true });
    return rows.map((p) => ({
      externalId: String(p.id ?? ""),
      name: String(p.name ?? p.categoryName ?? p.siteName ?? ""),
      address: {
        street: String(p.address ?? p.street ?? ""),
        city: String(p.city ?? ""),
        state: String(p.stateName ?? p.state ?? ""),
        country: String(p.countryName ?? p.country ?? ""),
      },
      bedrooms: Number(p.bedrooms ?? 0),
      bathrooms: Number(p.bathrooms ?? 0),
      amenities: [],
      basePrice: Number(p.defaultTariff ?? p.tariff ?? 0),
      currency: String(p.currencyCode ?? "USD"),
      isActive: p.active !== false,
      rawData: p,
    }));
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    // listType "all" is the only mode where filterBy applies. Delta syncs filter
    // on modification time; full syncs filter on the stay dates.
    const filterBy = params?.since ? "modified_when" : "staying_dates";
    const periodFrom = toNewbookTs(params?.since ?? params?.from ?? isoDaysFromNow(-490));
    const periodTo = params?.since
      ? toNewbookTs(isoDaysFromNow(2), true) // modifications only ever land <= now
      : toNewbookTs(params?.to ?? isoDaysFromNow(490), true);

    const rows = await this.postAll("bookings_list", {
      listType: "all",
      filterBy,
      periodFrom,
      periodTo,
      // contactDetails carry the guest email/phone used for Meta CAPI matching.
      guestDataInclude: ["contactDetails"],
      sort: "id",
      sortOrder: "asc",
    });

    return rows.map((b) => {
      const rawStatus = String(b.status ?? "");
      const propertyExternalId =
        PROPERTY_LEVEL === "site" ? String(b.siteId ?? "") : String(b.categoryId ?? "");
      return {
        externalId: String(b.id ?? ""),
        propertyExternalId,
        status: STATUS_MAP[rawStatus] ?? rawStatus.toLowerCase(),
        checkIn: toDate(b.arrival),
        checkOut: toDate(b.departure),
        guests: Number(b.adults ?? 0) + Number(b.children ?? 0),
        totalRevenue: Number(b.total ?? b.tariffTotal ?? 0),
        platform: String(b.sourceName ?? b.parentSourceName ?? "direct"),
        rawData: b, // includes guests[].contactDetails, `placed`, `modified`
      };
    });
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> {
    return [];
  }
}
