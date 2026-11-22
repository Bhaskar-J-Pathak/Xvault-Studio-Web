-- At the current scale, exact search within one project is cheaper to maintain
-- than a global IVFFlat index. Remove duplicates first, then make chunk writes
-- idempotent so repeated indexing cannot grow duplicate rows or index bloat.

WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY chapter_id, chunk_index
           ORDER BY created_at DESC, id DESC
         ) AS duplicate_rank
  FROM story_chunks
)
DELETE FROM story_chunks
WHERE id IN (SELECT id FROM ranked WHERE duplicate_rank > 1);

CREATE UNIQUE INDEX IF NOT EXISTS story_chunks_chapter_chunk_key
  ON story_chunks(chapter_id, chunk_index);

DROP INDEX IF EXISTS story_chunks_embedding_idx;

CREATE OR REPLACE FUNCTION search_story_memory(
  p_project_id UUID,
  p_embedding VECTOR(768),
  p_limit INTEGER DEFAULT 4,
  p_exclude_chapter_id UUID DEFAULT NULL
)
RETURNS TABLE (
  id UUID, chapter_id UUID, chapter_title TEXT, chapter_position INTEGER,
  content TEXT, chunk_index INTEGER, similarity FLOAT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH project_chunks AS MATERIALIZED (
    SELECT sc.id, sc.chapter_id, sc.content, sc.chunk_index, sc.embedding
    FROM story_chunks sc
    JOIN projects p ON p.id = sc.project_id
    WHERE sc.project_id = p_project_id
      AND p.user_id = auth.uid()
      AND sc.embedding IS NOT NULL
      AND (p_exclude_chapter_id IS NULL OR sc.chapter_id <> p_exclude_chapter_id)
  )
  SELECT pc.id, pc.chapter_id, ch.title, ch.position, pc.content, pc.chunk_index,
         1 - (pc.embedding <=> p_embedding) AS similarity
  FROM project_chunks pc
  JOIN chapters ch ON ch.id = pc.chapter_id
  ORDER BY pc.embedding <=> p_embedding
  LIMIT LEAST(GREATEST(p_limit, 1), 8);
$$;

REVOKE ALL ON FUNCTION search_story_memory(UUID, VECTOR, INTEGER, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_story_memory(UUID, VECTOR, INTEGER, UUID) TO authenticated;

-- Keep the older RPC efficient and ownership checked for any clients still
-- using it during a rolling deployment.
CREATE OR REPLACE FUNCTION search_story_chunks(
  p_project_id UUID,
  p_embedding VECTOR(768),
  p_limit INTEGER DEFAULT 5,
  p_exclude_chapter_id UUID DEFAULT NULL
)
RETURNS TABLE (id UUID, chapter_id UUID, content TEXT, similarity FLOAT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH project_chunks AS MATERIALIZED (
    SELECT sc.id, sc.chapter_id, sc.content, sc.embedding
    FROM story_chunks sc
    JOIN projects p ON p.id = sc.project_id
    WHERE sc.project_id = p_project_id
      AND p.user_id = auth.uid()
      AND sc.embedding IS NOT NULL
      AND (p_exclude_chapter_id IS NULL OR sc.chapter_id <> p_exclude_chapter_id)
  )
  SELECT pc.id, pc.chapter_id, pc.content,
         1 - (pc.embedding <=> p_embedding) AS similarity
  FROM project_chunks pc
  ORDER BY pc.embedding <=> p_embedding
  LIMIT LEAST(GREATEST(p_limit, 1), 8);
$$;

REVOKE ALL ON FUNCTION search_story_chunks(UUID, VECTOR, INTEGER, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_story_chunks(UUID, VECTOR, INTEGER, UUID) TO authenticated;
