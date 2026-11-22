-- Atomic "one proactive message at a time" rule for the co-author.
--
-- Two check-ins that finish at the same moment could both see "no unanswered message"
-- and both post (seen in practice: two messages 1.8s apart). This function serialises
-- proactive posts per project with a transaction-scoped advisory lock, re-checks the
-- latest message inside the lock, and only inserts when the writer is not still owed a
-- reply. It returns the new row, or nothing when the co-author should stay quiet.
--
-- SECURITY INVOKER: row-level security still applies, so a user can only post into
-- their own projects.

CREATE OR REPLACE FUNCTION post_coauthor_proactive_message(
  p_project_id   UUID,
  p_content      TEXT,
  p_message_type TEXT
)
RETURNS TABLE (id UUID, created_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  last_role TEXT;
  last_type TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('coauthor_proactive:' || p_project_id::text));

  SELECT m.role, m.message_type
    INTO last_role, last_type
    FROM coauthor_messages m
   WHERE m.project_id = p_project_id
   ORDER BY m.created_at DESC
   LIMIT 1;

  IF last_role = 'assistant'
     AND last_type IN ('observation', 'nudge', 'continuity', 'continuity_resolved') THEN
    RETURN;
  END IF;

  RETURN QUERY
    INSERT INTO coauthor_messages (project_id, role, content, message_type)
    VALUES (p_project_id, 'assistant', p_content, p_message_type)
    RETURNING coauthor_messages.id, coauthor_messages.created_at;
END;
$$;

GRANT EXECUTE ON FUNCTION post_coauthor_proactive_message(UUID, TEXT, TEXT) TO authenticated;

