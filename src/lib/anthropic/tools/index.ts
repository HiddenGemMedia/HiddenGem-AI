import { searchKnowledgeTool, executeSearchKnowledge } from "./search-knowledge";
import { getPmsDataTool, executeGetPmsData } from "./get-pms-data";
import { getMetaAdsTool, executeGetMetaAds } from "./get-meta-ads";
import { getPerformanceTool, executeGetPerformance } from "./get-performance";
import { getAudienceAssetsTool, executeGetAudienceAssets } from "./get-audience-assets";
import { saveMemoryTool, executeSaveMemory } from "./save-memory";
import { getGhlContactsTool, executeGetGhlContacts } from "./get-ghl-contacts";
import { getEmailPerformanceTool, executeGetEmailPerformance } from "./get-email-performance";
import { getPricingTool, executeGetPricing } from "./get-pricing";
import { getRevenueIntelligenceTool, executeGetRevenueIntelligence } from "./get-revenue-intelligence";
import { getCampaignRoiTool, executeGetCampaignRoi } from "./get-campaign-roi";
import { readBrainTool, executeReadBrain } from "./read-brain";
import { searchWebTool, executeSearchWeb } from "./search-web";

export const ALL_TOOLS = [
  searchKnowledgeTool,
  getPmsDataTool,
  getMetaAdsTool,
  getPerformanceTool,
  getCampaignRoiTool,
  getAudienceAssetsTool,
  getGhlContactsTool,
  getEmailPerformanceTool,
  getPricingTool,
  getRevenueIntelligenceTool,
  readBrainTool,
  searchWebTool,
  saveMemoryTool,
];

export async function executeTool(
  tenantId: string,
  name: string,
  input: Record<string, unknown>
): Promise<unknown> {
  switch (name) {
    case "search_knowledge_base":
      return executeSearchKnowledge(tenantId, input as Parameters<typeof executeSearchKnowledge>[1]);
    case "query_pms_data":
      return executeGetPmsData(tenantId, input as Parameters<typeof executeGetPmsData>[1]);
    case "query_meta_ads":
      return executeGetMetaAds(tenantId, input as Parameters<typeof executeGetMetaAds>[1]);
    case "get_performance_metrics":
      return executeGetPerformance(tenantId, input as Parameters<typeof executeGetPerformance>[1]);
    case "get_campaign_roi":
      return executeGetCampaignRoi(tenantId, input as Parameters<typeof executeGetCampaignRoi>[1]);
    case "get_audience_assets":
      return executeGetAudienceAssets(tenantId, input as Parameters<typeof executeGetAudienceAssets>[1]);
    case "query_ghl_contacts":
      return executeGetGhlContacts(tenantId, input as Parameters<typeof executeGetGhlContacts>[1]);
    case "get_email_performance":
      return executeGetEmailPerformance(tenantId, input as Parameters<typeof executeGetEmailPerformance>[1]);
    case "get_pricing_data":
      return executeGetPricing(tenantId, input as Parameters<typeof executeGetPricing>[1]);
    case "get_revenue_intelligence":
      return executeGetRevenueIntelligence(tenantId, input as Parameters<typeof executeGetRevenueIntelligence>[1]);
    case "save_memory":
      return executeSaveMemory(tenantId, input as Parameters<typeof executeSaveMemory>[1]);
    case "read_brain":
      return executeReadBrain(tenantId, input as Parameters<typeof executeReadBrain>[1]);
    case "search_web":
      return executeSearchWeb(tenantId, input as Parameters<typeof executeSearchWeb>[1]);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
