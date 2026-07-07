// Canonical campaign-type bucketing for the ROI pipeline. The ROI sheet (and
// the ads_roi table) group Meta campaigns into three channels; campaign names
// are the only reliable signal (objectives are too coarse). Same rules the
// generated ROI workbook uses - keep them in sync.
export type CampaignBucket = "new_leads" | "retargeting" | "followers";

const RETARGET_RE = /retarget|rmkt|remarket|dpa|catalog|warm/i;
const FOLLOWER_RE = /follower|page ?like|engagement|brand|awareness|social growth|video ?view/i;

export function bucketForCampaign(name: string | null | undefined): CampaignBucket {
  const n = name ?? "";
  if (RETARGET_RE.test(n)) return "retargeting";
  if (FOLLOWER_RE.test(n)) return "followers";
  return "new_leads";
}
