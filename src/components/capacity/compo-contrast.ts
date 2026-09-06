// The composition strip's label ink, decided by measurement and per theme.
//
// ── WHY A FUNCTION AND NOT THE MOCKUP'S ONE-LINE FLIP ─────────────────────
// renderClients in capacity-dashboard.html colours each segment's label with a
// fixed rule: panel ink on any step mixed at 65% or more, --ink below that, and
// its comment says both clear 4.5:1 in either theme. Measured, they do not. The
// steps between roughly 52% and 60% in light and 40% and 49% in dark are fills
// on which NEITHER ink reaches 4.5:1, and a seven-client book lands its fourth
// and fifth labels on exactly those steps (ClientBook.tsx carries the table of
// ratios). 12px at weight 600 is not large text, so the floor is 4.5:1 and
// there is no exemption to lean on.
//
// So the flip stays as the PREFERENCE and this file checks it: the preferred
// ink where it passes, the other ink where only that one passes, and no label
// at all where neither does. Every step the mockup's rule got right renders
// exactly as the mockup draws it. Only the failing steps change.
//
// ── WHY BOTH THEMES ARE ANSWERED AT ONCE ───────────────────────────────────
// ClientBook is a server component. It renders before anybody's colour scheme
// is known, so it cannot pick one answer; it stamps both on the label as
// data-ink-light and data-ink-dark, and capacity.module.css reads whichever its
// theme blocks select. That is also why the tokens are repeated here rather
// than read from the sheet: the sheet is not available to a component at render
// time, and scripts/capacity-views-proof.ts reads the module and fails if these
// four values drift from it.
//
// ── THE ARITHMETIC IS THE BROWSER'S ────────────────────────────────────────
// color-mix(in srgb, A p%, B) interpolates the gamma-encoded channels straight,
// so the fill is A * p + B * (1 - p) per channel on 0 to 255, and the ratio is
// WCAG 2.x relative luminance, (L1 + 0.05) / (L2 + 0.05). The percentage
// passed in is the ROUNDED integer the view writes into the color-mix, so the
// fill measured here is the fill painted, not the unrounded share.

export const COMPO_TOKENS = {
  light: { ink: "#17213c", panel: "#ffffff" },
  dark: { ink: "#eef1f7", panel: "#121a2b" },
} as const;

export type CompoTheme = keyof typeof COMPO_TOKENS;
/** The two inks the mockup chooses between. */
export type LabelInk = "panel" | "ink";
/** What the strip does with a label: one of the two inks, or no visible label. */
export type LabelChoice = LabelInk | "none";

/** WCAG 2.x's floor for text that is not large. The label is 12px at weight
 *  600, and 600 is not bold for the large-text exemption, so this applies. */
export const LABEL_FLOOR = 4.5;

export type Rgb = readonly [number, number, number];

/** "#fff" or "#ffffff" to channels on 0 to 255. Anything else throws, because a
 *  token that cannot be read is a token that cannot be measured, and a silent
 *  zero would measure black. */
export function hexToRgb(hex: string): Rgb {
  const h = hex.trim().replace(/^#/, "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`not a hex colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
}

function linear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** color-mix(in srgb, a <shareOfA>, b), as the browser computes it. */
export function mixSrgb(a: Rgb, b: Rgb, shareOfA: number): Rgb {
  return [0, 1, 2].map((i) => a[i] * shareOfA + b[i] * (1 - shareOfA)) as unknown as Rgb;
}

/**
 * The ink a label may wear on a fill of `inkPercent` of --ink over --panel, in
 * `theme`, preferring `preferred` (the mockup's own choice for that step).
 * "none" means neither ink clears LABEL_FLOOR and the label is withheld.
 */
export function labelInk(inkPercent: number, theme: CompoTheme, preferred: LabelInk): LabelChoice {
  const tokens = COMPO_TOKENS[theme];
  const ink = hexToRgb(tokens.ink);
  const panel = hexToRgb(tokens.panel);
  const fill = mixSrgb(ink, panel, inkPercent / 100);
  const clears = (choice: LabelInk): boolean =>
    contrastRatio(choice === "panel" ? panel : ink, fill) >= LABEL_FLOOR;
  if (clears(preferred)) return preferred;
  const other: LabelInk = preferred === "panel" ? "ink" : "panel";
  if (clears(other)) return other;
  return "none";
}
