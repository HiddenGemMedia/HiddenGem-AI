import { pmsFetch } from "./safe-fetch";
import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview, BookingQueryParams } from "./adapter";

/**
 * Streamline (Streamline VRS) API adapter.
 *
 * Endpoint: a single JSON-RPC-style endpoint, POST https://web.streamlinevrs.com/api/json
 * with body `{ "methodName": "...", "params": { "token_key", "token_secret", ... } }`.
 * token_key / token_secret are issued by Streamline on request (not self-serve).
 * Responses are wrapped `{ "data": {...}, "status": { "code", "name" } }`, with
 * XML-style single-child nesting (e.g. data.properties.property, which may be a
 * single object OR an array).
 *
 * Confirmed from Streamline's published PHP sample: reservation objects expose
 * `startdate`, `enddate`, `price_total`, `email`, `first_name`, `last_name`,
 * `phone`, `mobile_phone`, `city`, `zip`, `state_name`, `country_name`,
 * `location_name`. The bulk reservation-LIST method name is not published, so
 * fetchBookings tries the documented candidates and throws a descriptive error
 * if none is recognised - it never stores guessed/empty data silently.
 *
 * Every method this adapter calls is a read (Get*), and the read-only pmsFetch
 * guard only permits POSTs to this endpoint whose methodName begins Get/Search/List.
 */

type StreamlineCredentials = { token_key: string; token_secret: string };

const ENDPOINT = "https://web.streamlinevrs.com/api/json";

// Candidate bulk reservation-list methods, most-conventional first. The correct
// one for a given account is confirmed on the first live sync.
const RESERVATION_LIST_METHODS = [
  "GetReservationsList",
  "GetReservationList",
  "GetReservationsByStayDates",
  "GetNewReservations",
];

const STATUS_MAP: Record<string, string> = {
  confirmed: "confirmed",
  booked: "confirmed",
  active: "confirmed",
  checkedin: "checked_in",
  checked_in: "checked_in",
  checkedout: "checked_out",
  checked_out: "checked_out",
  cancelled: "cancelled",
  canceled: "cancelled",
  quote: "inquiry",
  hold: "inquiry",
};

export class StreamlineAdapter implements PMSAdapter {
  readonly provider = "streamline" as const;

  constructor(private credentials: StreamlineCredentials) {}

  private async call(methodName: string, params: Record<string, unknown> = {}): Promise<{
    data: Record<string, unknown>;
    status: Record<string, unknown>;
  }> {
    const res = await pmsFetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        methodName,
        params: {
          token_key: this.credentials.token_key,
          token_secret: this.credentials.token_secret,
          ...params,
        },
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Streamline API error ${res.status}: ${methodName} - ${text.slice(0, 200)}`);
    }
    const json = (await res.json()) as { data?: unknown; status?: unknown };
    return {
      data: (json.data ?? {}) as Record<string, unknown>,
      status: (json.status ?? {}) as Record<string, unknown>,
    };
  }

  private statusOk(status: Record<string, unknown>): boolean {
    // Streamline signals success with status.code "0"/"success" (varies by
    // method); a non-zero numeric code or an ERROR name indicates failure.
    const code = String(status.code ?? "").toLowerCase();
    const name = String(status.name ?? "").toLowerCase();
    if (name.includes("error") || name.includes("invalid") || name.includes("unknown")) return false;
    if (code && code !== "0" && code !== "success" && code !== "ok") return false;
    return true;
  }

  /** Pull an array out of Streamline's single-child nesting (obj.<plural>.<singular>). */
  private extractList(data: Record<string, unknown>, plural: string, singular: string): Record<string, unknown>[] {
    const container = data[plural];
    if (Array.isArray(container)) return container as Record<string, unknown>[];
    if (container && typeof container === "object") {
      const inner = (container as Record<string, unknown>)[singular];
      if (Array.isArray(inner)) return inner as Record<string, unknown>[];
      if (inner && typeof inner === "object") return [inner as Record<string, unknown>];
    }
    return [];
  }

  async testConnection() {
    try {
      const { data, status } = await this.call("GetPropertyList");
      if (!this.statusOk(status)) {
        return { ok: false, error: `Streamline rejected credentials: ${String(status.name ?? status.code ?? "error")}` };
      }
      // A valid token returns a properties container (possibly empty).
      void data;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Unknown" };
    }
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    const { data } = await this.call("GetPropertyList");
    const rows = this.extractList(data, "properties", "property");
    return rows.map((p) => ({
      externalId: String(p.id ?? p.property_id ?? ""),
      name: String(p.name ?? p.property_name ?? p.location_name ?? ""),
      address: {
        street: String(p.address ?? p.address1 ?? ""),
        city: String(p.city ?? ""),
        state: String(p.state_name ?? p.state ?? ""),
        country: String(p.country_name ?? p.country ?? ""),
      },
      bedrooms: Number(p.bedrooms_number ?? p.bedrooms ?? 0),
      bathrooms: Number(p.bathrooms_number ?? p.bathrooms ?? 0),
      amenities: [],
      basePrice: Number(p.price ?? p.base_price ?? 0),
      currency: String(p.currency ?? "USD"),
      rawData: p,
    }));
  }

  async fetchBookings(params?: BookingQueryParams): Promise<PMSBooking[]> {
    const p: Record<string, unknown> = {};
    if (params?.since) {
      p.modified_since = String(params.since).slice(0, 10);
    } else {
      if (params?.from) p.startdate = params.from;
      if (params?.to) p.enddate = params.to;
    }

    let rows: Record<string, unknown>[] | null = null;
    let lastError = "";
    for (const method of RESERVATION_LIST_METHODS) {
      try {
        const { data, status } = await this.call(method, p);
        if (!this.statusOk(status)) {
          lastError = `${method}: ${String(status.name ?? status.code ?? "error")}`;
          continue;
        }
        rows = this.extractList(data, "reservations", "reservation");
        break; // recognised, successful envelope - use it (even if empty)
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    if (rows === null) {
      throw new Error(
        `Streamline: no recognised reservation-list method (tried ${RESERVATION_LIST_METHODS.join(", ")}). ` +
          `Last response: ${lastError.slice(0, 160)}. Confirm the method name for this account's Streamline API.`
      );
    }

    return rows.map((r) => {
      const rawStatus = String(r.status ?? r.reservation_status ?? "").toLowerCase();
      return {
        externalId: String(r.id ?? r.confirmation_id ?? r.reservation_id ?? ""),
        propertyExternalId: String(r.unit_id ?? r.property_id ?? r.location_id ?? ""),
        status: STATUS_MAP[rawStatus] ?? (rawStatus || "confirmed"),
        checkIn: String(r.startdate ?? r.arrival ?? "").slice(0, 10),
        checkOut: String(r.enddate ?? r.departure ?? "").slice(0, 10),
        guests: Number(r.occupants ?? r.occupants_total ?? r.adults ?? 0),
        totalRevenue: Number(r.price_total ?? r.total ?? 0),
        platform: String(r.source ?? r.channel_name ?? r.type_name ?? "direct"),
        rawData: r,
      };
    });
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> {
    return [];
  }
}
