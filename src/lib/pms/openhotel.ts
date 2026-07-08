import type { PMSAdapter, PMSProperty, PMSBooking, PMSReview } from "./adapter";

/**
 * Open Hotel (openhotel.com) adapter - REGISTERED BUT NOT YET FUNCTIONAL.
 *
 * OpenHotel is a hotel PMS / channel manager, but it publishes NO public
 * developer/API documentation - no developer portal, no endpoint reference, no
 * auth scheme. Building a connector requires obtaining the API spec and
 * credentials directly from OpenHotel support.
 *
 * Rather than invent endpoints, this adapter fails its connection test with a
 * precise reason. Implement the real endpoints/fields here once OpenHotel
 * provides the integration documentation and credentials.
 */
export class OpenHotelAdapter implements PMSAdapter {
  readonly provider = "openhotel" as const;

  constructor(private _credentials: Record<string, string>) {
    void this._credentials;
  }

  async testConnection() {
    return {
      ok: false,
      error:
        "Open Hotel (openhotel.com) publishes no public API documentation. This " +
        "connector is registered but not yet active - it will be completed once " +
        "OpenHotel provides the integration spec and API credentials.",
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
