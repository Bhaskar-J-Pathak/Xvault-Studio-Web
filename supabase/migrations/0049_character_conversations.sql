-- Character conversations have their own access/usage ledger. No writing credits.
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS character_story_revision bigint NOT NULL DEFAULT 0;

-- Existing owner UPDATE policies cover entire rows. Protect the internal
-- revision and paid entitlement fields while allowing ordinary profile edits.
CREATE FUNCTION public.protect_character_story_revision()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND pg_trigger_depth() <= 1 THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.character_story_revision <> 0 THEN RAISE insufficient_privilege USING MESSAGE = 'Story revision is server managed'; END IF;
    ELSIF NEW.character_story_revision IS DISTINCT FROM OLD.character_story_revision THEN
      RAISE insufficient_privilege USING MESSAGE = 'Story revision is server managed';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_character_revision BEFORE INSERT OR UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.protect_character_story_revision();

CREATE FUNCTION public.protect_character_subscription_access()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND (
    NEW.plan IS DISTINCT FROM OLD.plan OR NEW.is_lifetime IS DISTINCT FROM OLD.is_lifetime OR
    NEW.subscription_status IS DISTINCT FROM OLD.subscription_status OR
    NEW.dodo_subscription_id IS DISTINCT FROM OLD.dodo_subscription_id
  ) THEN RAISE insufficient_privilege USING MESSAGE = 'Subscription access is server managed'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_character_paid_access BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_character_subscription_access();

CREATE OR REPLACE FUNCTION public.bump_character_story_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE projects SET character_story_revision = character_story_revision + 1 WHERE id = OLD.project_id;
    RETURN OLD;
  END IF;
  UPDATE projects SET character_story_revision = character_story_revision + 1 WHERE id = NEW.project_id;
  IF TG_OP = 'UPDATE' AND OLD.project_id IS DISTINCT FROM NEW.project_id THEN
    UPDATE projects SET character_story_revision = character_story_revision + 1 WHERE id = OLD.project_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER character_chapter_revision AFTER INSERT OR DELETE OR UPDATE OF content, position, title, project_id
  ON public.chapters FOR EACH ROW EXECUTE FUNCTION public.bump_character_story_revision();
CREATE TRIGGER character_entity_revision AFTER INSERT OR DELETE OR UPDATE OF name, type, project_id
  ON public.entities FOR EACH ROW EXECUTE FUNCTION public.bump_character_story_revision();

CREATE TABLE public.character_chat_usage (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  trial_used integer NOT NULL DEFAULT 0 CHECK (trial_used >= 0),
  active_request uuid,
  active_token uuid,
  lease_until timestamptz,
  last_started_at timestamptz
);
CREATE TABLE public.character_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  character_id uuid NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, character_id, user_id)
);
CREATE TABLE public.character_chat_turns (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES public.character_conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_text text NOT NULL CHECK (length(user_text) BETWEEN 1 AND 4000),
  reply text CHECK (length(reply) BETWEEN 1 AND 6000),
  story_revision bigint,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'failed')),
  trial_charged boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz
);
CREATE INDEX character_turn_history ON public.character_chat_turns(conversation_id, created_at DESC);
CREATE INDEX character_turn_search ON public.character_chat_turns USING gin
  (to_tsvector('english', user_text || ' ' || coalesce(reply, '')));
CREATE TABLE public.character_chat_states (
  conversation_id uuid PRIMARY KEY REFERENCES public.character_conversations(id) ON DELETE CASCADE,
  story_revision bigint NOT NULL,
  packet jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.character_chat_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  turn_id uuid NOT NULL REFERENCES public.character_chat_turns(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('knowledge', 'memory', 'personality', 'revision')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (turn_id, user_id)
);

ALTER TABLE public.character_chat_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.character_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.character_chat_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.character_chat_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.character_chat_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY character_usage_read ON public.character_chat_usage FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY character_conversations_read ON public.character_conversations FOR SELECT TO authenticated USING
  (user_id = auth.uid() AND EXISTS (SELECT 1 FROM projects WHERE id = project_id AND user_id = auth.uid()));
CREATE POLICY character_turns_read ON public.character_chat_turns FOR SELECT TO authenticated USING
  (user_id = auth.uid() AND EXISTS (SELECT 1 FROM character_conversations c JOIN projects p ON p.id = c.project_id
   WHERE c.id = conversation_id AND p.user_id = auth.uid()));
-- Knowledge packets are server-only. Clients cannot insert replies, state, or usage.
REVOKE ALL ON public.character_chat_usage, public.character_conversations, public.character_chat_turns,
  public.character_chat_states, public.character_chat_reports FROM anon, authenticated;
GRANT SELECT ON public.character_chat_usage, public.character_conversations, public.character_chat_turns TO authenticated;
GRANT ALL ON public.character_chat_usage, public.character_conversations, public.character_chat_turns,
  public.character_chat_states, public.character_chat_reports TO service_role;

-- Single-statement MVCC snapshot: chapter content and revision cannot disagree.
CREATE FUNCTION public.character_story_snapshot(p_project_id uuid, p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('revision', p.character_story_revision, 'chapters', coalesce(
    (SELECT jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'position', c.position, 'content', c.content)
      ORDER BY c.position, c.id) FROM chapters c WHERE c.project_id = p.id), '[]'::jsonb))
  FROM projects p WHERE p.id = p_project_id AND p.user_id = p_user_id;
