-- The production route that predates migration 0039 inserts replacement
-- chunks before deleting their old IDs. Keep rolling deployments compatible:
-- optimized clients reuse the row primary key, so this additional uniqueness
-- constraint is not required for in-place updates.
DROP INDEX IF EXISTS public.story_chunks_chapter_chunk_key;
