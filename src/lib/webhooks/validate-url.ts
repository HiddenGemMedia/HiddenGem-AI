// SSRF guard for webhook destination URLs. Used by BOTH the create (POST) and
// update (PUT) webhook endpoints so a tenant can never register a webhook that
// points at a private/internal address - including the IP-encoding tricks a
// naive dotted-quad check misses (decimal/octal/hex IPv4, 1-3 part shorthand,
// IPv6 loopback/unique-local/link-local, and IPv4-mapped IPv6).
//
// Policy: HTTPS only; reject localhost/.local/.internal, every private/reserved
// IPv4 range, and the IPv6 equivalents. Public domains and public IP literals
// pass. DNS is not resolved here (that is a dispatcher-time concern); this
// blocks the literal-address and encoding vectors.

/** True if a 32-bit IPv4 address is in a private/reserved/loopback range. */
function isPrivateIPv4(n: number): boolean {
  const o0 = (n >>> 24) & 0xff;
  const o1 = (n >>> 16) & 0xff;
  if (o0 === 0) return true;                              // 0.0.0.0/8   "this network"
  if (o0 === 10) return true;                             // 10/8        private
  if (o0 === 127) return true;                            // 127/8       loopback
  if (o0 === 169 && o1 === 254) return true;              // 169.254/16  link-local (incl. cloud metadata 169.254.169.254)
  if (o0 === 172 && o1 >= 16 && o1 <= 31) return true;    // 172.16/12   private
  if (o0 === 192 && o1 === 168) return true;              // 192.168/16  private
  if (o0 === 100 && o1 >= 64 && o1 <= 127) return true;   // 100.64/10   CGNAT
  if (o0 >= 224) return true;                             // 224/4 multicast, 240/4 reserved, 255.255.255.255 broadcast
  return false;
}

/**
 * Parse an IPv4 literal in any inet_aton form (dotted decimal/octal/hex plus
 * 1-3 part shorthands). Returns the 32-bit address, or null if `host` is not a
 * numeric IPv4 literal (i.e. it is a real hostname like example.com).
 */
function parseIPv4(host: string): number | null {
  const parts = host.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (p === "") return null;
    let v: number;
    if (/^0x[0-9a-f]+$/i.test(p)) v = parseInt(p, 16);
    else if (/^0[0-7]+$/.test(p)) v = parseInt(p, 8);
    else if (/^(0|[1-9][0-9]*)$/.test(p)) v = parseInt(p, 10);
    else return null; // a non-numeric label means this is a hostname, not an IPv4 literal
    if (!Number.isFinite(v) || v < 0) return null;
    nums.push(v);
  }
  let addr: number;
  switch (nums.length) {
    case 1:
      if (nums[0] > 0xffffffff) return null;
      addr = nums[0];
      break;
    case 2: // a.b -> b occupies the low 24 bits
      if (nums[0] > 0xff || nums[1] > 0xffffff) return null;
      addr = (nums[0] << 24) | nums[1];
      break;
    case 3: // a.b.c -> c occupies the low 16 bits
      if (nums[0] > 0xff || nums[1] > 0xff || nums[2] > 0xffff) return null;
      addr = (nums[0] << 24) | (nums[1] << 16) | nums[2];
      break;
    default: // 4 parts -> classic dotted quad
      if (nums.some((x) => x > 0xff)) return null;
      addr = (nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3];
      break;
  }
  return addr >>> 0; // normalise to unsigned 32-bit
}

/** True if an IPv6 host (brackets already stripped) is loopback/ULA/link-local/mapped-private. */
function isPrivateIPv6(raw: string): boolean {
  const h = raw.toLowerCase();
  if (h === "::1" || h === "::") return true;     // loopback / unspecified
  if (/^f[cd]/.test(h)) return true;              // fc00::/7  unique-local
  if (/^fe[89ab]/.test(h)) return true;           // fe80::/10 link-local
  // IPv4-mapped / -embedded: ::ffff:1.2.3.4 or ::1.2.3.4
  const dotted = h.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) {
    const v = parseIPv4(dotted[1]);
    if (v !== null && isPrivateIPv4(v)) return true;
  }
  // IPv4-mapped in hex: ::ffff:7f00:1
  const hx = h.match(/::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hx) {
    const v = (((parseInt(hx[1], 16) << 16) | parseInt(hx[2], 16)) >>> 0);
    if (isPrivateIPv4(v)) return true;
  }
  return false;
}

/**
 * Returns null if the URL is an acceptable webhook destination, or a short
 * human-readable reason string if it must be rejected.
 */
export function validateWebhookUrl(rawUrl: string): string | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return "must be a valid URL"; }
  if (url.protocol !== "https:") return "must use HTTPS";

  let host = url.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1); // strip IPv6 brackets
  if (!host) return "must be a valid URL";

  const INTERNAL = "must not point to a private or internal address";
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) return INTERNAL;

  if (host.includes(":")) {
    return isPrivateIPv6(host) ? INTERNAL : null; // IPv6 literal
  }
  const v4 = parseIPv4(host);
  if (v4 !== null) {
    return isPrivateIPv4(v4) ? INTERNAL : null;   // IPv4 literal (any encoding)
  }
  return null; // a real hostname (public domain) - allowed
}
