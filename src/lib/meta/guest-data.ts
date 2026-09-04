// Shared guest-contact extraction for Meta CAPI (sync + preview use the SAME
// logic so the preview always matches what actually gets sent).
//
// Supports every PMS raw_data shape we store:
//   Guesty    - raw.guest.{ email, phone, fullName | firstName+lastName }
//   Hostaway  - raw.{ phone, guestEmail, guestName }
//   Hostfully - raw.guestInformation.{ email, phoneNumber|cellPhoneNumber,
//               firstName+lastName } and raw.bookedUtcDateTime
//   Lodgify   - raw.createdAt (aliased by the adapter from created_at /
//               date_created / DateCreated); the raw keys are also read below
//               so rows stored before the alias existed still backfill
//   (plus generic top-level email/phone fallbacks)

export type GuestData = {
  email: string | null;
  /** digits only - ready for SHA-256 hashing (Meta CAPI) */
  phone: string | null;
  /** E.164 (+countrycode) - for GHL contact upsert, which validates numbers */
  phoneE164: string | null;
  name: string | null;
  /** Given name alone, for Meta's `fn`. Taken from the PMS's own field where
   *  there is one rather than by splitting the full name, because "Mary Anne
   *  Smith" splits wrong and the PMS already knows the answer. */
  firstName: string | null;
  /** Family name alone, for Meta's `ln`. Measured 1 Sep 2026: present on
   *  50,712 of 83,274 recent bookings and, until now, thrown away - the sync
   *  took `name.split(" ")[0]` for the first name and discarded the rest. */
  lastName: string | null;
  /** The PMS's stable id for the GUEST (not the booking), for Meta's
   *  external_id. Measured 1 Sep 2026: present on 73,723 of 83,274 recent
   *  bookings. Meta uses it both as a match key and to recognise a repeat
   *  guest across separate events. */
  guestId: string | null;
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

  // Name parts. Preferred from the PMS's own fields; the full-name split is
  // only a fallback, and it takes the LAST token as the family name so
  // "Mary Anne Smith" yields Smith rather than Anne.
  const firstNameField = str(guest.firstName) || str(guest.first_name) || str(gi.firstName);
  const lastNameField = str(guest.lastName) || str(guest.last_name) || str(gi.lastName);
  const nameParts = (name ?? "").split(/\s+/).filter(Boolean);
  const firstName = firstNameField || (nameParts.length > 0 ? nameParts[0] : "") || null;
  const lastName = lastNameField || (nameParts.length > 1 ? nameParts[nameParts.length - 1] : "") || null;

  // Guesty uses _id, the OwnerRez/Hostaway generation uses id. Never the
  // BOOKING id: external_id is meant to identify the person, so that two stays
  // by the same guest are recognised as the same customer.
  const guestId = str(guest._id) || str(guest.id) || null;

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
    // Lodgify: the adapter aliases the booking-created date onto createdAt for
    // new rows; these cover payloads stored before it did. Field name unverified
    // against Lodgify's v2 docs, so both spellings the API has used are read.
    toTs(raw.date_created) ?? toTs(raw.DateCreated) ??
    toTs((raw.metadata as Record<string, unknown> | undefined)?.createdUtcDateTime) ??
    // Last resort: rows synced before createdAt joined the Guesty projection
    // only carry lastUpdatedAt. For the fresh (<7 day) bookings CAPI sends it
    // sits within hours of the true booking time - far closer than the
    // previous fallback (the send moment itself), which made event_time look
    // like when we called Meta instead of when the guest booked.
    toTs(raw.lastUpdatedAt) ??
    null;

  return { email, phone, phoneE164, name, firstName, lastName, guestId, reservationTs };
}
