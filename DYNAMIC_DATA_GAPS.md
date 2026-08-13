# Dynamic Data Gaps - research & next steps

This document tracks every dashboard number that is **not** yet driven by live
synced data, why it can't be (no source in the database today), and what would
be needed to make it dynamic. Everything not listed here is already wired to a
synced Google-Sheets/PMS table and refreshes automatically on each sync.

_Last updated: 2026-06-17. Maintained alongside the `dynamic/all-pages` work._

---

## Status by page

| Page | State | Notes |
|------|-------|-------|
| **Leaderboard** | ✅ Dynamic | Revenue/ROAS/leads ← `ads_roi`; email open/CTR/subject lines/**themes** ← `email_campaigns`; followers/views ← `monthly_performance`; occupancy ← `performance_metrics`. Themes now use a keyword classifier (GAP 1, resolved-heuristically). |
| **Performance** | ✅ Dynamic | Fully driven by `/performance-metrics` (← `monthly_performance`). No hardcoded data numbers. |
| **Email** | ✅ Dynamic | Fully driven by `/email-performance` (← `email_campaigns`). No hardcoded data numbers. |
| **Campaigns** | ✅ Dynamic | Driven by `/campaigns` (← `ads_roi` + `meta_ad_insights`). Only constants are month-window slices (display config), not data. |
| **PMS** | ✅ Dynamic (metrics) | Occupancy/revenue/ADR/bookings ← `pms_bookings` + `performance_metrics`. **Gap:** dynamic-pricing *suggestion* multipliers are heuristics (below). |
| **Pricing** | ✅ Dynamic | Driven by `/revenue-intelligence` (← `pms_bookings`). Occupancy band thresholds (40/60/90) are display classification, not data. |
| **Tracking** | 🟡 Partly live | **Live now:** ROAS banner ← `ads_roi`; CAPI Events ← `pms_bookings.capi_status`; Booking Channels ← `pms_bookings.platform`. Remaining panels (journey/abandonment/promo/survey/branded-search/budget) are clearly-labeled samples - see below. |

---

## GAP 1 - Email "Themes" - RESOLVED (heuristic)

**Status:** Implemented via `src/lib/email/themes.ts` - a deterministic keyword
classifier assigns each real subject line a theme (Urgency, Scarcity, Offer/Promo,
Seasonal, Social Proof, Curiosity, Lifestyle, General); the leaderboard route
aggregates **real** open/CTR + send counts per theme. Recomputed each load, so it
tracks every email sync. The open/CTR numbers are 100% real; only the *assignment*
is heuristic. To make the assignment authoritative, add a `theme` column to the
email sheet + map it in `sync-email-campaigns`; the classifier then becomes the
fallback. (Original analysis kept below for reference.)

### GAP 1 (original) - Email "Themes" (Leaderboard + Email)

**What it is:** A breakdown of email performance grouped by subject-line *theme*
(e.g. "Urgency", "Scarcity", "Social proof", "Lifestyle"), and a per-subject-line
theme badge.

**Why there's no source:** `email_campaigns` stores `subject_line`, `open_rate`,
`ctr`, `ctor`, `audience_segment`, etc. - but **no theme/category column**.
Nothing in the synced sheet classifies a subject line into a theme.

**To make it dynamic, you'd need ONE of:**
1. **A `theme` column in the email sheet** - the marketing team tags each
   campaign's theme in the Google Sheet; the sync maps it into
   `email_campaigns.theme`. Simplest, fully manual.
2. **Auto-classification** - a job (or an LLM call) that reads each
   `subject_line` and assigns a theme, writing it to `email_campaigns.theme`.
   Then aggregate `avg(open_rate)/avg(ctr) GROUP BY theme`.

**Current handling:** the email "Themes" tab is omitted from the leaderboard (so
no fake data is shown). Re-enable it once a `theme` source exists.

---

## GAP 2 - The Tracking tab (`TrackingDashboardView`) - partly resolved

**Now LIVE (per client, via `/api/v1/clients/[id]/tracking`):**
- **ROAS banner** ← `ads_roi` latest month (revenue/spend/ROAS/bookings).
- **CAPI Events** ← `pms_bookings.capi_status` (Purchase events sent + skip
  reasons + daily trend). Only server-side *Purchase* is generated, so the old
  multi-stage funnel (Search/ViewContent/AddToCart) is gone - that upper funnel
  would still need web-side event capture (GAP 2b/2c).
- **Booking Channels** ← `pms_bookings.platform`, normalized (Airbnb/VRBO/
  Booking.com/Direct/…) → bookings + revenue. (A booking-channel view; NOT
  web-UTM - those need web analytics, GAP 2b.)

**Still sample (clearly labeled in-app with a banner):** the panels below have
no data source yet. Each needs its own pipeline.

### 2a. CAPI Events - RESOLVED (Purchase events only)
Done - the daily Purchase-event count + sent/skipped breakdown is read live from
`pms_bookings.capi_status`. Upper-funnel CAPI events (PageView/ViewContent/
AddToCart) are NOT sent by this platform, so they're not shown; capturing them
would require web-side pixel events (overlaps GAP 2b/2c).

### 2b. UTM Sources / channels
- **Shows:** sessions & conversions broken down by UTM source/medium/campaign.
- **Why no source:** UTM parameters are only knowable on the *website* at visit
  time. The platform never ingests web-analytics/UTM data.
- **To make dynamic:** capture UTMs via GA4 / a tracking pixel / the booking
  funnel, land them in a `web_sessions` (or `utm_events`) table on a sync, then
  aggregate.

### 2c. Customer Journey (funnel stages)
- **Shows:** visitors → engaged → leads → bookings funnel counts.
- **Why no source:** requires per-session funnel-stage tracking; not captured.
- **To make dynamic:** needs session/event analytics (GA4 funnel export or a
  first-party event store) synced into a table.

### 2d. Cart / Booking Abandonment
- **Shows:** started-but-not-completed bookings and abandonment rate.
- **Why no source:** PMS sync stores *completed* bookings only
  (`pms_bookings`); abandoned/in-progress checkouts aren't captured.
- **To make dynamic:** the booking engine would need to emit abandonment events
  (started checkout, step reached, abandoned) into a table.

### 2e. Promo Codes
- **Shows:** promo-code redemptions, discount totals, revenue per code.
- **Why no source:** no promo/discount data is synced. `pms_bookings` has
  `total_revenue` but no promo-code attribution.
- **To make dynamic:** promo redemptions would need to come from the PMS/booking
  source (a promo field on bookings, or a separate promo-redemptions sheet).

### 2f. Surveys (guest satisfaction)
- **Shows:** survey response counts, NPS/CSAT scores, sentiment.
- **Why no source:** no survey tool is integrated; no responses are stored.
- **To make dynamic:** integrate a survey provider (or a survey-responses sheet)
  and sync responses into a table.

**Recommended order to tackle Tracking:** (1) CAPI events - closest to existing
data; (2) Promo codes - if the PMS exposes promo fields; (3) UTM/Journey/
Abandonment/Surveys - each needs a new external data source first.

---

## GAP 3 - PMS dynamic-pricing *suggestions* (heuristic multipliers)

**What it is:** The PMS Pricing tool shows *suggested* prices and an "Est. Listed
Price", computed from hardcoded multipliers, not synced data:
- `PMSDashboardView.tsx:553` - **Est. Listed Price = ADR × 1.08** (an 8% markup).
- `PMSDashboardView.tsx:966` - the 14-night pricing strip applies **× 0.88**
  (gap-night discount) and **× 1.18** (weekend premium) to the base price.
- `PMSDashboardView.tsx:662` - stay-length midpoints `[1, 2, 3.5, 6, 9]` used only
  as a fallback when `avgNights` is missing.

**Why it's not "dynamic":** these are **pricing-algorithm assumptions**, not
numbers that live in any sheet/PMS table. The real inputs (ADR, base price,
occupancy) ARE live; the multipliers are the heuristic on top.

**Left as-is on purpose:** this is the Pricing tool's core function - changing
the multipliers would change the product's behavior, which is out of scope
("core functionality should never change"). To make them data-driven you'd add
a `pricing_rules` table (per-tenant markup %, weekend premium, gap discount) and
read multipliers from it. Until then they stay as sensible defaults.

---

## Intentionally left as constants (not gaps)

These are **business-logic / display config**, not fake data, so they were left
hardcoded by design:
- Occupancy band thresholds (40 / 60 / 90 %) and their color classes - Pricing.
- 30 / 60 / 90-day and rolling-12-month windows - Pricing/PMS/Campaigns.
- Chart geometry, funnel proportions, growth-plausibility ceiling (500%),
  K-formatting cutoffs, top-N display limits - all dashboards.

If you ever want any of these client-configurable, they'd move to a per-tenant
`settings`/`config` table.

---

## How "auto-update on sync" works (for the dynamic items)

Every wired number reads directly from a synced table (`ads_roi`,
`email_campaigns`, `monthly_performance`, `performance_metrics`,
`pms_bookings`). The dashboards fetch on load with no caching, so when an
admin sync (`/admin/sync-ads-roi`, `/admin/sync-email-campaigns`,
`/admin/sync-performance`) or the PMS cron writes new rows, the next dashboard
load reflects them automatically. No extra wiring needed - just keep new
metrics flowing into these tables (or add columns + map them in the sync).
