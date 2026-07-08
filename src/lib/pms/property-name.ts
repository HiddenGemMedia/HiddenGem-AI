// Ensure the property name we store (and surface to the AI, dashboards, and the
// GHL push) is user-readable. Adapters read each PMS's human name field
// (name/nickname/title), but a PMS can still hand us a blank name or a bare
// code/number an owner typed (e.g. "3450") or an opaque id. In those cases fall
// back to the property's address so downstream never shows a meaningless label.
// Applied once, at the point properties are written to pms_bookings' pms_properties.

type Addr = { street?: string; city?: string; state?: string } | null | undefined;

export function displayPropertyName(name: string | null | undefined, address?: Addr): string {
  const n = (name ?? "").trim();
  // Unreadable = empty, a bare number ("3450"), or an opaque id (long hex/uuid).
  const unreadable = !n || /^\d+$/.test(n) || /^[0-9a-f]{16,}$/i.test(n);
  if (!unreadable) return n;

  const addr = address ?? {};
  const parts = [addr.street, addr.city, addr.state].map((s) => (s ?? "").trim()).filter(Boolean);
  const fromAddress = parts.join(", ");
  // If there's no address either, keep whatever we had (can't invent a name).
  return fromAddress || n;
}
