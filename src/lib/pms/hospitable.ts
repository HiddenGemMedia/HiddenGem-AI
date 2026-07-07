import { pmsFetch } from "./safe-fetch";
import type {
  PMSAdapter,
  PMSProperty,
  PMSBooking,
  PMSReview,
  BookingQueryParams,
} from "./adapter";

// Hospitable (formerly Smartbnb) Public API v2.
// Auth is a Bearer token - either a Personal Access Token (single account) or
// an OAuth access token (multi-account, added later). Both stored under
// credentials and read the same way here, so the OAuth layer is purely additive.
type HospitableCredentials = {
  token?: string;         // Personal Access Token (PAT)
  access_token?: string;  // OAuth access token (future)
};

const BASE_URL = "https://public.api.hospitable.com/v2";

// Hospitable reservation status -> our normalized set (see src/lib/pms/statuses.ts).
// Hospitable exposes status as reservation_status.current.category and/or a
// top-level status; we map both spellings defensively.
const STATUS_MAP: Record<string, string> = {
  accepted:        "confirmed",
  confirmed:       "confirmed",
  booked:          "confirmed",
  new:             "confirmed",
  checkin:         "checked_in",
  checked_in:      "checked_in",
  "checked-in":    "checked_in",
  checkout:        "checked_out",
  checked_out:     "checked_out",
  "checked-out":   "checked_out",
  past:            "checked_out",
  cancelled:       "cancelled",
  canceled:        "cancelled",
  declined:        "cancelled",
  not_accepted:    "cancelled",
  blocked:         "blocked",
  unavailable:     "blocked",
  owner:           "blocked",
  inquiry:         "inquiry",
  request:         "inquiry",
  not_possible:    "inquiry",
};

function isoDate(v: unknown): string {
  if (!v) return "";
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = new Date(s).getTime();
  return isNaN(t) ? "" : new Date(t).toISOString().slice(0, 10);
}

function str(v: unknown): string {
  return v == null ? "" : String(v).trim();
}

export class HospitableAdapter implements PMSAdapter {
  readonly provider = "hospitable" as const;
  private propertyIds: string[] | null = null;

  constructor(private credentials: HospitableCredentials) {}

  private token(): string {
    return this.credentials.access_token || this.credentials.token || "";
  }

  // GET helper. `arrayParams` are appended as repeated keys (properties[]=a&properties[]=b),
  // which is how Hospitable v2 expects multi-value filters.
  private async get<T = Record<string, unknown>>(
    path: string,
    params: Record<string, string> = {},
    arrayParams: Record<string, string[]> = {}
  ): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    Object.entries(arrayParams).forEach(([k, vals]) => vals.forEach((v) => url.searchParams.append(k, v)));

