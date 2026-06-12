export interface Client {
  id: string; name: string; loc: string
  open: number; ctr: number; views: number; netNew: number
  rev: number; dp: number; o30: number; o60: number; o90: number
  col: string; score: number
}
export interface SubjectLine { t: string; open: number; ctr: number; theme: string }
export interface Theme { name: string; open: number; ctr: number; sends: number }

const RAW = [
  { id:'AM', name:'Apple Mountain Resort',   loc:'Blue Ridge, VA',          open:82, ctr:2.10, views:3261478, netNew:11090, rev:280000, dp:80, o30:80, o60:67, o90:47 },
  { id:'AR', name:'Asheville River Cabins',  loc:'Asheville, NC',           open:78, ctr:0.96, views:2800000, netNew:15303, rev:234705, dp:72, o30:77, o60:50, o90:42 },
  { id:'AW', name:'Away2PA',                 loc:'Pocono Mountains, PA',    open:75, ctr:1.46, views:3261478, netNew:8180,  rev:198000, dp:68, o30:60, o60:52, o90:37 },
  { id:'AF', name:'Awayframes',              loc:'Inner Harbor, Baltimore', open:74, ctr:1.20, views:1500000, netNew:3200,  rev:172000, dp:70, o30:57, o60:53, o90:50 },
  { id:'BM', name:'Big Moon Ranch',          loc:'Fredericksburg, TX',      open:72, ctr:3.46, views:1300000, netNew:2600,  rev:158000, dp:69, o30:57, o60:35, o90:27 },
  { id:'BP', name:'Blue Pine Lodge',         loc:'Lake Tahoe, CA',          open:70, ctr:0.95, views:1100000, netNew:2400,  rev:155000, dp:67, o30:47, o60:45, o90:44 },
  { id:'CH', name:'Coastline Haven',         loc:'Outer Banks, NC',         open:72, ctr:1.10, views:1200000, netNew:2100,  rev:145000, dp:65, o30:50, o60:33, o90:24 },
  { id:'DK', name:'Dockside Keys',           loc:'Key West, FL',            open:68, ctr:0.88, views:980000,  netNew:1800,  rev:132000, dp:60, o30:43, o60:28, o90:29 },
  { id:'EV', name:'Elevation Villas',        loc:'Park City, UT',           open:66, ctr:0.75, views:870000,  netNew:1500,  rev:120000, dp:58, o30:40, o60:33, o90:28 },
  { id:'FH', name:'FLOHOM 01',               loc:'Inner Harbor, Baltimore', open:66, ctr:0.72, views:750000,  netNew:1400,  rev:105000, dp:54, o30:53, o60:32, o90:21 },
  { id:'FL', name:'FLOHOM 08',               loc:'National Harbor, MD',     open:62, ctr:0.68, views:680000,  netNew:1300,  rev:98000,  dp:52, o30:47, o60:28, o90:21 },
  { id:'GR', name:'Greystone Retreat',       loc:'Catskills, NY',           open:60, ctr:0.60, views:620000,  netNew:1200,  rev:88000,  dp:50, o30:37, o60:37, o90:28 },
  { id:'HL', name:'Harborlight',             loc:'Annapolis, MD',           open:58, ctr:0.50, views:510000,  netNew:950,   rev:76000,  dp:47, o30:23, o60:23, o90:20 },
  { id:'IS', name:'Isola Stay',              loc:'Virginia Beach, VA',      open:56, ctr:0.45, views:480000,  netNew:900,   rev:72000,  dp:45, o30:20, o60:13, o90:13 },
  { id:'JL', name:'Juniper Lake House',      loc:'Tahoe City, CA',          open:55, ctr:0.42, views:420000,  netNew:820,   rev:64000,  dp:44, o30:50, o60:28, o90:28 },
  { id:'KH', name:'Kove House',              loc:'Jersey City, NJ',         open:52, ctr:0.38, views:380000,  netNew:700,   rev:55000,  dp:40, o30:20, o60:10, o90:7  },
  { id:'LH', name:'Lighthouse Loft',         loc:'North Myrtle Beach, SC',  open:46, ctr:0.35, views:350000,  netNew:600,   rev:48000,  dp:38, o30:27, o60:18, o90:12 },
]

const COLORS = ['#0071E3','#34C759','#FF9F0A','#BF5AF2','#FF375F','#30B0C7','#5856D6','#FF6482','#32ADE6','#66D4CF','#AC8E68','#A2845E','#8E8E93','#FF9500','#00C7BE','#B25BD0','#D70015']

function calcScore(c: typeof RAW[0]) {
  return Math.round(
    (c.open / 100 * 0.32 + Math.min(c.ctr / 3.5, 1) * 0.18 + Math.min(c.views / 3261478, 1) * 0.20 +
     Math.min(c.netNew / 15303, 1) * 0.10 + Math.min(c.rev / 280000, 1) * 0.15 + c.o30 / 100 * 0.05) * 100
  )
}

export const CLIENTS: Client[] = RAW
  .map((c, i) => ({ ...c, col: COLORS[i % COLORS.length], score: calcScore(c) }))
  .sort((a, b) => b.score - a.score)

export const MAX_SCORE = CLIENTS[0].score

export const SUBJECT_LINES: SubjectLine[] = [
  { t: 'Ever wondered what a "perfect" day looks like?', open: 81.6, ctr: 0.96, theme: 'General' },
  { t: 'This is what a real summer at FLOHOM looks like.', open: 80.9, ctr: 0.94, theme: 'Summer Escape' },
  { t: "This usually doesn't stay available…", open: 80.5, ctr: 0.55, theme: 'General' },
]

export const THEMES: Theme[] = [
  { name: 'Summer Escape',       open: 79.8, ctr: 0.98, sends: 2 },
  { name: 'Spring / New Season', open: 73.3, ctr: 1.46, sends: 1 },
  { name: 'Long Weekend',        open: 63.2, ctr: 1.26, sends: 1 },
]

export function fmt(n: number) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 1000) return Math.round(n / 1000) + 'K'
  return String(n)
}
export function fmtDollar(n: number) {
  return '$' + (n >= 1000 ? Math.round(n / 1000) + 'K' : String(n))
}
