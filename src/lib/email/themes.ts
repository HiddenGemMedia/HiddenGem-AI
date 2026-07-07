// Email subject-line theme classifier.
//
// There is no theme/category column in the synced email sheet, so themes are
// derived from the real subject-line TEXT with a deterministic keyword map.
// This keeps the Themes breakdown dynamic (recomputed from live
// `email_campaigns` rows on every load, so it tracks each sheet sync) while the
// underlying open/CTR numbers are 100% real. The *assignment* of a subject line
// to a theme is heuristic — see DYNAMIC_DATA_GAPS.md (GAP 1). To make the
// assignment authoritative, add a `theme` column to the email sheet and map it
// in sync-email-campaigns, then this classifier becomes the fallback.

export type EmailTheme =
  | "Urgency"
  | "Scarcity"
  | "Social Proof"
  | "Seasonal"
  | "Offer / Promo"
  | "Curiosity"
  | "Lifestyle"
  | "General";

// Ordered most-specific → least; first matching bucket wins.
const RULES: Array<{ theme: EmailTheme; re: RegExp }> = [
  { theme: "Urgency",      re: /\b(last chance|hurry|ends?|ending|expir\w*|today only|deadline|closing|final|\d+\s*(hours?|days?)\s*(left|remaining)|don'?t miss|act now|before (it'?s )?(gone|too late))\b/i },
  { theme: "Scarcity",     re: /\b(limited|only \d+|few (left|spots|remaining)|almost (gone|sold)|selling out|last (call|few)|low availability|fills? up|spots? (left|remaining))\b/i },
  { theme: "Offer / Promo",re: /(\d+%\s*off|\$\d+\s*off|\bsave\b|\bdeal\b|\bdiscount\b|\bspecial\s*(rate|offer)|\bpromo\b|\bexclusive\b|\bfree\b|\bbonus\b|\bsummer rate|\boff your\b)/i },
  { theme: "Seasonal",     re: /\b(summer|winter|fall|autumn|spring|holiday|christmas|thanksgiving|new year|memorial day|labor day|fourth of july|4th of july|valentine|easter|seasonal)\b/i },
  { theme: "Social Proof", re: /\b(loved|favou?rite|most popular|guests? (love|rave|choose)|\d+[- ]star|top[- ]rated|best[- ]reviewed|reviews?|why (everyone|guests)|booked solid|fan favou?rite)\b/i },
  { theme: "Curiosity",    re: /(\?\s*$|ever wondered|did you (know|ever)|what (if|happens|a)|here'?s (what|why|how)|the secret|you won'?t believe|guess what|psst|sneak peek)/i },
  { theme: "Lifestyle",    re: /\b(escape|getaway|retreat|relax\w*|unwind|paradise|dream|perfect (day|getaway|escape)|experience|adventure|discover|recharge|slow down|breathe)\b/i },
];

export function classifyEmailTheme(subject: string | null | undefined): EmailTheme {
  const s = (subject ?? "").trim();
  if (!s) return "General";
  for (const { theme, re } of RULES) {
    if (re.test(s)) return theme;
  }
  return "General";
}

export type ThemeAggregate = { name: EmailTheme; open: number; ctr: number; sends: number };

// Aggregate real campaign rows into per-theme average open/CTR + send counts.
// Returns themes sorted by send volume (most-used first), dropping empty buckets.
export function aggregateThemes(
  rows: Array<{ subject_line: string | null; open_rate: number | null; ctr: number | null }>,
): ThemeAggregate[] {
  const acc = new Map<EmailTheme, { o: number; on: number; c: number; cn: number; sends: number }>();
  for (const r of rows) {
    if (!r.subject_line) continue;
    const theme = classifyEmailTheme(r.subject_line);
    const a = acc.get(theme) ?? { o: 0, on: 0, c: 0, cn: 0, sends: 0 };
    a.sends++;
    if (r.open_rate != null) { a.o += Number(r.open_rate); a.on++; }
    if (r.ctr != null)       { a.c += Number(r.ctr);       a.cn++; }
    acc.set(theme, a);
  }
  return [...acc.entries()]
    .map(([name, a]) => ({
      name,
      open: a.on ? Math.round((a.o / a.on) * 10) / 10 : 0,
      ctr:  a.cn ? Math.round((a.c / a.cn) * 100) / 100 : 0,
      sends: a.sends,
    }))
    .sort((a, b) => b.sends - a.sends);
}