    const res = await pmsFetch(url.toString(), {
      headers: { Authorization: `Bearer ${this.token()}`, Accept: "application/json" },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Hospitable API error ${res.status}: ${path} - ${text.slice(0, 200)}`);
    }
    return res.json();
  }

  // Paginate a v2 list endpoint ({ data: [...], meta: { current_page, last_page } }).
  private async getAll(
    path: string,
    params: Record<string, string> = {},
    arrayParams: Record<string, string[]> = {}
  ): Promise<Record<string, unknown>[]> {
    const all: Record<string, unknown>[] = [];
    let page = 1;
    const PER = 100;
    while (page <= 200) { // hard cap as a runaway guard
      const body = await this.get<Record<string, unknown>>(path, { ...params, page: String(page), per_page: String(PER) }, arrayParams);
      const data = (Array.isArray(body.data) ? body.data : []) as Record<string, unknown>[];
      all.push(...data);
      const meta = (body.meta ?? {}) as Record<string, unknown>;
      const last = Number(meta.last_page ?? 0);
      if (data.length < PER || (last && page >= last)) break;
      page++;
      await new Promise((r) => setTimeout(r, 150));
    }
    return all;
  }

  async testConnection() {
    try {
      await this.get("/properties", { per_page: "1" });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Unknown" };
    }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const props = await this.getAll("/properties");
    this.propertyIds = props.map((p) => str(p.id)).filter(Boolean);

    return props.map((p) => {
      const address = (p.address ?? {}) as Record<string, unknown>;
      const capacity = (p.capacity ?? {}) as Record<string, unknown>;
      const rawAmenities = (p.amenities ?? []) as unknown[];
      const amenities = Array.isArray(rawAmenities)
        ? rawAmenities.map((a) => (typeof a === "string" ? a : str((a as Record<string, unknown>)?.name))).filter(Boolean)
        : [];
      return {
        externalId: str(p.id),
        name: str(p.private_name) || str(p.public_name) || str(p.name) || str(p.nickname),
        address: {
          street: str(address.street ?? address.line1 ?? p.street),
          city: str(address.city),
          state: str(address.state),
          country: str(address.country_code ?? address.country),
          lat: Number(address.latitude ?? address.lat ?? 0),
          lng: Number(address.longitude ?? address.lng ?? 0),
        },
        bedrooms: Number(capacity.bedrooms ?? p.bedrooms ?? 0),
        bathrooms: Number(capacity.bathrooms ?? p.bathrooms ?? 0),
        amenities,
        basePrice: Number((p.base_price as Record<string, unknown>)?.amount ?? p.base_price ?? 0),
        currency: str(p.currency) || "USD",
        isActive: p.listed !== false,
        rawData: p,
      };
    });
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    // Hospitable's /reservations requires a properties[] filter, so resolve
    // property UUIDs first (reuse the set from fetchProperties when available).
    let ids = this.propertyIds;
    if (!ids) {
      const props = await this.getAll("/properties");
      ids = props.map((p) => str(p.id)).filter(Boolean);
      this.propertyIds = ids;
    }
    if (!ids.length) return [];

    // Hospitable filters reservations by stay dates, not modification time, so
    // a "since" delta sync can't be expressed - fetch the bounded window each
    // run (the upsert dedupes; retention prune trims). Default to a wide window
    // when only `since` was passed.
    const today = new Date();
    const wideBack = new Date(today); wideBack.setMonth(wideBack.getMonth() - 18);
    const wideFwd  = new Date(today); wideFwd.setMonth(wideFwd.getMonth() + 18);
    const startDate = params?.from ?? wideBack.toISOString().slice(0, 10);
    const endDate   = params?.to   ?? wideFwd.toISOString().slice(0, 10);

    // A reservation does NOT echo back the Hospitable property UUID (its only
    // listing link is a channel platform_id that doesn't match property.id), so
    // we fetch one property at a time and tag every reservation with the UUID we
    // queried. That's the only reliable property attribution.
    const out: PMSBooking[] = [];
    for (const propId of ids) {
      const reservations = await this.getAll(
        "/reservations",
        { include: "guest,financials", start_date: startDate, end_date: endDate },
        { "properties[]": [propId] }
      );
      for (const res of reservations) out.push(this.mapReservation(res, propId));
    }
    return out;
  }

  private mapReservation(res: Record<string, unknown>, propertyExternalId: string): PMSBooking {
    const statusObj = (res.reservation_status ?? {}) as Record<string, unknown>;
    const statusCurrent = (statusObj.current ?? {}) as Record<string, unknown>;
    // Hospitable categories come space-separated ("not accepted", "checked in") -
    // normalize to the underscore keys in STATUS_MAP.
    const rawStatus = str(statusCurrent.category ?? res.status ?? statusObj.category).toLowerCase().replace(/[\s-]+/g, "_");

    // Revenue: the guest's gross total, nested under financials.guest.total_price
    // and denominated in CENTS. Fall back through related fields, then host side.
    const fin = (res.financials ?? {}) as Record<string, unknown>;
    const finGuest = (fin.guest ?? {}) as Record<string, unknown>;
    const finHost = (fin.host ?? {}) as Record<string, unknown>;
    const amt = (o: unknown): number | null => {
      const v = (o as Record<string, unknown>)?.amount;
      return v == null ? null : Number(v);
    };
    const cents =
      amt(finGuest.total_price) ?? amt(finGuest.payments) ?? amt(finGuest.accommodation) ??
      amt(finHost.revenue) ?? amt(finHost.accommodation) ?? 0;
    const revenue = Math.round((cents / 100) * 100) / 100;

    const guests = (res.guests ?? {}) as Record<string, unknown>;
    const guestCount = Number(
      (typeof res.guests === "number" ? res.guests : guests.total) ?? guests.adult_count ?? 1
    );

    // Normalize the guest + booking-creation timestamp into the field names the
    // shared CAPI extractor (src/lib/meta/guest-data.ts) reads. Hospitable uses
    // snake_case first_name/last_name and a phone_numbers ARRAY.
    const g = (res.guest ?? {}) as Record<string, unknown>;
    const phones = Array.isArray(g.phone_numbers) ? (g.phone_numbers as unknown[]) : [];
    const phone = str(phones[0]) || str(g.phone ?? g.phone_number) || null;
    const fullName = [str(g.first_name), str(g.last_name)].filter(Boolean).join(" ") || str(g.name);
    const createdAt =
      str(res.booking_date) || str(res.booked_at) || str(res.created_at) || str(res.created) || str(res.reserved_at);

    const enrichedRaw: Record<string, unknown> = {
      ...res,
      guest: { ...g, email: str(g.email) || null, phone, fullName },
      ...(createdAt ? { createdAt } : {}),
    };

    return {
      externalId: str(res.id) || str(res.code) || str(res.uuid),
      propertyExternalId,
      status: STATUS_MAP[rawStatus] ?? (rawStatus || "confirmed"),
      checkIn: isoDate(res.check_in ?? res.arrival_date ?? res.start_date),
      checkOut: isoDate(res.check_out ?? res.departure_date ?? res.end_date),
      guests: Number.isFinite(guestCount) ? guestCount : 1,
      totalRevenue: Number.isFinite(revenue) ? revenue : 0,
      platform: str(res.platform ?? res.channel ?? res.source) || "direct",
      rawData: enrichedRaw,
    };
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> {
    return [];
  }
}
