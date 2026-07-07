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
 *
 * NOTE: this is a case-sensitive exact-match PRE-filter (PostgREST cannot do
 * case-insensitive not-in). Wherever booking rows are actually fetched, apply
 * isDirectPlatform() on top of it as the authoritative check - it catches the
 * case/spelling variants each PMS invents for the same channel.
 */
export const DIRECT_BOOKING_OR_FILTER = `platform.is.null,platform.not.in.${OTA_PLATFORM_FILTER}`;

/**
 * Canonical direct-vs-OTA classifier. PMS adapters pass channel labels through
 * verbatim (Guesty says "airbnb2", Hostaway "Booking.com", Beds24 "BE-API",
 * others "direct", "websites", "bookingengine", ...), so direct labels vary
 * per PMS and cannot be allowlisted. Instead: case-insensitive OTA substring
 * patterns; anything unrecognized (or with no channel at all) counts as direct.
 *
 * Keep this the single source of truth - revenue-intelligence, Meta CAPI and
 * the ROI export must all agree on what "direct" means.
 */
const OTA_SUBSTRINGS = [
  "airbnb",
  "vrbo",
  "homeaway",
  "vacationrentals",
  "booking.com",
  "bookingcom",
  "booking_dot_com", // Hostfully enum style (e.g. DIRECT_BOOKING_DOT_COM)
  "expedia",
  "hotels.com",
  "tripadvisor",
  "flipkey",
  "agoda",
  "marriott",
  "str-import",   // bulk import of OTA data
  "uploaded_",    // uploaded_vrbo, uploaded_airbnb, ...
  "google_vacation_rentals",
];
// Labels too generic for substring matching ("google" must not be a substring
// rule so a hypothetical direct label mentioning it isn't swallowed, and
// "booking" as a substring would wrongly catch direct booking-engine labels
// like "bookingengine" - Hospitable reports Booking.com as exactly "booking").
const OTA_EXACT = new Set(["google", "booking"]);

export function isDirectPlatform(platform: string | null | undefined): boolean {
  if (!platform) return true; // no channel recorded = direct booking
  const p = platform.trim().toLowerCase();
  if (OTA_EXACT.has(p)) return false;
  return !OTA_SUBSTRINGS.some((ota) => p.includes(ota));
}
