// Normalises a PMS sync error before it is persisted to pms_connections.last_error
// and shown on the dashboard. PMS adapters build messages like
//   `Guesty API error 401: /reservations - {raw provider response body}`
// and that raw body can echo tokens/secrets. This keeps the useful, diagnostic
// prefix (provider, status, path) but redacts anything secret-shaped and caps
// the length, so a provider response body can never surface credentials in the UI.
//
// No imports: this module is bundled into the pms-sync background Netlify function
// (relative-import only), so it must stay dependency-free.

export function sanitizeSyncError(raw: unknown): string {
  let s =
    typeof raw === "string" ? raw
    : raw instanceof Error ? raw.message
    : String(raw ?? "");
  if (!s) return "Sync failed (no detail)";

  s = s
    // JWTs (header.payload.signature)
    .replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, "[redacted]")
    // "Bearer <token>"
    .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, "Bearer [redacted]")
    // a named secret followed by : or = then a value (JSON, query string, or header form)
    .replace(
      /\b(authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret|client[_-]?id|api[_-]?key|apikey|secret|password|pwd|token|x-hostfully-apikey)\b\s*["']?\s*[:=]\s*["']?[^\s"',&}\\]{4,}/gi,
      "$1=[redacted]"
    )
    // any remaining long opaque token-like run (24+ chars, no separators)
    .replace(/[A-Za-z0-9_-]{24,}/g, "[redacted]");

  return s.replace(/\s+/g, " ").trim().slice(0, 300) || "Sync failed";
}
