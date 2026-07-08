import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview } from "./adapter";

/**
 * ResNexus adapter - REGISTERED BUT NOT YET FUNCTIONAL.
 *
 * ResNexus's only integration API is "Availability Exchange"
 * (info.availabilityexchange.com), a partner/OTA program gated behind a signed
 * API agreement and a certification/beta process. Its public documentation lists
 * only operation NAMES ("Get Businesses", "Get Units", "Get Reservation" - the
 * last "Revenue Management Partner exclusive", with a deprecated variant) and
 * exposes no request paths, auth scheme, or response field schemas.
 *
 * Rather than call fabricated endpoints (which would fail unpredictably or, worse,
 * store wrong data), this adapter fails its connection test with a precise reason.
 * Wire the real endpoints/fields here once we hold the Availability Exchange spec
 * and issued credentials (they also provision 3-5 sandbox test properties).
 */
export class ResNexusAdapter implements PMSAdapter {
  readonly provider = "resnexus" as const;

  constructor(private _credentials: Record<string, string>) {
    void this._credentials;
  }

  async testConnection() {
    return {
      ok: false,
      error:
        "ResNexus integration requires the Availability Exchange API agreement and " +
        "issued partner credentials (info.availabilityexchange.com). The public docs " +
        "expose no endpoints/field schemas, so this connector is registered but not yet " +
        "active - it will be completed once ResNexus provisions API access.",
    };
  }

  async fetchProperties(): Promise<PMSProperty[]> {
    return [];
  }

  async fetchBookings(): Promise<PMSBooking[]> {
    return [];
  }

  async fetchReviews(_propertyId: string): Promise<PMSReview[]> {
    return [];
  }
}
