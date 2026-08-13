# Mapping Review Required

Result of the "complete the data mapping for all pages" pass. Every client-facing
view was audited (view code + the API route it reads + the DB schema), and every
displayed value classified as: already-dynamic, display-config (intentional), newly
mapped, or **review required** (no confident DB source, listed below).

_Generated 2026-06-30. Companion to DYNAMIC_DATA_GAPS.md. Not committed - working doc._

---

## Summary

**11 views audited.** 8 confirmed **fully dynamic** (no action): Performance, Email,
Campaigns, PMS, Pricing, Pricing Tool, Account Manager, Account Assistance, Knowledge.

**Newly mapped to live data (2):**
- Leaderboard hero subtitle "Forty-two properties" -> `{clients.length || 42}` (live ranked-client count; same value the "Nominees" stat already used).
- Leaderboard social headline "Twenty-one million views." -> `{bigCountM}` (live `SOCIAL_TOTAL_VIEWS` from `monthly_performance.total_views`; same value the big counter below already shows).

**Review required (below):** each item has no confident source, or a mapping
decision only you can make. Nothing was guessed.

---

## Leaderboard

| # | Field | Location | Why it can't be mapped confidently |
|---|-------|----------|-------------------------------------|
| 1 | Reporting-period label "The Q2 2026 Ceremony" | `LeaderboardView.tsx:776` | No quarter field exists. The only date source is `ads_roi.month` (month-granular). A hardcoded "Q2 2026" goes stale when data rolls forward. **Decide:** (a) drop the quarter framing and derive a label from the latest month, or (b) add a per-tenant reporting-period / quarter setting. |
| 2 | Big-counter caption "total portfolio views · Q2 2026" | `LeaderboardView.tsx:996` | Same hardcoded-quarter issue as #1. |
| 3 | Subject-line theme badge (Urgency / Scarcity / Offer …) | `LeaderboardView.tsx:951` | `email_campaigns` has **no `theme` column**. The theme is produced at runtime by a keyword classifier (`src/lib/email/themes.ts`), not synced data (GAP 1). **Fix:** add a `theme` column to the email sheet + map it in `sync-email-campaigns`; the classifier becomes the fallback. |
| 4 | "Themes" tab groupings (open% / CTR% / sends per theme) | `LeaderboardView.tsx:674` | The per-theme numbers are **real** (averaged from `email_campaigns`), but the grouping key - the theme - comes from the heuristic classifier, not the DB. Same fix as #3. |

---

## Tracking

> The Tracking tab already carries an in-app banner stating these panels are
> illustrative samples; they are documented in DYNAMIC_DATA_GAPS.md (GAP 2). Listed
> here per your request with page / field / reason.

| # | Field | Location | Why it can't be mapped confidently |
|---|-------|----------|-------------------------------------|
| 5 | **Avg Booking Value** KPI ($1,110) + "↑ +8% vs last mo" delta | `TrackingDashboardView.tsx:236` | **Maps to `ads_roi.avg_booking_value`, but the aggregation is ambiguous:** `ads_roi` has multiple rows per tenant-month (per `campaign_type` - 80 of 198 tenant-months have 2-3 rows), and `avg_booking_value` is an average, not additive. Blending is undefined (avg-of-avgs vs booking-weighted vs `total_revenue ÷ bookings`). The "+8%" delta needs the same method on the prior month. **Decide the aggregation method and I can wire the value + a real MoM delta.** |
| 6 | ToF Cost / Booking (18.2%), BoF Cost / Booking (11.4%) | `TrackingDashboardView.tsx:234-235` | `ads_roi.cost_per_booking` exists, but nothing maps `campaign_type` -> funnel stage (ToF vs BoF). No funnel-stage segmentation in the schema. |
| 7 | Abandon Cart Value ($18,240 / 82 carts) | `:237` and `abandonData :30-37` | Abandoned/in-progress checkouts are not captured; `pms_bookings` stores completed stays only (GAP 2d). |
| 8 | Customer Journey paths (`journeyData`) | `:23-28` (rendered 338-351) | Needs per-session first-touch -> booking analytics (GA4 / first-party event store); not ingested (GAP 2c). |
| 9 | Promo Codes (`promoData`) | `:39-44` (rendered 382-402) | No promo/discount data synced; no promo attribution on bookings (GAP 2e). |
| 10 | Email Matching (612 ad-touched / 34% / 208 booked) | `:410,415,418,423` | Needs an ad-exposure -> booking attribution join; nothing links ad touches to `client_contacts` / `pms_bookings`. |
| 11 | Branded Search volume series | `:436-437` | No Google Search Console integration; no query-volume table. |
| 12 | Post-Booking Survey (38 responses, channel split) | `:46-52,439` | No survey provider integrated; no responses stored (GAP 2f). |
| 13 | Retargeting Pool Size (3,840) | `:462` | Audience size not synced by this route. `meta_audiences.approximate_count` is a candidate, but "which audience = the website retargeting pool" is undefined. |
| 14 | BoF CPM ($8.40) | `:463` | `meta_ad_insights.cpm` exists, but no funnel-stage segmentation isolates bottom-funnel campaigns. |
| 15 | BoF ROAS (11.2x) | `:464` | `roas` columns exist, but no funnel-stage segmentation. |
| 16 | Pixel Match Rate (68%) | `:465` | Meta pixel/EMQ (match quality) is not synced; no column stores it. |
| 17 | Budget Allocation vs Spend (daily series) | `:476-481` | Daily budget-by-funnel-stage time series not captured; `meta_campaigns.daily_budget` is a single snapshot, not per-day history. |

---

## Not gaps (intentional - no action)

- **PMS pricing-suggestion multipliers** (x1.08 markup, x0.88 gap-night, x1.18 weekend) - pricing-algorithm assumptions, not data. The real inputs (ADR / base price / occupancy) are live. (GAP 3; leave as-is unless you want a `pricing_rules` table.)
- **Display config** across all dashboards: occupancy bands (40/60/90), time windows (30/60/90d, 12mo), chart geometry, top-N caps, K-formatting cutoffs, color classes. Business/display config, correctly hardcoded.

---

## Fastest wins if you want to close items

1. **#3/#4 (email themes):** add one `theme` column to the email Google Sheet + map it in `sync-email-campaigns`. Turns the heuristic into authoritative data.
2. **#5 (avg booking value):** just tell me the aggregation rule; ~15 min to wire the value + real MoM delta.
3. **#1/#2 (quarter label):** decide derive-from-month vs a reporting-period setting.
</content>
