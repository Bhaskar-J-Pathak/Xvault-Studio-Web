-- Filter chronology BEFORE ranking/limiting so future chapters cannot displace
-- useful earlier passages. Keep the existing RPC for older application versions.
CREATE OR REPLACE FUNCTION public.search_story_memory_before(
  p_project_id UUID,
  p_embedding VECTOR(768),
  p_limit INTEGER DEFAULT 6,
  p_exclude_chapter_id UUID DEFAULT NULL,
  p_before_position INTEGER DEFAULT NULL
)
RETURNS TABLE (
  id UUID, chapter_id UUID, chapter_title TEXT, chapter_position INTEGER,
  content TEXT, chunk_index INTEGER, similarity FLOAT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH eligible AS MATERIALIZED (
    SELECT sc.id, sc.chapter_id, ch.title, ch.position, sc.content, sc.chunk_index, sc.embedding
    FROM story_chunks sc
    JOIN chapters ch ON ch.id = sc.chapter_id AND ch.project_id = sc.project_id
    JOIN projects p ON p.id = sc.project_id
    WHERE sc.project_id = p_project_id
      AND p.user_id = auth.uid()
      AND sc.embedding IS NOT NULL
      AND p_before_position IS NOT NULL AND ch.position < p_before_position
      AND (p_exclude_chapter_id IS NULL OR sc.chapter_id <> p_exclude_chapter_id)
  )
  SELECT e.id, e.chapter_id, e.title, e.position, e.content, e.chunk_index,
    1 - (e.embedding <=> p_embedding) AS similarity
  FROM eligible e
  ORDER BY e.embedding <=> p_embedding
  LIMIT LEAST(GREATEST(p_limit, 1), 8);
$$;
REVOKE ALL ON FUNCTION public.search_story_memory_before(UUID, VECTOR, INTEGER, UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_story_memory_before(UUID, VECTOR, INTEGER, UUID, INTEGER) TO authenticated;
