/**
 * Audience segment names, and how to read the hand-typed ones.
 *
 * Segments arrive from two places and neither guarantees a spelling. The
 * Sheet-era rows (email_campaigns) were typed by hand, and GHL rows derive the
 * segment from an abbreviation in the campaign name. Distinct values found in
 * production on 9 Sep 2026:
 *
 *   All Contacts              287 sheet + 152 ghl   <- canonical
 *   All contacts                4 sheet             (case)
 *   All Contatcs                2 sheet             (transposed)
 *   All Conatcts                1 sheet             (transposed)
 *   Recent Engagers           595 sheet + 457 ghl   <- canonical
 *   Recent Enagers              5 sheet             (dropped letter)
 *   Recent Engagers - 30 days   1 sheet             (windowed variant)
 *   Past Guests                 2 sheet             <- canonical
 *   Contacts w email            1 sheet             genuinely its own thing
 *   Virginia Beach Waitlist     1 sheet             genuinely its own thing
 *
 * Untreated, each misspelling renders as its own filter pill and its own row
 * in Segment Performance, so "All Contacts" appeared twice side by side and
 * its averages were split across the spellings.
 *
 * Matching is by PREFIX, not by a list of known typos: "all" -> All Contacts
 * catches every transposition of "contacts" without needing to enumerate them,
 * which a fixed typo list cannot do (a substring check for "contact" misses
 * "conatcts" outright - the letters are transposed, so the substring is not
 * there).
 *
 * Anything matching no prefix is returned UNCHANGED. That is deliberate:
 * "Virginia Beach Waitlist" is a real, different audience and must never be
 * folded into one of the three standard segments.
 */

/** The three segments the team actually reports on. */
export const CANONICAL_SEGMENTS = ["All Contacts", "Recent Engagers", "Past Guests"] as const;

/**
 * Canonical form of a segment name, or the input unchanged when it is not one
 * of the three standard segments. Empty/nullish in, empty string out.
 */
export function normalizeSegment(raw: string | null | undefined): string {
  if (!raw) return "";
  const s = raw.trim();
  const sl = s.toLowerCase();
  if (sl.startsWith("all"))    return "All Contacts";
  if (sl.startsWith("recent")) return "Recent Engagers";
  if (sl.startsWith("past"))   return "Past Guests";
  return s;
}
