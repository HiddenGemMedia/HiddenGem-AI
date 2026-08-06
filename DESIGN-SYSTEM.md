# HiddenGem AI - Dashboard Design System

Handoff reference for building dashboards that look native to the HiddenGem AI platform.
Every value marked **observed** was extracted from the shipped codebase (`src/app/globals.css` + component styles) on 2026-08-06; values marked *recommended* fill gaps the codebase leaves open. When in doubt, copy an existing screen - the Pricing and Leaderboard views are the reference implementations.

Personality: calm, precise, trustworthy. Apple-adjacent polish on soft blue-tinted surfaces; data-dense but airy. An internal ops tool that reads like a consumer product.

---

## 1. Color tokens (observed)

Copy-paste CSS custom properties:

```css
:root {
  /* Canvas + surfaces */
  --background: #f4f7fd;        /* page background base */
  --canvas-tint: #eef4fd;       /* gradient base under radial tints */
  --surface: rgba(255,255,255,.92);        /* cards */
  --surface-strong: rgba(255,255,255,.98); /* modals, menus, inputs */
  --border: rgba(211,223,244,.92);
  --border-strong: rgba(193,209,236,1);
  --divider: #dbe6f3;           /* table row separators */

  /* Ink */
  --foreground: #0f172a;        /* primary text */
  --muted: #64748b;             /* secondary text, labels */
  --muted-soft: #94a3b8;        /* tertiary text, axis labels, placeholders */

  /* Brand + roles */
  --brand: #2f66e5;             /* THE blue - primary actions, active nav, links, primary chart series */
  --brand-deep: #1f54cf;        /* hover/pressed on brand */
  --info: #1579d6;              /* informational links/accents */
  --success: #30d158;           /* positive pills, LIVE badges, up-trends */
  --success-ink: #16a34a;       /* success as TEXT on light surfaces (30d158 fails contrast as text) */
  --warning: #ff9f0a;           /* attention pills, spend anomalies */
  --warning-ink: #c98a2e;       /* warning as text */
  --danger: #dc2626;            /* errors, down-trends, destructive */
  --gold: #c9a227;              /* rankings, #1 highlights (with #ffd60a fills) */
  --ai-purple: #7c4df3;         /* Jarvis/AI-generated content ONLY */
  --ai-purple-soft: #bf5af2;    /* AI gradient partner */

  /* Fills */
  --fill-blue: #eef4fd;         /* selected rows, quiet emphasis */
  --fill-gray: #f5f5f7;         /* neutral chips */
  --fill-cool: #f8fbff;         /* hover on white */
}
```

