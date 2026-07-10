// Shared guest-contact extraction for Meta CAPI (sync + preview use the SAME
// logic so the preview always matches what actually gets sent).
//
// Supports every PMS raw_data shape we store:
//   Guesty    - raw.guest.{ email, phone, fullName | firstName+lastName }
//   Hostaway  - raw.{ phone, guestEmail, guestName }
//   Hostfully - raw.guestInformation.{ email, phoneNumber|cellPhoneNumber,
//               firstName+lastName } and raw.bookedUtcDateTime
//   (plus generic top-level email/phone fallbacks)

export type GuestData = {
  email: string | null;
  /** digits only - ready for SHA-256 hashing (Meta CAPI) */
  phone: string | null;
  /** E.164 (+countrycode) - for GHL contact upsert, which validates numbers */
  phoneE164: string | null;
  name: string | null;
  /** unix seconds of when the guest BOOKED (not check-in) - drives the attribution window */
  reservationTs: number | null;
};

/**
 * Format a raw phone as E.164 (+countrycode) for GHL, which validates numbers
 * and 400s the whole contact on an unparseable string. Preserves an existing
 * "+"; assumes US/CA for a bare 10-digit (or 1 + 10-digit) number; returns null
 * for anything else so the caller omits phone rather than send an invalid value.
 * (Meta CAPI keeps using the digits-only `phone` field for hashing.)
 */
function toE164(rawPhone: string): string | null {
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (trimmed.startsWith("+")) return "+" + digits;                       // already international
  if (digits.length === 10) return "+1" + digits;                         // US/CA local
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits; // US/CA with country code
  return null;                                                            // ambiguous - omit
}

/** Parse a PMS datetime; fields documented as UTC often lack a zone marker. */
function toTs(v: unknown): number | null {
  if (v == null) return null;
  let s = String(v).trim();
  // "2026-01-15 02:45:44" (space-separated, no zone - Hostaway insertedOn,
  // Cloudbeds dateCreated, Newbook placed, Streamline creation_date, iGMS/Smoobu):
  // anchor to UTC so it isn't parsed as server-local time (a multi-hour skew).
  const spaceDt = s.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2})?)$/);
  if (spaceDt) s = `${spaceDt[1]}T${spaceDt[2]}Z`;
  // "2026-01-15T02:45:44" (Hostfully *UtcDateTime) - anchor to UTC explicitly
  else if (/T\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(s)) s += "Z";
  const t = new Date(s).getTime();
  return isNaN(t) ? null : Math.floor(t / 1000);
}

function str(v: unknown): string {
  return v == null ? "" : String(v).trim();
}

export function extractGuestData(raw: Record<string, unknown>): GuestData {
  const guest = (raw.guest && typeof raw.guest === "object" ? raw.guest : {}) as Record<string, unknown>;
  const gi = (raw.guestInformation && typeof raw.guestInformation === "object" ? raw.guestInformation : {}) as Record<string, unknown>;

  const email =
    str(raw.email) || str(raw.guestEmail) || str(raw.guest_email) ||
    str(guest.email) || str(gi.email) || str(gi.secondaryEmail) || null;

  const rawPhone =
    str(guest.phone) || str(raw.phone) || str(raw.guestPhone) || str(raw.guest_phone) ||
    str(gi.phoneNumber) || str(gi.cellPhoneNumber);
  const phone = rawPhone.replace(/\D/g, "") || null;
  const phoneE164 = toE164(rawPhone);

  const name =
    str(guest.fullName) ||
    [str(guest.firstName), str(guest.lastName)].filter(Boolean).join(" ") ||
    // OwnerRez v2 GuestPartialModel - snake_case
    [str(guest.first_name), str(guest.last_name)].filter(Boolean).join(" ") ||
    [str(gi.firstName), str(gi.lastName)].filter(Boolean).join(" ") ||
    str(raw.guestName) || str(raw._guestName) || null;

  const reservationTs =
    toTs(raw.reservationDate) ?? toTs(raw.createdAt) ?? toTs(raw.created_at) ?? toTs(raw.insertedOn) ??
    toTs(raw.bookedUtcDateTime) ??
    // OwnerRez v2: booked_utc = when the booking was placed; created_utc = when
    // it was created in the system. (snake_case; not matched by the fields above)
    toTs(raw.booked_utc) ?? toTs(raw.created_utc) ??
    // Per-PMS booking-created fields (verified against each API):
    toTs(raw.booked_dttm) ?? toTs(raw.created_dttm) ?? // iGMS
    toTs(raw.dateCreated) ??                            // Cloudbeds
    toTs(raw.bookingTime) ??                            // Beds24
    toTs(raw.placed) ??                                 // Newbook
    toTs(raw.creation_date) ??                          // Streamline
    toTs(raw["created-at"]) ??                          // Smoobu (hyphenated key)
    toTs((raw.metadata as Record<string, unknown> | undefined)?.createdUtcDateTime) ??
    // Last resort: rows synced before createdAt joined the Guesty projection
    // only carry lastUpdatedAt. For the fresh (<7 day) bookings CAPI sends it
    // sits within hours of the true booking time - far closer than the
    // previous fallback (the send moment itself), which made event_time look
    // like when we called Meta instead of when the guest booked.
    toTs(raw.lastUpdatedAt) ??
    null;

  return { email, phone, phoneE164, name, reservationTs };
}
