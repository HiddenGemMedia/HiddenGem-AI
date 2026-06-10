/**
 * Known OTA / non-direct booking platform names across all PMS providers.
 * Bookings from these sources are excluded from Meta CAPI because:
 * - The guest booked on the OTA platform, not the direct booking site
 * - They never interacted with the Meta pixel on the client's website
 * - There is no valid Meta attribution window for these bookings
 *
 * Add new OTA values here as they appear from new PMS integrations.
 * All comparisons should be case-insensitive.
 */
export const OTA_PLATFORMS = [
  // Airbnb
  "airbnb", "airbnb2", "airbnbOfficial", "AirBnB",
  // VRBO / HomeAway
  "VRBO", "vrbo", "HomeAway", "HomeAway US", "HomeAway CA", "homeaway",
  "Uploaded_vrbo", "uploaded_vrbo", "VacationRentals",
  // Booking.com
  "Booking.com", "booking.com", "bookingcom",
  // Expedia / Hotels.com
  "expedia", "Expedia", "hotels.com",
  // TripAdvisor
  "tripadvisor", "TripAdvisor", "flipkey",
  // Other OTAs
  "Agoda", "agoda",
  "Google", "google_vacation_rentals",
  "STR-Import",           // bulk import of OTA data
];

/**
 * Supabase .not("platform", "in", ...) filter string for all known OTAs.
 * @deprecated Use DIRECT_BOOKING_OR_FILTER with .or() instead - .not("in") drops NULL rows.
 */
export const OTA_PLATFORM_FILTER = `(${OTA_PLATFORMS.join(",")})`;

/**
 * Supabase .or() filter that keeps direct bookings (platform IS NULL or not an OTA).
 * NULL platform = no channel set = direct booking.
 * Use as: query.or(DIRECT_BOOKING_OR_FILTER)
 */
export const DIRECT_BOOKING_OR_FILTER = `platform.is.null,platform.not.in.${OTA_PLATFORM_FILTER}`;
