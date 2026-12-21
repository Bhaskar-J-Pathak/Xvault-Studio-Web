-- In-app, character-initiated messages. No scheduler, writing-credit charge,
-- fabricated author text, or trial deduction. All writes remain server-only.
ALTER TABLE public.character_chat_usage
  ADD COLUMN outreach_attempted_at timestamptz,
  ADD COLUMN outreach_sent_at timestamptz;
ALTER TABLE public.character_conversations ADD COLUMN outreach_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.character_chat_turns
  ADD COLUMN initiated_by_character boolean NOT NULL DEFAULT false,
  ADD COLUMN read_at timestamptz,
  ALTER COLUMN user_text DROP NOT NULL;
ALTER TABLE public.character_chat_turns DROP CONSTRAINT character_chat_turns_user_text_check;
ALTER TABLE public.character_chat_turns ADD CONSTRAINT character_turn_author_text CHECK (
  (initiated_by_character AND user_text IS NULL AND NOT trial_charged) OR
  (NOT initiated_by_character AND user_text IS NOT NULL AND length(btrim(user_text)) BETWEEN 1 AND 4000)
);
DROP INDEX public.character_turn_search;
CREATE INDEX character_turn_search ON public.character_chat_turns USING gin
  (to_tsvector('english', coalesce(user_text, '') || ' ' || coalesce(reply, '')));
CREATE INDEX character_unread_messages ON public.character_chat_turns(user_id, created_at)
  WHERE initiated_by_character AND status = 'accepted' AND read_at IS NULL;