$$;

-- Account-wide lease serializes trial reservations and concurrent tabs/projects.
CREATE FUNCTION public.begin_character_turn(p_user_id uuid, p_project_id uuid, p_character_id uuid,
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
    IF t.user_id <> p_user_id OR t.user_text <> p_message OR NOT EXISTS
      (SELECT 1 FROM character_conversations WHERE id = t.conversation_id AND character_id = p_character_id AND project_id = p_project_id)
      THEN RETURN jsonb_build_object('error', 'request_conflict'); END IF;
    IF t.status = 'accepted' THEN RETURN jsonb_build_object('cached', true, 'turn', to_jsonb(t)); END IF;
  END IF;
  IF u.active_request IS NOT NULL AND u.lease_until > now() THEN RETURN jsonb_build_object('error', 'busy'); END IF;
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

CREATE FUNCTION public.finish_character_turn(p_user_id uuid, p_request_id uuid, p_lease_token uuid, p_revision bigint,
  p_reply text, p_packet jsonb, p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u character_chat_usage%ROWTYPE; t character_chat_turns%ROWTYPE; c character_conversations%ROWTYPE;
  current_revision bigint; paid boolean;
BEGIN
  SELECT * INTO u FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  SELECT * INTO t FROM character_chat_turns WHERE id = p_request_id AND user_id = p_user_id FOR UPDATE;
  IF t.id IS NULL THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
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

CREATE FUNCTION public.abort_character_turn(p_user_id uuid, p_request_id uuid, p_lease_token uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  UPDATE character_chat_turns SET status = 'failed' WHERE id = p_request_id AND user_id = p_user_id AND status = 'pending'
    AND EXISTS (SELECT 1 FROM character_chat_usage WHERE user_id = p_user_id AND active_request = p_request_id AND active_token = p_lease_token);
  UPDATE character_chat_usage SET active_request = NULL, active_token = NULL, lease_until = NULL WHERE user_id = p_user_id AND active_request = p_request_id AND active_token = p_lease_token;
END $$;

CREATE FUNCTION public.search_character_relationship(p_user_id uuid, p_conversation_id uuid, p_query text)
RETURNS SETOF public.character_chat_turns LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.* FROM character_chat_turns t JOIN character_conversations c ON c.id = t.conversation_id
  WHERE c.id = p_conversation_id AND c.user_id = p_user_id AND t.status = 'accepted'
    AND NOT EXISTS (SELECT 1 FROM character_chat_reports r WHERE r.turn_id = t.id)
    AND to_tsvector('english', t.user_text || ' ' || coalesce(t.reply, '')) @@ replace(plainto_tsquery('english', left(p_query, 1000))::text, ' & ', ' | ')::tsquery
  ORDER BY ts_rank(to_tsvector('english', t.user_text || ' ' || coalesce(t.reply, '')), replace(plainto_tsquery('english', left(p_query, 1000))::text, ' & ', ' | ')::tsquery) DESC
  LIMIT 8;
$$;

CREATE FUNCTION public.report_character_turn(p_user_id uuid, p_project_id uuid, p_character_id uuid, p_turn_id uuid, p_reason text)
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

REVOKE ALL ON FUNCTION public.character_story_snapshot(uuid, uuid),
  public.begin_character_turn(uuid, uuid, uuid, uuid, text, integer),
  public.finish_character_turn(uuid, uuid, uuid, bigint, text, jsonb, integer),
  public.abort_character_turn(uuid, uuid, uuid), public.search_character_relationship(uuid, uuid, text),
  public.report_character_turn(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.character_story_snapshot(uuid, uuid),
  public.begin_character_turn(uuid, uuid, uuid, uuid, text, integer),
  public.finish_character_turn(uuid, uuid, uuid, bigint, text, jsonb, integer),
  public.abort_character_turn(uuid, uuid, uuid), public.search_character_relationship(uuid, uuid, text),
  public.report_character_turn(uuid, uuid, uuid, uuid, text) TO service_role;
