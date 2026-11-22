-- Co-author continuity memory.
--
-- Continuity problems are stored as issues the co-author remembers. They are no longer
-- written straight into the chat. The co-author brings them up in one message when it
-- checks in. Each issue links to the chat message where the co-author raised it. Deleting
-- that message (or clearing the chat) sets the link back to NULL, so the co-author raises
-- the issue again until the writer fixes it or marks it resolved.

CREATE TABLE IF NOT EXISTS coauthor_continuity_notes (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          UUID        NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chapter_id          UUID        REFERENCES chapters(id) ON DELETE CASCADE,
  content             TEXT        NOT NULL,
  status              TEXT        NOT NULL DEFAULT 'open'
                        CHECK (status IN ('open', 'resolved', 'dismissed', 'superseded')),
  surfaced_message_id UUID        REFERENCES coauthor_messages(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE coauthor_continuity_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owner" ON coauthor_continuity_notes;
CREATE POLICY "owner" ON coauthor_continuity_notes
  USING (project_id IN (SELECT id FROM projects WHERE user_id = auth.uid()))
  WITH CHECK (project_id IN (SELECT id FROM projects WHERE user_id = auth.uid()));

CREATE INDEX IF NOT EXISTS coauthor_continuity_notes_open_idx
  ON coauthor_continuity_notes (project_id, created_at)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS coauthor_continuity_notes_message_idx
  ON coauthor_continuity_notes (surfaced_message_id)
  WHERE surfaced_message_id IS NOT NULL;

-- World Board inconsistency_flags are intentionally untouched: they keep their own
-- separate review card in the editor and are never mixed into the co-author chat.

