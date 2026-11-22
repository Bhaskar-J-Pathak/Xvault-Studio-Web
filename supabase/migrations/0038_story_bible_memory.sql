-- Story Bible freshness metadata and a bounded, ownership-checked retrieval RPC.
ALTER TABLE chapters
  ADD COLUMN IF NOT EXISTS summary_source_hash TEXT,
  ADD COLUMN IF NOT EXISTS summary_word_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS summary_updated_at TIMESTAMPTZ;

UPDATE chapters
SET summary_word_count = word_count,
    summary_updated_at = COALESCE(summary_updated_at, updated_at)
WHERE summary IS NOT NULL AND btrim(summary) <> '' AND summary_word_count = 0;

ALTER TABLE story_bibles
  ADD COLUMN IF NOT EXISTS synopsis_source_hash TEXT;

CREATE INDEX IF NOT EXISTS story_chunks_project_chapter_idx
  ON story_chunks(project_id, chapter_id);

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
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT sc.id, sc.chapter_id, ch.title, ch.position, sc.content, sc.chunk_index,
    1 - (sc.embedding <=> p_embedding) AS similarity
  FROM story_chunks sc
  JOIN chapters ch ON ch.id = sc.chapter_id
  JOIN projects p ON p.id = sc.project_id
  WHERE sc.project_id = p_project_id
    AND p.user_id = auth.uid()
    AND sc.embedding IS NOT NULL
    AND (p_exclude_chapter_id IS NULL OR sc.chapter_id <> p_exclude_chapter_id)
  ORDER BY sc.embedding <=> p_embedding
  LIMIT LEAST(GREATEST(p_limit, 1), 8);
$$;

REVOKE ALL ON FUNCTION search_story_memory(UUID, VECTOR, INTEGER, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_story_memory(UUID, VECTOR, INTEGER, UUID) TO authenticated;
