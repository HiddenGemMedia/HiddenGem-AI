// Canonical campaign-type bucketing for the ROI pipeline. The ROI sheet (and
// the ads_roi table) group Meta campaigns into three channels; campaign names
// are the only reliable signal (objectives are too coarse). Same rules the
// generated ROI workbook uses - keep them in sync.
//
// Bucketing rules (in priority order):
//   retargeting  — name contains: retarget, rmkt, remarket, dpa, catalog, warm
//   followers    — name contains: follower, giveaway, discovery, page like, ig/instagram profile, social growth
//   new_leads    — name contains: new lead, lead gen, lead (standalone)
//   <custom>     — anything else uses a cleaned version of the campaign name (e.g. "Video Views")
export type CampaignBucket = "new_leads" | "retargeting" | "followers";

const RETARGET_RE = /retarget|rmkt|remarket|dpa|catalog|warm/i;
const FOLLOWER_RE = /follower|giveaway|discovery|page ?like|ig ?profile|instagram ?profile|social growth/i;
const LEADS_RE = /new.?lead|\blead.?gen\b|\blead\b/i;

// Returns one of the three canonical buckets, or a cleaned campaign label for
// campaigns that don't match any bucket (e.g. "Video Views").
export function bucketForCampaign(name: string | null | undefined): string {
  const n = name ?? "";
  if (RETARGET_RE.test(n)) return "retargeting";
  if (FOLLOWER_RE.test(n)) return "followers";
  if (LEADS_RE.test(n)) return "new_leads";
  // Strip date suffixes like " - 05/11/26" then use the cleaned name
  const cleaned = n.replace(/\s*[-–]\s*\d{2}\/\d{2}\/\d{2,4}\s*$/, "").trim();
  return cleaned || "other";
}

// Type guard for the three canonical buckets
export function isCanonicalBucket(b: string): b is CampaignBucket {
  return b === "new_leads" || b === "retargeting" || b === "followers";
}
