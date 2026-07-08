CREATE TABLE IF NOT EXISTS public.ai_knowledge_documents (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text,
  google_drive_id  text,
  google_doc_url   text,
  mime_type        text,
  last_modified_at timestamptz,
  status           text,
  error_msg        text,
  metadata         jsonb,
  created_at       timestamptz DEFAULT now(),
  updated_at       timestamptz DEFAULT now()
);
