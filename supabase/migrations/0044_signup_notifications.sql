-- Migration 0044: one-time founder notification for new signups

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS signup_notification_sent BOOLEAN NOT NULL DEFAULT false;

-- Do not generate a flood of historical alerts when this feature is deployed.
-- Profile rows created after this migration retain the false default.
UPDATE public.profiles
SET signup_notification_sent = true;