Page background (observed - this exact gradient is the platform's signature backdrop):

```css
background:
  radial-gradient(circle at top right, rgba(47,102,229,.12), transparent 32%),
  radial-gradient(circle at bottom left, rgba(191,90,242,.09), transparent 28%),
  radial-gradient(circle at 72% 76%, rgba(255,159,10,.07), transparent 24%),
  #eef4fd;
```

Rules:
- **One blue.** `--brand` #2f66e5 is used 107 times in the codebase; it is the identity. Never introduce a second blue for actions.
- **Purple means AI.** The purple family appears only on Jarvis-generated content (narratives, AI panels). A contractor using purple decoratively breaks the platform's semantic: users have learned purple = "Jarvis wrote this".
- **Two greens by role, not accident.** #30d158 for pill/badge fills, #16a34a when green must be text on a light surface. (The codebase also carries #10b981/#059669/#1c8a3c from older screens - do not propagate them; consolidate to the two above.)
- Text on `--brand`, `--success`, `--danger` fills is always white.

## 2. Typography (observed)

- **Body + headings: Inter** (loaded via `next/font`, exposed as `--font-body`). No display serif; hierarchy comes from weight and size, not typeface changes.
- **Numbers & code: Geist Mono** (`--font-geist-mono`) - use `font-variant-numeric: tabular-nums` or the mono face for metric columns so figures align.

Scale (sizes observed in components; line-heights recommended):

| Token | Size | Weight | Line height | Use |
|---|---|---|---|---|
| display | 28px | 800 | 1.15 | Page hero metric |
| h1 | 24px | 700 | 1.2 | Page title |
| h2 | 20px | 700 | 1.25 | Card/section titles |
| h3 | 16px | 700 | 1.3 | Sub-sections, stat labels |
| body | 14px | 500 | 1.5 | Default text |
| body-sm | 13px | 500 | 1.5 | Table cells, dense lists |
| caption | 12px | 600 | 1.4 | Labels, badges, column headers |
| micro | 11px | 600 | 1.35 | Pill text, footnotes, axis ticks |

Letter-spacing: `-0.01em` on h2 and larger (observed as `letterSpacing: '-.01em'`); captions in ALL CAPS get `+0.04em`.

## 3. Spacing (observed habits, normalized)

Base unit **4px** with 2px half-steps in dense spots. Canonical scale: `4, 6, 8, 10, 12, 16, 20, 24, 28`.

Observed anchors:
- Hero/summary cards: `28px 26px` padding
- Table rows / list items: `13px 16px`
- Pills & badges: `4px 10px` (small), `6px 14px` (default)
- Grid/flex gaps: 10 and 16 dominate; 6 for chip clusters, 20 between card groups

## 4. Radii (observed)

| Token | Value | Use |
|---|---|---|
| r-sm | 6px | Inputs, small chips, tags |
| r-md | 10px | Buttons, selects |
| r-lg | 12px | Standard cards, table containers |
| r-xl | 16-20px | Hero cards, panels (20 for the biggest surfaces) |
| r-pill | 999px | Pills, badges, avatars, toggles |

## 5. Shadows (observed)

| Token | Value | Use |
|---|---|---|
| shadow-subtle | `0 2px 12px rgba(15,23,42,.04)` | Resting cards in dense grids |
| shadow-card | `0 8px 22px rgba(15,23,42,.04)` | Standard card (the default) |
| shadow-float | `0 10px 34px rgba(0,0,0,.08)` | Modals, popovers, dragged items |

Shadows are diffuse and low-alpha - depth whispers. Never use tight dark shadows; borders (`--border`) do the separating, shadows only lift.

## 6. Motion (*recommended - the codebase animates sparingly*)

- Durations: **120ms** (hover, toggles), **200ms** (reveals, tab switches), **320ms** (panels, drawers)
- Easing: `cubic-bezier(0.2, 0.8, 0.2, 1)` - fast start, soft landing
- Principles:
  - Enter = fade + 4px upward translate; exit = fade only, faster
  - No bounce, no spring - this brand lands softly
  - Shimmer/skeleton is reserved for **AI content while Jarvis generates** (observed on the Pricing page's Jarvis panel); regular data loads use static skeletons
  - Respect `prefers-reduced-motion`: collapse everything to opacity

## 7. Component recipes

**Card** - `--surface` fill, 1px `--border`, r-lg (r-xl for hero), shadow-card, 16-28px padding by density. Title: h3 ink + caption muted subtitle. Cards sit on the gradient canvas - never stack cards on cards.

**Stat tile** - caption label in `--muted` (sentence case), metric in display/h1 with tabular numbers, delta pill to the right: `+12%` on `--success` fill / `-8%` on `--danger` fill, white text, r-pill.

**Button** - primary: `--brand` fill, white 14/600 text, r-md, `10px 16px`, hover `--brand-deep`; secondary: white fill, 1px `--border-strong`, ink text; ghost: transparent, `--brand` text. One primary button per view region.

**Pill / badge** - r-pill, `4px 10px`, 11-12px/600 text. Status colors by role (success/warning/danger/gold for rank). The "LIVE" pattern: `--success` fill, white text, optional 6px pulsing dot.

**Table / leaderboard row** - white row on `--fill-cool` hover, `13px 16px` cells, `--divider` separators (no vertical rules), caption column headers in `--muted`, numbers right-aligned tabular. Rank 1-3 use gold/silver/bronze circles (#ffd60a / #e5e5ea / #f4d7bd with dark ink).

**Nav / sidebar** - active item: `--fill-blue` fill + `--brand` text + 3px brand left bar; inactive: `--muted`, hover to ink. Never underline nav items.

**Jarvis / AI panel** - the one place `--ai-purple` appears: left border or icon in purple, `--surface-strong` fill, shimmer while generating, then fade the text in. Always label it as Jarvis's output.

**Inputs & selects** - `--surface-strong` fill, 1px `--border-strong`, r-sm, focus ring `0 0 0 3px rgba(47,102,229,.18)` + brand border. Selects use the platform's custom brand-blue chevron (see `globals.css`) - never the OS arrow.

**Charts** - series order: brand blue first, then success green, warning orange, ai-purple (only if an AI-derived series), gold. Axes/gridlines: `--muted-soft` at 40% opacity; axis text 11px `--muted-soft`. No 3D, no gradients inside marks; area fills at 8-12% alpha of the line color.

## 8. Rationale

The system's calm comes from one warm-white surface family sitting on a barely-blue canvas, with a single confident blue carrying every action - restraint that lets dense booking and revenue data breathe. Depth is done with hairline borders and diffuse low-alpha shadows instead of contrast, which keeps ops screens readable for hours. Semantic color is strict (blue = act, green = good, orange = watch, red = wrong, purple = Jarvis, gold = winning) so a glance carries meaning before a single number is read. Inter with tabular numerals keeps metric columns quiet and comparable; weight, not typeface, builds hierarchy. The three radial canvas tints are the one flourish - the consumer-product warmth under an engineering tool - and everything else earns its place by staying out of the data's way.

---

*Source of truth: `src/app/globals.css` and component styles as of 2026-08-06. Reference screens: `src/components/pricing/PricingToolView.tsx`, `src/components/leaderboard/LeaderboardView.tsx`. If this document and the code disagree, the code wins - and please update this file.*
