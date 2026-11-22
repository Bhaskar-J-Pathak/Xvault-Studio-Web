ALTER TABLE inconsistency_flags
  DROP CONSTRAINT IF EXISTS inconsistency_flags_status_check;

ALTER TABLE inconsistency_flags
  ADD CONSTRAINT inconsistency_flags_status_check
    CHECK (status IN ('pending', 'resolved_typo', 'resolved_intentional', 'resolved_explained')),
  ADD COLUMN IF NOT EXISTS writer_response TEXT;
