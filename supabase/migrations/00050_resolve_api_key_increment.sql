-- resolve_api_key never returned requests_count, so the JS-side read-modify-write
-- in validateApiKey always read undefined and wrote 0 + 1, capping every key's
-- usage counter at 1. Increment atomically in the same UPDATE instead (the JS
-- update block has been removed).
CREATE OR REPLACE FUNCTION resolve_api_key(p_key_hash TEXT)
RETURNS TABLE(tenant_id UUID, scopes TEXT[], rate_limit INTEGER, key_id UUID)
LANGUAGE plpgsql SECURITY DEFINER
AS $$
BEGIN
  RETURN QUERY
  UPDATE api_keys
  SET last_used_at = now(),
      requests_count = api_keys.requests_count + 1
  WHERE key_hash = p_key_hash
    AND is_active = true
    AND (expires_at IS NULL OR expires_at > now())
  RETURNING api_keys.tenant_id, api_keys.scopes, api_keys.rate_limit, api_keys.id;
END;
$$;
