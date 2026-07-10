# HiddenGem AI Platform — Final Pre-Launch Audit
**Launch: Monday** · Scope: 3 routes, 40 components · Findings verified against source (file:line)

---

## 1. Executive Summary

**Verdict: SHIP with fixes — conditional GO.** The app is functionally launch-ready, but two issues will materially hurt the launch-day client experience and both are cheap relative to their impact. There are no correctness/data blockers here; every blocker is performance or accessibility and every one has a low-risk fix that fits before Monday.

The 3–5 things that matter most:

1. **The home route (`/`) ships ~1.1 MB of First Load JS** because `ChatInterface` statically imports 9 heavy dashboards most users never open. This is the single highest-impact fix — code-splitting drops it toward the ~515 KB baseline (>400 KB saved).
2. **Client dashboard KPI labels are `text-slate-400` (#94a3b8, ~2.5:1)** — fails WCAG AA on the exact surface clients open first. A scoped `slate-400 → slate-500` sweep fixes it.
3. **Every input triggers iOS Safari zoom-on-focus** (all fields <16px). One global CSS rule fixes all 75 fields — the best effort-to-impact fix in the whole audit.
4. **Client-facing spend/revenue/ROAS data renders at 13px** with 10px/9px low-contrast labels — the headline numbers sit below the legibility floor on mobile.
5. Several status/warning colors (green pills, amber warnings, red errors) fail AA — all fixable with token-level darkening, mostly non-blocking.

Recommended Monday cut line: do the **2 blockers + the 3 quick wins** (all small/trivial). Everything else is same-week or post-launch.

---

## 2. 🚨 LAUNCH BLOCKERS (must-fix before Monday)

### B1 — Home route ships ~1.1 MB First Load JS (9 heavy views statically imported)
- **Where:** `src/components/chat/ChatInterface.tsx:11–19`
- **Evidence:** Statically imports `SettingsModal`, `PerformanceDashboardView`, `EmailPerformanceDashboardView`, `KnowledgeBaseView`, `PricingToolView`, `CampaignsDashboardView`, `PMSDashboardView`, `LeaderboardView`, `TrackingDashboardView`. All render only conditionally (ternary chain lines 618–633); default view is chat. No `next/dynamic` in the file. Measured `/` First Load = **1,117,660 B** vs `/_not-found` baseline 515,037 B. (apexcharts is already correctly deferred — not the culprit.)
- **Impact:** Every client downloads ~1.1 MB (~350 KB gzip) to reach the chat view — the most common action — roughly half of it dashboards they never open. Seconds of parse+execute on mobile/slow links.
- **Fix:** Convert the 9 imports to `next/dynamic(() => import(...), { ssr:false, loading: () => <Spinner/> })` so each is an on-demand chunk. Targets >400 KB saved on the launch surface.
- **Effort:** Medium (well-contained, mechanical).

### B2 — Client dashboard KPI/metric labels use `text-slate-400` — ~2.5:1, fails AA
- **Where:** `src/components/performance/PerformanceDashboardView.tsx:785` (+ :819/826/833/963/965/973); `EmailPerformanceDashboardView.tsx:354/453/518/527`; `PricingToolView.tsx:334/339`; `CampaignsDashboardView.tsx:1240/1385/1425`
- **Evidence:** `text-slate-400` = #94a3b8 (= `--muted-soft`) on `bg-white` Surface cards (confirmed `PerformanceDashboardView.tsx:120`). ~2.5:1 on white, worse on the #f4f7fd page bg — far below the 4.5:1 AA minimum. These 10–13px labels name every KPI on the primary launch surface.
- **Impact:** Low-vision users and anyone on a bright screen can't read what each number represents, across all four client-facing dashboards.
- **Fix:** Scoped find/replace `text-slate-400 → text-slate-500` (#64748b = `--muted`, ~4.76:1) for informational labels in the four dashboard components. (See Quick Win Q2 — this doubles as the sweep.)
- **Effort:** Small.

---

## 3. Should-fix (this week)

| ID | Finding | Where | Sev | Effort |
|----|---------|-------|-----|--------|
| S1 | **All inputs/textareas <16px → iOS zoom-on-focus** on every field (6 shared field consts at 13px + 4 chat composers 12.5–14.5px; no input font rule in globals.css) | `SettingsModal.tsx:186`, `ClientSettingsPanel.tsx:41`, `ChatInput.tsx:162`, +72 more | High | Small → **see Q1 (one rule fixes all 75)** |
| S2 | **Client-facing spend/revenue/ROAS data + copy at 13px** (below 14px floor) | `CampaignsDashboardView.tsx:1265–1266`, `:253`, `:1047`; `PerformanceDashboardView.tsx:738` | High | Medium |
| S3 | **Green status pills** `text-[#30d158]` on 0.12 green tint ~1.9:1 — carries connection/sync meaning | `ClientSettingsPanel.tsx:49/572/752/1102/1690/1750/1792` | High | Small |
| S4 | **Orange/blue "% of total" badges** `#ff9f0a` ~1.9:1 / `#2997ff` ~2.8:1 on tint — informational data | `PerformanceDashboardView.tsx:826/829` (+ recurrences) | High | Small |
| S5 | **/agents (773 KB) & /admin (593 KB) exceed budget** — all tab panels' code inline in one file, ships regardless of active tab | `ApiAdminView.tsx:843` (1116 LOC) | High | Medium |
| S6 | **10px slate-400 table headers & chart axis labels** — tiny + low-contrast double hit | `CampaignsDashboardView.tsx:1240/1385/1425` | Medium | Medium |
| S7 | **9px text** below any legibility floor (AM/MA labels, client micro-label) | `ConversationSidebar.tsx:160/171`, `CampaignsDashboardView.tsx:1964` | Medium | Trivial → **see Q3** |
| S8 | **Placeholder `text-slate-400`** ~2.5:1, also inconsistent (elsewhere slate-500) | `ClientSettingsPanel.tsx:182/1566`, `SettingsModal.tsx:705` | Medium | Trivial |
| S9 | **Amber-500 warning text** #f59e0b ~2.15:1 — a caution the user must read | `ClientSettingsPanel.tsx:91` (+ ~:1216) | Medium | Trivial |
| S10 | **Red-500 inline errors** #ef4444 ~3.76:1 — high-stakes failure messages; inconsistent with #dc2626 used in Campaigns | `ClientSettingsPanel.tsx:1140/:969` | Medium | Trivial |
| S11 | **5 full-payload fetches per client switch** reduced to booleans just for tab visibility | `ChatInterface.tsx:191/207/224` | Medium | Medium |

---

## 4. Nice-to-have (post-launch)

| ID | Finding | Where | Sev |
|----|---------|-------|-----|
| N1 | AI answer tables/code at 12–13px vs 14px prose | `MessageBubble.tsx:32/38/49` | Low |
| N2 | ROAS values green-600/yellow-600 ~3.3–3.4:1 fail AA; color is sole tier signal (add non-color affordance) | `CampaignsDashboardView.tsx:1913/1960` | Low |
| N3 | `text-slate-300` "no data" em-dash cells 1.48:1 (indistinguishable from a glitch) → use slate-400 | `CampaignsDashboardView.tsx:1259/1264` | Low |
| N4 | Unvirtualized CAPI pending-booking list — fine today, jank risk only at hundreds+ rows/tenant | `ApiAdminView.tsx:391` | Low (watch) |

---

## 5. Quick Wins (global one-shot fixes, outsized impact)

### Q1 — Kill iOS zoom-on-focus for all 75 fields (one CSS rule) — resolves S1
Add to `src/app/globals.css` (confirmed no conflicting input font rule exists):
```css
@media (pointer: coarse) {
  input, textarea, select { font-size: 16px; }
}
```
Fixes the main chat box, client-switcher search, and every Settings/PMS/Ops field at once without editing any component constant. **Trivial, high impact.**

### Q2 — `slate-400 → slate-500` sweep on the four dashboards — resolves B2 + S6
Scoped find/replace `text-slate-400` → `text-slate-500` in `PerformanceDashboardView.tsx`, `EmailPerformanceDashboardView.tsx`, `PricingToolView.tsx`, `CampaignsDashboardView.tsx` for informational labels. Takes KPI labels from ~2.5:1 to ~4.76:1 (AA pass). For the 10px headers/axis labels (`CampaignsDashboardView.tsx:1240/1385/1425`) also bump to `text-[12px]`.

### Q3 — Raise all 9px text to 11px — resolves S7
Four sites: `ConversationSidebar.tsx:160`, `:171`, `CampaignsDashboardView.tsx:1964`, `PricingToolView.tsx:514`. Change `text-[9px]` → `text-[11px]` (heatmap marker `:514` → `text-[10px]`). **Trivial.**

### Q4 — Status/warning color token darkening (batch) — resolves S3/S4/S9/S10
One find/replace pass, background tints untouched:
- `text-[#30d158]` → `text-[#15803d]` (green-700) where used as pill/label text
- `text-[#ff9f0a]` → `text-[#b45309]` (amber-700); `text-[#2997ff]` → `text-[#1d4ed8]`
- `text-amber-500` → `text-amber-700` (warning text)
- `text-red-500` → `text-red-600` (#dc2626, matching `CampaignsDashboardView.tsx:1913`)

### Q5 — Promote client-facing data cells 13px → 14px — resolves S2
`CampaignsDashboardView.tsx:1265–1266` (spend/revenue/ROAS) + copy at `:253/:1047`, and `PerformanceDashboardView.tsx:738` row labels. Keep 13px only for chrome (pills/buttons).

---

## 6. By Dimension

| Dimension | Blocker | High | Medium | Low | Total |
|-----------|:-------:|:----:|:------:|:---:|:-----:|
| Speed | 1 | 1 | 1 | 1 | 4 |
| Font-size | 0 | 2 | 2 | 1 | 5 |
| Contrast | 1 | 3 | 3 | 2 | 9 |
| Responsive | 0 | 0 | 0 | 0 | 0* |
| Mobile-friendly | 0 | 0 | 0 | 0 | 0* |
| **Total** | **2** | **6** | **6** | **4** | **18** |

\* Responsive and mobile-friendly returned no substantive findings (the two placeholder entries in the input were a connectivity test and a dummy record — excluded). Note that the highest-impact *mobile* problems surface under font-size/contrast: iOS zoom-on-focus (S1/Q1) and sub-14px data (S2/Q5) are effectively the mobile-friendliness blockers, already captured above.

---

**Bottom line:** Ship Monday after B1, B2, and Quick Wins Q1–Q3 (all small/trivial except B1's medium code-split). That clears both blockers and the highest-severity mobile/accessibility issues in roughly a half-day of work. Q4/Q5 and the S-list are safe to land same-week; the N-list is post-launch.
---

## 7. Responsive Layout — RE-AUDITED (original workflow agent glitched → returned a test stub)

**Verdict: launch-ready for core surfaces.** The app shell + Campaigns/Admin/Performance/Email/PMS dashboards + Settings + Agents genuinely handle 375–430px (grids collapse via `grid-cols-1 sm:… lg:…`, wide tables sit inside `overflow-x-auto`, drawer nav, popovers `max-w-[calc(100vw-2rem)]`, charts `width="100%"`). Shell root is `overflow-hidden` + content pane `overflow-y-auto`, so nothing forces **body** horizontal scroll — broken views clip within their pane, not the whole page.

| ID | Finding | Where | Sev | Fix |
|----|---------|-------|-----|-----|
| R1 | **TrackingDashboardView** has zero breakpoints — fixed `repeat(4,1fr)` KPI grids, non-wrapping ROAS banner/funnel flex rows → clips & overflows at 375px. Gated to `slug === "flohom"`. | `TrackingDashboardView.tsx:191/216/233/242/461` | High (if flohom launches Mon) | `repeat(auto-fit,minmax(150px,1fr))`; `flexWrap:wrap`; funnel `overflowX:auto` |
| R2 | **LeaderboardView** fixed inline grids (`repeat(5,1fr)`, `repeat(3,1fr)`, `gap:60`) clip on mobile. Reachable by everyone via header button. Hero itself is responsive. | `LeaderboardView.tsx:520/578/894/1018` | Medium | `auto-fit minmax(120px,1fr)`, collapse split <700px, or hide on small screens |
| R3 | **Campaign list blank on tablet 768–1023px** — desktop table `hidden lg:block`, mobile cards `md:hidden`; neither shows in the gap. | `CampaignsDashboardView.tsx:1873/1927` | Medium (iPad portrait) | change cards `md:hidden` → `lg:hidden` |
| R4 | Email table subject column squeezed at exactly 640px (375px users get card fallback, so cosmetic). | `EmailPerformanceDashboardView.tsx:481/535` | Low | shrink fixed cols or `md:grid` |

**Net:** ship the core. Before Monday: fix R3 (1-line), and R1 if flohom is a launch client; hide/patch R2. R1/R2 are self-contained and don't threaten the rest of the app.
