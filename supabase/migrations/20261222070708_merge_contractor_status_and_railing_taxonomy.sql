-- Contractor lifecycle status has no remaining product meaning. Remove it
-- from persisted contractor profiles and use the firm name as the display name
-- whenever the person's name is unavailable.
--
-- Staircase Railing was a duplicate top-level category. Preserve all of its
-- subcategory/work-type ids and historical links while reassigning them to the
-- canonical Railing Work category.

CREATE OR REPLACE FUNCTION pg_temp.uc_replace_jsonb_string(
  input_value jsonb,
  source_value text,
  replacement_value text
) RETURNS jsonb
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
  SELECT CASE pg_catalog.jsonb_typeof(input_value)
    WHEN 'string' THEN CASE
      WHEN input_value = pg_catalog.to_jsonb(source_value) THEN pg_catalog.to_jsonb(replacement_value)
      ELSE input_value
    END
    WHEN 'array' THEN (
      SELECT coalesce(
        pg_catalog.jsonb_agg(pg_temp.uc_replace_jsonb_string(value, source_value, replacement_value) ORDER BY ordinal),
        '[]'::jsonb
      )
      FROM pg_catalog.jsonb_array_elements(input_value) WITH ORDINALITY AS item(value, ordinal)
    )
    WHEN 'object' THEN (
      SELECT coalesce(
        pg_catalog.jsonb_object_agg(key, pg_temp.uc_replace_jsonb_string(value, source_value, replacement_value)),
        '{}'::jsonb
      )
      FROM pg_catalog.jsonb_each(input_value)
    )
    ELSE input_value
  END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.uc_dedupe_jsonb_array(input_value jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(value ORDER BY first_ordinal), '[]'::jsonb)
  FROM (
    SELECT value, pg_catalog.min(ordinal) AS first_ordinal
    FROM pg_catalog.jsonb_array_elements(input_value) WITH ORDINALITY AS item(value, ordinal)
    GROUP BY value
  ) deduplicated;
$$;

CREATE OR REPLACE FUNCTION pg_temp.uc_normalize_contractor_profile(input_value jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  normalized jsonb := input_value - 'status';
  display_name text;
BEGIN
  display_name := coalesce(
    nullif(pg_catalog.btrim(normalized ->> 'name'), ''),
    nullif(pg_catalog.btrim(normalized ->> 'legal_name'), ''),
    'Unnamed contractor'
  );
  normalized := pg_catalog.jsonb_set(normalized, '{name}', pg_catalog.to_jsonb(display_name), true);
  IF pg_catalog.jsonb_typeof(normalized -> 'categories') = 'array' THEN
    normalized := pg_catalog.jsonb_set(
      normalized,
      '{categories}',
      pg_temp.uc_dedupe_jsonb_array(normalized -> 'categories'),
      true
    );
  END IF;
  RETURN normalized;
END;
$$;

CREATE TEMP TABLE uc_railing_merge_workspaces ON COMMIT DROP AS
SELECT workspace_id
FROM public.entity_work_definitions
WHERE collection = 'master.workCategories' AND id = 'sr';

-- Older or partially seeded workspaces may have only the duplicate category.
INSERT INTO public.entity_work_definitions (
  collection, id, workspace_id, revision, updated_at, updated_by, data
)
SELECT
  'master.workCategories',
  'rw',
  source.workspace_id,
  source.revision + 1,
  pg_catalog.now(),
  source.updated_by,
  source.data || pg_catalog.jsonb_build_object(
    'id', 'rw',
    'name', 'Railing Work',
    'updated_at', pg_catalog.now()
  )
FROM public.entity_work_definitions source
WHERE source.collection = 'master.workCategories'
  AND source.id = 'sr'
  AND NOT EXISTS (
    SELECT 1
    FROM public.entity_work_definitions target
    WHERE target.collection = 'master.workCategories'
      AND target.id = 'rw'
      AND target.workspace_id = source.workspace_id
  )
ON CONFLICT (collection, id) DO NOTHING;

-- Replace exact category ids and the exact duplicate category label across all
-- persisted entity JSON. The source category row is excluded until references
-- have moved so the history guard can validate the final state.
DO $$
DECLARE
  candidate record;
BEGIN
  FOR candidate IN
    SELECT c.oid::regclass AS table_ref
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND pg_catalog.starts_with(c.relname, 'entity_')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'data' AND NOT a.attisdropped)
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped)
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'revision' AND NOT a.attisdropped)
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'updated_at' AND NOT a.attisdropped)
  LOOP
    EXECUTE pg_catalog.format(
      'UPDATE %s
       SET data = pg_temp.uc_replace_jsonb_string(
         pg_temp.uc_replace_jsonb_string(data, $1, $2), $3, $4
       ), revision = revision + 1, updated_at = pg_catalog.now()
       WHERE workspace_id IN (SELECT workspace_id FROM pg_temp.uc_railing_merge_workspaces)
         AND (pg_catalog.jsonb_path_exists(data, ''$.** ? (@ == $target)'', pg_catalog.jsonb_build_object(''target'', pg_catalog.to_jsonb($1::text)))
           OR pg_catalog.jsonb_path_exists(data, ''$.** ? (@ == $target)'', pg_catalog.jsonb_build_object(''target'', pg_catalog.to_jsonb($3::text))))
         %s',
      candidate.table_ref,
      CASE WHEN candidate.table_ref = 'public.entity_work_definitions'::regclass
        THEN 'AND NOT (collection = ''master.workCategories'' AND id = ''sr'')'
        ELSE ''
      END
    ) USING 'sr', 'rw', 'Staircase Railing', 'Railing Work';
  END LOOP;
END;
$$;

UPDATE public.entity_work_definitions
SET data = pg_catalog.jsonb_set(
      data,
      '{category_ids}',
      pg_temp.uc_dedupe_jsonb_array(data -> 'category_ids'),
      true
    ),
    revision = revision + 1,
    updated_at = pg_catalog.now()
WHERE collection = 'master.workSubcategories'
  AND workspace_id IN (SELECT workspace_id FROM pg_temp.uc_railing_merge_workspaces)
  AND pg_catalog.jsonb_typeof(data -> 'category_ids') = 'array'
  AND data -> 'category_ids' IS DISTINCT FROM pg_temp.uc_dedupe_jsonb_array(data -> 'category_ids');

UPDATE public.entity_master_contractors
SET data = pg_temp.uc_normalize_contractor_profile(data),
    revision = revision + 1,
    updated_at = pg_catalog.now()
WHERE data ? 'status'
   OR nullif(pg_catalog.btrim(data ->> 'name'), '') IS NULL
   OR (
     pg_catalog.jsonb_typeof(data -> 'categories') = 'array'
     AND data -> 'categories' IS DISTINCT FROM pg_temp.uc_dedupe_jsonb_array(data -> 'categories')
   );

DELETE FROM public.entity_work_definitions
WHERE collection = 'master.workCategories'
  AND id = 'sr'
  AND workspace_id IN (SELECT workspace_id FROM pg_temp.uc_railing_merge_workspaces);

UPDATE public.entity_workspace_revision revision_state
SET revision = revision_state.revision + 1,
    updated_at = pg_catalog.now()
WHERE revision_state.workspace_id IN (SELECT workspace_id FROM pg_temp.uc_railing_merge_workspaces);
