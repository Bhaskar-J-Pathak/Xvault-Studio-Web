-- These indexes duplicate an existing unique or left-prefix index. Keeping
-- both makes every insert and update maintain two equivalent B-trees.

-- Covered by story_chunks_project_chapter_idx(project_id, chapter_id).
DROP INDEX IF EXISTS public.story_chunks_project_id_idx;

-- Covered by the UNIQUE constraint index on profiles(referral_code).
DROP INDEX IF EXISTS public.profiles_referral_code_idx;

-- Covered by the UNIQUE constraint index on shared_excerpts(token).
DROP INDEX IF EXISTS public.shared_excerpts_token_idx;

-- Covered by the UNIQUE constraint index on
-- story_pulse_observations(project_id, chapter_id, character_name).
DROP INDEX IF EXISTS public.story_pulse_project_chapter_idx;