CREATE FUNCTION public.begin_character_outreach(p_user_id uuid, p_project_id uuid, p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u character_chat_usage%ROWTYPE; c character_conversations%ROWTYPE;
  paid boolean; request_id uuid := gen_random_uuid(); token uuid := gen_random_uuid();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = p_project_id AND user_id = p_user_id)
    THEN RETURN jsonb_build_object('skipped', 'not_found'); END IF;
  INSERT INTO character_chat_usage(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO u FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  IF u.active_request IS NOT NULL AND u.lease_until > now() THEN RETURN jsonb_build_object('skipped', 'busy'); END IF;
  IF u.last_started_at > now() - interval '3 seconds' THEN RETURN jsonb_build_object('skipped', 'busy'); END IF;
  SELECT coalesce(is_lifetime, false) OR (plan IN ('hobbyist', 'founder_circle') AND
    (subscription_status IS NULL OR subscription_status = 'active')) INTO paid FROM profiles WHERE id = p_user_id;
  IF paid IS NULL OR (NOT paid AND u.trial_used >= greatest(0, least(p_trial_limit, 500)))
    THEN RETURN jsonb_build_object('skipped', 'access'); END IF;
  IF u.outreach_attempted_at > now() - interval '24 hours' OR u.outreach_sent_at > now() - interval '24 hours'
    THEN RETURN jsonb_build_object('skipped', 'cooldown'); END IF;
  IF EXISTS (SELECT 1 FROM character_chat_turns WHERE user_id = p_user_id AND initiated_by_character AND status = 'accepted' AND read_at IS NULL)
    THEN RETURN jsonb_build_object('skipped', 'unread'); END IF;
  SELECT cc.* INTO c FROM character_conversations cc JOIN entities e ON e.id = cc.character_id AND e.project_id = cc.project_id
  WHERE cc.user_id = p_user_id AND cc.project_id = p_project_id AND cc.outreach_enabled AND e.type = 'character'
    AND NOT coalesce((SELECT t.initiated_by_character FROM character_chat_turns t WHERE t.conversation_id = cc.id AND t.status = 'accepted'
      ORDER BY t.created_at DESC, t.id DESC LIMIT 1), true)
    AND EXISTS (SELECT 1 FROM character_chat_turns t WHERE t.conversation_id = cc.id AND t.status = 'accepted' AND NOT t.initiated_by_character
      AND NOT EXISTS (SELECT 1 FROM character_chat_reports r WHERE r.turn_id = t.id))
    AND NOT EXISTS (SELECT 1 FROM character_chat_turns t WHERE t.conversation_id = cc.id AND t.status = 'accepted'
      AND coalesce(t.accepted_at, t.created_at) > now() - interval '6 hours')
  ORDER BY cc.updated_at DESC, cc.id LIMIT 1;
  IF c.id IS NULL THEN RETURN jsonb_build_object('skipped', 'not_due'); END IF;
  INSERT INTO character_chat_turns(id, conversation_id, user_id, user_text, initiated_by_character)
    VALUES(request_id, c.id, p_user_id, NULL, true);
  UPDATE character_chat_usage SET active_request = request_id, active_token = token,
    lease_until = now() + interval '180 seconds', last_started_at = now(), outreach_attempted_at = now() WHERE user_id = p_user_id;
  RETURN jsonb_build_object('request_id', request_id, 'lease_token', token, 'conversation_id', c.id, 'character_id', c.character_id);
END $$;

CREATE FUNCTION public.finish_character_outreach(p_user_id uuid, p_request_id uuid, p_lease_token uuid,
  p_revision bigint, p_reply text, p_packet jsonb, p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u character_chat_usage%ROWTYPE; t character_chat_turns%ROWTYPE; c character_conversations%ROWTYPE;
  current_revision bigint; paid boolean;
BEGIN
  SELECT * INTO u FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  SELECT * INTO t FROM character_chat_turns WHERE id = p_request_id AND user_id = p_user_id FOR UPDATE;
  IF t.id IS NULL OR NOT t.initiated_by_character THEN RETURN jsonb_build_object('skipped', 'not_found'); END IF;
  IF t.status = 'accepted' THEN RETURN jsonb_build_object('cached', true, 'turn', to_jsonb(t)); END IF;
  IF u.active_request IS DISTINCT FROM p_request_id OR u.active_token IS DISTINCT FROM p_lease_token OR u.lease_until <= now()
    THEN RETURN jsonb_build_object('skipped', 'lease_expired'); END IF;
  SELECT * INTO c FROM character_conversations WHERE id = t.conversation_id FOR UPDATE;
  SELECT character_story_revision INTO current_revision FROM projects WHERE id = c.project_id AND user_id = p_user_id FOR UPDATE;
  IF current_revision IS NULL OR NOT c.outreach_enabled OR NOT EXISTS (SELECT 1 FROM entities WHERE id = c.character_id AND project_id = c.project_id AND type = 'character')
    THEN RETURN jsonb_build_object('skipped', 'not_found'); END IF;
  IF current_revision <> p_revision THEN RETURN jsonb_build_object('skipped', 'story_changed'); END IF;
  SELECT coalesce(is_lifetime, false) OR (plan IN ('hobbyist', 'founder_circle') AND
    (subscription_status IS NULL OR subscription_status = 'active')) INTO paid FROM profiles WHERE id = p_user_id;
  IF paid IS NULL OR (NOT paid AND u.trial_used >= greatest(0, least(p_trial_limit, 500)))
    THEN RETURN jsonb_build_object('skipped', 'access'); END IF;
  IF NOT EXISTS (SELECT 1 FROM character_chat_turns a WHERE a.conversation_id = c.id AND a.status = 'accepted' AND NOT a.initiated_by_character
    AND NOT EXISTS (SELECT 1 FROM character_chat_reports r WHERE r.turn_id = a.id))
    THEN RETURN jsonb_build_object('skipped', 'no_relationship'); END IF;
  IF jsonb_typeof(p_packet) IS DISTINCT FROM 'object' OR (p_reply IS NOT NULL AND length(btrim(p_reply)) NOT BETWEEN 1 AND 6000)
    THEN RAISE EXCEPTION 'Invalid character message'; END IF;
  INSERT INTO character_chat_states(conversation_id, story_revision, packet) VALUES(c.id, p_revision, p_packet)
    ON CONFLICT(conversation_id) DO UPDATE SET story_revision = excluded.story_revision, packet = excluded.packet, updated_at = now();
  UPDATE character_chat_turns SET reply = p_reply, story_revision = p_revision,
    status = CASE WHEN p_reply IS NULL THEN 'failed' ELSE 'accepted' END,
    accepted_at = CASE WHEN p_reply IS NULL THEN NULL ELSE now() END WHERE id = p_request_id RETURNING * INTO t;
  IF p_reply IS NOT NULL THEN UPDATE character_conversations SET updated_at = now() WHERE id = c.id; END IF;
  UPDATE character_chat_usage SET active_request = NULL, active_token = NULL, lease_until = NULL,
    outreach_sent_at = CASE WHEN p_reply IS NULL THEN outreach_sent_at ELSE now() END WHERE user_id = p_user_id;
  RETURN CASE WHEN p_reply IS NULL THEN jsonb_build_object('skipped', 'silent') ELSE jsonb_build_object('turn', to_jsonb(t)) END;
END $$;

CREATE FUNCTION public.read_character_messages(p_user_id uuid, p_project_id uuid, p_character_id uuid, p_turn_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(cardinality(p_turn_ids), 0) > 40 THEN RAISE EXCEPTION 'Too many messages'; END IF;
  UPDATE character_chat_turns t SET read_at = now() FROM character_conversations c JOIN projects p ON p.id = c.project_id
    WHERE t.conversation_id = c.id AND c.user_id = p_user_id AND p.user_id = p_user_id AND c.project_id = p_project_id
    AND c.character_id = p_character_id AND t.id = ANY(p_turn_ids) AND t.initiated_by_character AND t.status = 'accepted' AND t.read_at IS NULL;
END $$;

CREATE OR REPLACE FUNCTION public.search_character_relationship(p_user_id uuid, p_conversation_id uuid, p_query text)
RETURNS SETOF public.character_chat_turns LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.* FROM character_chat_turns t JOIN character_conversations c ON c.id = t.conversation_id
  WHERE c.id = p_conversation_id AND c.user_id = p_user_id AND t.status = 'accepted'
    AND NOT EXISTS (SELECT 1 FROM character_chat_reports r WHERE r.turn_id = t.id)
    AND to_tsvector('english', coalesce(t.user_text, '') || ' ' || coalesce(t.reply, '')) @@ replace(plainto_tsquery('english', left(p_query, 1000))::text, ' & ', ' | ')::tsquery
  ORDER BY ts_rank(to_tsvector('english', coalesce(t.user_text, '') || ' ' || coalesce(t.reply, '')), replace(plainto_tsquery('english', left(p_query, 1000))::text, ' & ', ' | ')::tsquery) DESC
  LIMIT 8;
$$;

REVOKE ALL ON FUNCTION public.begin_character_outreach(uuid, uuid, integer),
  public.finish_character_outreach(uuid, uuid, uuid, bigint, text, jsonb, integer),
  public.read_character_messages(uuid, uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_character_outreach(uuid, uuid, integer),
  public.finish_character_outreach(uuid, uuid, uuid, bigint, text, jsonb, integer),
  public.read_character_messages(uuid, uuid, uuid, uuid[]) TO service_role;

-- Preserve existing reply/report behavior with standalone-message guards.
CREATE OR REPLACE FUNCTION public.begin_character_turn(p_user_id uuid, p_project_id uuid, p_character_id uuid,
  p_request_id uuid, p_message text, p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u character_chat_usage%ROWTYPE; t character_chat_turns%ROWTYPE; c uuid; paid boolean; lease_token uuid := gen_random_uuid();
BEGIN
  IF length(btrim(p_message)) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Invalid message'; END IF;
  IF NOT EXISTS (SELECT 1 FROM projects p JOIN entities e ON e.project_id = p.id
    WHERE p.id = p_project_id AND p.user_id = p_user_id AND e.id = p_character_id AND e.type = 'character')
    THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  INSERT INTO character_chat_usage(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO u FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  SELECT * INTO t FROM character_chat_turns WHERE id = p_request_id;
  IF FOUND THEN
    IF t.user_id <> p_user_id OR t.initiated_by_character OR t.user_text IS DISTINCT FROM p_message OR NOT EXISTS
      (SELECT 1 FROM character_conversations WHERE id = t.conversation_id AND character_id = p_character_id AND project_id = p_project_id)
      THEN RETURN jsonb_build_object('error', 'request_conflict'); END IF;
    IF t.status = 'accepted' THEN RETURN jsonb_build_object('cached', true, 'turn', to_jsonb(t)); END IF;
  END IF;
  IF u.active_request IS NOT NULL AND u.lease_until > now() THEN
    -- A writer's explicit send takes priority over optional background work.
    IF EXISTS (SELECT 1 FROM character_chat_turns WHERE id = u.active_request AND user_id = p_user_id AND initiated_by_character AND status = 'pending') THEN
      UPDATE character_chat_turns SET status = 'failed' WHERE id = u.active_request AND user_id = p_user_id AND initiated_by_character;
      UPDATE character_chat_usage SET active_request = NULL, active_token = NULL, lease_until = NULL WHERE user_id = p_user_id;
      u.last_started_at := NULL;
    ELSE RETURN jsonb_build_object('error', 'busy'); END IF;
  END IF;
  IF u.last_started_at > now() - interval '3 seconds' THEN RETURN jsonb_build_object('error', 'busy'); END IF;
  SELECT coalesce(is_lifetime, false) OR (plan IN ('hobbyist', 'founder_circle') AND
    (subscription_status IS NULL OR subscription_status = 'active')) INTO paid FROM profiles WHERE id = p_user_id;
  IF paid IS NULL THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF NOT paid AND u.trial_used >= greatest(0, least(p_trial_limit, 500)) THEN
    RETURN jsonb_build_object('error', 'trial_exhausted'); END IF;
  INSERT INTO character_conversations(project_id, character_id, user_id) VALUES(p_project_id, p_character_id, p_user_id)
    ON CONFLICT (project_id, character_id, user_id) DO UPDATE SET updated_at = character_conversations.updated_at RETURNING id INTO c;
  INSERT INTO character_chat_turns(id, conversation_id, user_id, user_text) VALUES(p_request_id, c, p_user_id, p_message)
    ON CONFLICT(id) DO UPDATE SET status = 'pending', created_at = now();
  UPDATE character_chat_usage SET active_request = p_request_id, active_token = lease_token, lease_until = now() + interval '180 seconds', last_started_at = now()
    WHERE user_id = p_user_id;
  RETURN jsonb_build_object('conversation_id', c, 'lease_token', lease_token, 'paid', paid, 'trial_used', u.trial_used);
END $$;

-- Preserve existing reply/report behavior with standalone-message guards.
CREATE OR REPLACE FUNCTION public.finish_character_turn(p_user_id uuid, p_request_id uuid, p_lease_token uuid, p_revision bigint,
  p_reply text, p_packet jsonb, p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u character_chat_usage%ROWTYPE; t character_chat_turns%ROWTYPE; c character_conversations%ROWTYPE;
  current_revision bigint; paid boolean;
BEGIN
  SELECT * INTO u FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  SELECT * INTO t FROM character_chat_turns WHERE id = p_request_id AND user_id = p_user_id FOR UPDATE;
  IF t.id IS NULL OR t.initiated_by_character THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF t.status = 'accepted' THEN RETURN jsonb_build_object('cached', true, 'turn', to_jsonb(t)); END IF;
  IF u.active_request IS DISTINCT FROM p_request_id OR u.active_token IS DISTINCT FROM p_lease_token OR u.lease_until <= now() THEN RETURN jsonb_build_object('error', 'lease_expired'); END IF;
  SELECT * INTO c FROM character_conversations WHERE id = t.conversation_id;
  SELECT character_story_revision INTO current_revision FROM projects WHERE id = c.project_id AND user_id = p_user_id FOR UPDATE;
  IF current_revision IS NULL OR NOT EXISTS (SELECT 1 FROM entities WHERE id = c.character_id AND project_id = c.project_id AND type = 'character')
    THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF current_revision <> p_revision THEN RETURN jsonb_build_object('error', 'story_changed'); END IF;
  SELECT coalesce(is_lifetime, false) OR (plan IN ('hobbyist', 'founder_circle') AND
    (subscription_status IS NULL OR subscription_status = 'active')) INTO paid FROM profiles WHERE id = p_user_id;
  IF paid IS NULL THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF NOT paid AND u.trial_used >= greatest(0, least(p_trial_limit, 500)) THEN RETURN jsonb_build_object('error', 'trial_exhausted'); END IF;
  IF p_reply IS NULL OR length(btrim(p_reply)) NOT BETWEEN 1 AND 6000 OR jsonb_typeof(p_packet) IS DISTINCT FROM 'object'
    THEN RAISE EXCEPTION 'Invalid accepted response'; END IF;
  UPDATE character_chat_turns SET reply = p_reply, story_revision = p_revision, status = 'accepted',
    accepted_at = now(), trial_charged = NOT paid WHERE id = p_request_id RETURNING * INTO t;
  INSERT INTO character_chat_states(conversation_id, story_revision, packet) VALUES(c.id, p_revision, p_packet)
    ON CONFLICT(conversation_id) DO UPDATE SET story_revision = excluded.story_revision, packet = excluded.packet, updated_at = now();
  UPDATE character_conversations SET updated_at = now() WHERE id = c.id;
  UPDATE character_chat_usage SET trial_used = trial_used + CASE WHEN paid THEN 0 ELSE 1 END,
    active_request = NULL, active_token = NULL, lease_until = NULL WHERE user_id = p_user_id RETURNING * INTO u;
  RETURN jsonb_build_object('turn', to_jsonb(t), 'paid', paid, 'trial_used', u.trial_used);
END $$;

-- Preserve existing reply/report behavior with standalone-message guards.
CREATE OR REPLACE FUNCTION public.report_character_turn(p_user_id uuid, p_project_id uuid, p_character_id uuid, p_turn_id uuid, p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE conversation uuid;
BEGIN
  IF p_reason NOT IN ('knowledge', 'memory', 'personality', 'revision') THEN RAISE EXCEPTION 'Invalid report'; END IF;
  PERFORM 1 FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  SELECT c.id INTO conversation FROM character_conversations c JOIN projects p ON p.id = c.project_id
    JOIN character_chat_turns t ON t.conversation_id = c.id
    WHERE c.project_id = p_project_id AND c.character_id = p_character_id AND c.user_id = p_user_id
      AND p.user_id = p_user_id AND t.id = p_turn_id AND t.status = 'accepted';
  IF conversation IS NULL THEN RETURN false; END IF;
  UPDATE character_chat_turns SET read_at = now() WHERE id = p_turn_id AND initiated_by_character AND read_at IS NULL;
  -- Invalidate in-flight replies as well as the cached personal knowledge packet.
  UPDATE projects SET character_story_revision = character_story_revision + 1 WHERE id = p_project_id;
  INSERT INTO character_chat_reports(turn_id, user_id, reason) VALUES(p_turn_id, p_user_id, p_reason)
    ON CONFLICT(turn_id, user_id) DO UPDATE SET reason = excluded.reason;
  UPDATE character_chat_states SET story_revision = -1,
    packet = CASE WHEN p_reason IN ('knowledge', 'revision') THEN
      jsonb_set(jsonb_set(packet, '{changes}', '[]'::jsonb), '{previous_facts}', '[]'::jsonb)
      ELSE packet END
    WHERE conversation_id = conversation;
  RETURN true;
END $$;
