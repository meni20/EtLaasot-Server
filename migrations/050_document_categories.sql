ALTER TABLE public.association_documents
  ADD COLUMN category text NOT NULL DEFAULT 'forms-and-procedures',
  ADD COLUMN branch_id text REFERENCES public.branch(id) ON DELETE RESTRICT;
ALTER TABLE public.association_documents ADD CONSTRAINT association_document_scope CHECK (
  (category IN ('forms-and-procedures','annual-activity-rates') AND branch_id IS NULL)
  OR (category IN ('price-quotes','publication-materials') AND branch_id IS NOT NULL)
);
CREATE INDEX association_documents_scope_idx ON public.association_documents(category, branch_id, updated_at DESC);
-- Repair only legacy Latin-1 strings whose bytes decode to Hebrew UTF-8.
DO $repair$
DECLARE doc record; decoded text;
BEGIN
  FOR doc IN SELECT id,name FROM public.association_documents LOOP
    BEGIN
      decoded := convert_from(convert_to(doc.name, 'LATIN1'), 'UTF8');
      IF decoded ~ '[א-ת]' AND decoded <> doc.name THEN
        UPDATE public.association_documents SET name=decoded WHERE id=doc.id;
      END IF;
    EXCEPTION WHEN character_not_in_repertoire OR untranslatable_character THEN
      CONTINUE;
    END;
  END LOOP;
END $repair$;
