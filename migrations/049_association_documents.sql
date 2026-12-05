CREATE TABLE public.association_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  path text NOT NULL UNIQUE,
  mime text NOT NULL,
  size integer NOT NULL CHECK (size BETWEEN 1 AND 10485760),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.association_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.association_documents FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.association_documents TO etlaasot_app;
CREATE POLICY association_documents_server ON public.association_documents
  FOR ALL TO etlaasot_app USING (true) WITH CHECK (true);
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('association-documents-private', 'association-documents-private', false, 10485760,
  ARRAY['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/jpeg','image/png','image/webp','image/gif']);
-- Custom application JWTs are verified by Nest. Storage has no client access
-- policies for this bucket and is accessed only through the server service key.
CREATE POLICY association_objects_server_only ON storage.objects
  AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (bucket_id <> 'association-documents-private' OR current_user = 'service_role')
  WITH CHECK (bucket_id <> 'association-documents-private' OR current_user = 'service_role');
