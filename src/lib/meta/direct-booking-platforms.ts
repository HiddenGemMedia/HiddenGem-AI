/**
 * Canonical booking-channel classification. Single source of truth - revenue
 * intelligence, revenue snapshots, the ROI generator/export, Meta CAPI, the
 * GHL push, the Tracking dashboard and Jarvis all classify through here so a
 * "direct booking" means the same thing everywhere.
 *
 * The rule (set by the team 2026-08-09): DIRECT is everything that is not an
 * OTA. PMS adapters pass channel labels through verbatim and every PMS invents
 * its own spellings (Guesty "airbnb2", Hostaway "Booking.com", Beds24 "BE-API",
 * Hostfully "HOSTFULLY_UI", plus per-client website names like "Shawnee Forest
 * Cabins"), so direct labels cannot be allowlisted. Only OTAs are enumerated;
 * anything unrecognized - including a blank channel - counts as direct.
 *
 * Owner stays and owner blocks are a third category: not OTA, but not guest
 * bookings either, so they are excluded from direct counts rather than
 * silently inflating them.
 */

export type BookingChannel = "direct" | "ota" | "owner";

/**
 * Known OTA platform names, used only for the coarse Supabase pre-filter below.
 * The authoritative classification is classifyChannel().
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
 * Supabase .or() filter that keeps candidate direct bookings (platform IS NULL
 * or not an obvious OTA). NULL platform = no channel set = direct booking.
 * Use as: query.or(DIRECT_BOOKING_OR_FILTER)
 *
 * NOTE: deliberately PERMISSIVE. It is a case-sensitive exact-match pre-filter
 * (PostgREST cannot do case-insensitive not-in), so it lets through spelling
 * variants and owner stays. Wherever booking rows are actually fetched, apply
 * isDirectPlatform() on top of it as the authoritative check.
 */
export const DIRECT_BOOKING_OR_FILTER = `platform.is.null,platform.not.in.${OTA_PLATFORM_FILTER}`;

/**
 * Strip case and punctuation so one rule covers every spelling a PMS invents:
 * "home_away" / "HomeAway" / "Home Away" all collapse to "homeaway", and
 * "import-STR" / "STR-Import" collapse to "importstr" / "strimport".
 * Ignoring this is how "home_away" and "import-STR" leaked into direct revenue.
 */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Distinctive OTA brand fragments - safe to match anywhere in the label. */
const OTA_FRAGMENTS = [
  "airbnb",
  "vrbo",
  "homeaway",
  "vacationrentals",   // "VacationRentals", "Google Vacation Rentals"
  "bookingcom",
  "bookingdotcom",     // Hostfully enum style (DIRECT_BOOKING_DOT_COM)
  "expedia",
  "hotelscom",
  "tripadvisor",
  "flipkey",
  "agoda",
  "marriott",          // homesVillasByMarriott
  "strimport",         // "STR-Import"
  "importstr",         // "import-STR" - same thing, reversed
  "uploaded",          // uploaded_vrbo, uploaded_airbnb, ...
  // Smaller third-party marketplaces (team decision 2026-08-09: these are OTAs -
  // the guest booked off-site and never touched the client's website or pixel)
  "whimstay",
  "glampinghub",
  "thirdhome",
  "blueground",
  "nestpick",
  "capitalone",        // Capital One Travel
  "crewdogs",          // CrewDogs (crew-housing marketplace); was only in the public pricing route's local list before 2026-09-03, one live "crewDogs" row
];

/**
 * Labels too generic to match as fragments. "google" must not be a fragment or
 * a direct label mentioning it gets swallowed; "booking" as a fragment would
 * wrongly catch direct booking-engine labels like "bookingengine" (Hospitable
 * reports Booking.com as exactly "booking"); "import" alone is a bulk channel
 * import, same family as import-STR.
 */
const OTA_EXACT = new Set(["google", "booking", "import", "partner", "partnerical", "ical"]);

/**
 * Short brand names that are real words - matched on word boundaries so
 * "Wander" is an OTA but "Wanderin Star Farms" (a client's own site) is not,
 * and "Hopper web/app" is an OTA but "Grasshopper Cabin" is not.
 */
const OTA_WORDS = [/\bwander\b/, /\bhopper\b/];

/** Owner stays and calendar blocks - not guest bookings at all. */
const OWNER_EXACT = new Set(["owner", "ownerguest", "ownerblock", "ownerstay", "ownerstays"]);

/** Authoritative channel classification for a raw PMS platform label. */
export function classifyChannel(platform: string | null | undefined): BookingChannel {
  if (!platform || !platform.trim()) return "direct"; // no channel recorded = direct booking
  const lower = platform.trim().toLowerCase();
  const flat = squash(lower);
  if (!flat) return "direct";
  if (OWNER_EXACT.has(flat)) return "owner";
  if (OTA_EXACT.has(flat)) return "ota";
  if (OTA_FRAGMENTS.some((ota) => flat.includes(ota))) return "ota";
  if (OTA_WORDS.some((re) => re.test(lower))) return "ota";
  return "direct";
}

/** True when the booking counts toward direct bookings (not OTA, not an owner stay). */
export function isDirectPlatform(platform: string | null | undefined): boolean {
  return classifyChannel(platform) === "direct";
}

/** True for owner stays / calendar blocks - excluded from booking totals entirely. */
export function isOwnerStay(platform: string | null | undefined): boolean {
  return classifyChannel(platform) === "owner";
}
