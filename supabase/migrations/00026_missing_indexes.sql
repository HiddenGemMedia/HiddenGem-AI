-- tenants.agency_id: used in every RLS policy check (full table scan without index)
CREATE INDEX IF NOT EXISTS tenants_agency_id_idx ON tenants(agency_id);

-- pms_reviews.property_id: FK column used in cascade deletes and joins
CREATE INDEX IF NOT EXISTS pms_reviews_property_id_idx ON pms_reviews(property_id);

-- meta_ad_insights.campaign_id: used in AI context assembler queries
CREATE INDEX IF NOT EXISTS meta_insights_campaign_id_idx ON meta_ad_insights(campaign_id)
  WHERE campaign_id IS NOT NULL;

-- knowledge_chunks.document_id: used in cascade deletes
CREATE INDEX IF NOT EXISTS knowledge_chunks_document_id_idx ON knowledge_chunks(document_id);
