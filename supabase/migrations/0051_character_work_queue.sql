-- Private, resumable work. Memory publication is independent of accepted turns.
CREATE TABLE public.character_work (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('memory','chat')),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  character_id uuid NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.character_conversations(id) ON DELETE CASCADE,
  memory_id uuid REFERENCES public.character_work(id),
  target_revision bigint NOT NULL,
  policy text NOT NULL DEFAULT 'indexed-personal-v1',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','ready','failed','superseded')),
  step text NOT NULL DEFAULT 'queued',
  payload jsonb NOT NULL DEFAULT '{}',
  checkpoints jsonb NOT NULL DEFAULT '{}',
  result jsonb,
  error_code text,
  attempts integer NOT NULL DEFAULT 0,
  failures integer NOT NULL DEFAULT 0,
  lease_token uuid,
  lease_until timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX character_memory_revision ON public.character_work(user_id,character_id,target_revision,policy) WHERE kind='memory';
CREATE INDEX character_work_due ON public.character_work(next_run_at,created_at) WHERE status IN ('queued','running');
CREATE INDEX character_work_history ON public.character_work(character_id,target_revision DESC) WHERE kind='memory' AND status='ready';
ALTER TABLE public.character_work ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.character_work FROM anon, authenticated;
GRANT ALL ON public.character_work TO service_role;

CREATE FUNCTION public.queue_character_memory(p_user_id uuid,p_project_id uuid,p_character_id uuid,p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c uuid; n text; s jsonb; j character_work%ROWTYPE; paid boolean; used integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text,51));
  SELECT e.name INTO n FROM entities e JOIN projects p ON p.id=e.project_id
    WHERE e.id=p_character_id AND e.project_id=p_project_id AND e.type='character' AND p.user_id=p_user_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  SELECT coalesce(is_lifetime,false) OR (plan IN ('hobbyist','founder_circle') AND (subscription_status IS NULL OR subscription_status='active')) INTO paid FROM profiles WHERE id=p_user_id;
  SELECT coalesce(trial_used,0) INTO used FROM character_chat_usage WHERE user_id=p_user_id;
  IF paid IS NULL OR (NOT paid AND coalesce(used,0)>=greatest(0,least(p_trial_limit,500))) THEN RETURN jsonb_build_object('error','trial_exhausted'); END IF;
  INSERT INTO character_conversations(user_id,project_id,character_id) VALUES(p_user_id,p_project_id,p_character_id)
    ON CONFLICT(user_id,project_id,character_id) DO UPDATE SET user_id=excluded.user_id RETURNING id INTO c;
  s:=character_story_snapshot(p_project_id,p_user_id);
  IF s IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
  INSERT INTO character_work(kind,user_id,project_id,character_id,conversation_id,target_revision,payload)
    VALUES('memory',p_user_id,p_project_id,p_character_id,c,(s->>'revision')::bigint,jsonb_build_object('name',n,'snapshot',s))
    ON CONFLICT(user_id,character_id,target_revision,policy) WHERE kind='memory' DO UPDATE SET
      status=CASE WHEN character_work.status='failed' THEN 'queued' ELSE character_work.status END,
      checkpoints=CASE WHEN character_work.status='failed' THEN '{}'::jsonb ELSE character_work.checkpoints END,
      failures=CASE WHEN character_work.status='failed' THEN 0 ELSE character_work.failures END,
      error_code=CASE WHEN character_work.status='failed' THEN NULL ELSE character_work.error_code END
    RETURNING * INTO j;
  RETURN jsonb_build_object('id',j.id,'conversation_id',c,'revision',j.target_revision,'status',j.status);
END $$;

CREATE FUNCTION public.queue_character_message(p_user_id uuid,p_project_id uuid,p_character_id uuid,p_request_id uuid,p_message text,p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE m jsonb; j character_work%ROWTYPE; t character_chat_turns%ROWTYPE;
BEGIN
  IF p_message IS NULL OR length(btrim(p_message)) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Invalid message'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text,51));
  SELECT * INTO j FROM character_work WHERE id=p_request_id FOR UPDATE;
  IF FOUND THEN
    IF j.user_id<>p_user_id OR j.project_id<>p_project_id OR j.character_id<>p_character_id OR j.kind<>'chat' OR j.payload->>'message' IS DISTINCT FROM p_message THEN RETURN jsonb_build_object('error','request_conflict'); END IF;
    IF j.status IN ('queued','running','ready') THEN RETURN jsonb_build_object('id',j.id,'status',j.status,'memory_request_id',j.memory_id); END IF;
  END IF;
  SELECT * INTO t FROM character_chat_turns WHERE id=p_request_id;
  IF FOUND THEN
    IF t.user_id<>p_user_id OR t.user_text IS DISTINCT FROM p_message OR t.initiated_by_character OR NOT EXISTS(
      SELECT 1 FROM character_conversations WHERE id=t.conversation_id AND project_id=p_project_id AND character_id=p_character_id)
      THEN RETURN jsonb_build_object('error','request_conflict'); END IF;
    IF t.status='accepted' THEN RETURN jsonb_build_object('id',t.id,'status','ready'); END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM character_work WHERE user_id=p_user_id AND kind='chat' AND status IN ('queued','running') AND id<>p_request_id)
    THEN RETURN jsonb_build_object('error','busy'); END IF;
  m:=queue_character_memory(p_user_id,p_project_id,p_character_id,p_trial_limit);
  IF m ? 'error' THEN RETURN m; END IF;
  INSERT INTO character_chat_usage(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM character_chat_usage WHERE user_id=p_user_id FOR UPDATE;
  -- Explicit messages preempt old optional outreach; its fencing token is revoked.
  UPDATE character_chat_turns SET status='failed' WHERE user_id=p_user_id AND status='pending' AND initiated_by_character;
  UPDATE character_chat_usage SET active_request=NULL,active_token=NULL,lease_until=NULL WHERE user_id=p_user_id AND
    (lease_until<=now() OR EXISTS(SELECT 1 FROM character_chat_turns WHERE id=active_request AND initiated_by_character));
  IF EXISTS(SELECT 1 FROM character_chat_usage WHERE user_id=p_user_id AND active_request IS NOT NULL AND lease_until>now()) THEN RETURN jsonb_build_object('error','busy'); END IF;
  INSERT INTO character_chat_turns(id,user_id,conversation_id,user_text) VALUES(p_request_id,p_user_id,(m->>'conversation_id')::uuid,p_message)
    ON CONFLICT(id) DO UPDATE SET status='pending';
  INSERT INTO character_work(id,kind,user_id,project_id,character_id,conversation_id,target_revision,memory_id,payload)
    VALUES(p_request_id,'chat',p_user_id,p_project_id,p_character_id,(m->>'conversation_id')::uuid,(m->>'revision')::bigint,(m->>'id')::uuid,
      jsonb_build_object('message',p_message,'trial_limit',greatest(0,least(p_trial_limit,500))))
    ON CONFLICT(id) DO UPDATE SET status='queued',step='queued',memory_id=excluded.memory_id,target_revision=excluded.target_revision,
      checkpoints='{}',result=NULL,failures=0,error_code=NULL,next_run_at=now(),lease_token=NULL,lease_until=NULL;
  RETURN jsonb_build_object('id',p_request_id,'status','queued','memory_request_id',m->>'id');
END $$;

CREATE FUNCTION public.claim_character_work(p_id uuid DEFAULT NULL,p_capacity integer DEFAULT 4)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE j character_work%ROWTYPE; token uuid:=gen_random_uuid();
BEGIN
  PERFORM pg_advisory_xact_lock(51515151);
  -- Dependency failures terminate dependent sends without consuming allowance.
  UPDATE character_work c SET status='failed',error_code=coalesce(m.error_code,'memory_failed'),updated_at=now()
    FROM character_work m WHERE c.kind='chat' AND c.memory_id=m.id AND m.status='failed' AND c.status='queued';
  UPDATE character_chat_turns t SET status='failed' FROM character_work failed_job WHERE t.id=failed_job.id AND failed_job.kind='chat' AND failed_job.status='failed' AND t.status='pending';
  IF (SELECT count(*) FROM character_work WHERE status='running' AND lease_until>now())>=greatest(1,least(p_capacity,16)) THEN RETURN NULL; END IF;
  SELECT w.* INTO j FROM character_work w WHERE (w.status='queued' OR (w.status='running' AND w.lease_until<now()))
    AND w.next_run_at<=now() AND (p_id IS NULL OR w.id=p_id OR w.memory_id=p_id OR w.id=(SELECT memory_id FROM character_work WHERE id=p_id))
    AND (w.kind='memory' OR EXISTS(SELECT 1 FROM character_work m WHERE m.id=w.memory_id AND m.status='ready'))
    ORDER BY CASE WHEN w.kind='chat' THEN 0 WHEN EXISTS(SELECT 1 FROM character_work c WHERE c.memory_id=w.id AND c.kind='chat' AND c.status='queued') THEN 1 ELSE 2 END,w.created_at
    FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE character_work SET status='running',attempts=attempts+1,lease_token=token,lease_until=now()+interval '150 seconds',updated_at=now() WHERE id=j.id RETURNING * INTO j;
  RETURN to_jsonb(j);
END $$;

CREATE FUNCTION public.checkpoint_character_work(p_id uuid,p_token uuid,p_key text,p_value jsonb,p_step text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF p_key !~ '^[a-f0-9]{64}$' OR length(p_step)>40 THEN RAISE EXCEPTION 'Invalid checkpoint'; END IF;
  UPDATE character_work SET checkpoints=jsonb_set(checkpoints,ARRAY[p_key],p_value),step=p_step,
    lease_until=now()+interval '150 seconds',updated_at=now()
    WHERE id=p_id AND status='running' AND lease_token=p_token AND lease_until>now()
      AND EXISTS(SELECT 1 FROM projects p WHERE p.id=character_work.project_id AND p.user_id=character_work.user_id AND p.character_story_revision=character_work.target_revision);
  RETURN FOUND;
END $$;

CREATE FUNCTION public.complete_character_work(p_id uuid,p_token uuid,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE owner_id uuid; j character_work%ROWTYPE; rev bigint; u character_chat_usage%ROWTYPE; paid boolean; lim integer; t character_chat_turns%ROWTYPE;
BEGIN
  SELECT user_id INTO owner_id FROM character_work WHERE id=p_id;
  IF owner_id IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text,51));
  PERFORM 1 FROM character_chat_usage WHERE user_id=owner_id FOR UPDATE;
  SELECT * INTO j FROM character_work WHERE id=p_id FOR UPDATE;
  IF j.status='ready' THEN RETURN jsonb_build_object('cached',true); END IF;
  IF j.id IS NULL OR j.status<>'running' OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=now() THEN RETURN jsonb_build_object('error','lease_expired'); END IF;
  SELECT character_story_revision INTO rev FROM projects WHERE id=j.project_id AND user_id=j.user_id FOR UPDATE;
  IF rev IS DISTINCT FROM j.target_revision THEN RETURN jsonb_build_object('error','story_changed'); END IF;
  IF NOT EXISTS(SELECT 1 FROM entities WHERE id=j.character_id AND project_id=j.project_id AND type='character') THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF j.kind='memory' THEN
    IF p_result->>'policy' IS DISTINCT FROM j.policy OR jsonb_typeof(p_result->'packet') IS DISTINCT FROM 'object' OR jsonb_typeof(p_result->'facts') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid memory'; END IF;
    INSERT INTO character_chat_states(conversation_id,story_revision,packet) VALUES(j.conversation_id,j.target_revision,p_result->'packet')
      ON CONFLICT(conversation_id) DO UPDATE SET story_revision=excluded.story_revision,packet=excluded.packet,updated_at=now();
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(j.user_id::text,51));
    SELECT * INTO u FROM character_chat_usage WHERE user_id=j.user_id FOR UPDATE;
    SELECT coalesce(is_lifetime,false) OR (plan IN ('hobbyist','founder_circle') AND (subscription_status IS NULL OR subscription_status='active')) INTO paid FROM profiles WHERE id=j.user_id;
    lim:=greatest(0,least((j.payload->>'trial_limit')::integer,500));
    IF paid IS NULL OR (NOT paid AND u.trial_used>=lim) THEN RETURN jsonb_build_object('error','trial_exhausted'); END IF;
    IF p_result->>'reply' IS NULL OR length(btrim(p_result->>'reply')) NOT BETWEEN 1 AND 6000 THEN RAISE EXCEPTION 'Invalid reply'; END IF;
    UPDATE character_chat_turns SET reply=p_result->>'reply',status='accepted',accepted_at=now(),story_revision=rev,trial_charged=NOT paid WHERE id=j.id AND user_id=j.user_id AND status='pending' RETURNING * INTO t;
    IF t.id IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
    UPDATE character_chat_usage SET trial_used=trial_used+CASE WHEN paid THEN 0 ELSE 1 END WHERE user_id=j.user_id;
    UPDATE character_conversations SET updated_at=now() WHERE id=j.conversation_id;
  END IF;
  UPDATE character_work SET status='ready',result=p_result,payload=CASE WHEN kind='memory' THEN jsonb_build_object('name',payload->>'name') ELSE payload END,step='ready',lease_until=NULL,lease_token=NULL,error_code=NULL,checkpoints='{}',updated_at=now() WHERE id=j.id;
  RETURN jsonb_build_object('ok',true);
END $$;

CREATE FUNCTION public.release_character_work(p_id uuid,p_token uuid,p_error text,p_retry boolean,p_progress boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE owner_id uuid; j character_work%ROWTYPE; m jsonb;
BEGIN
  SELECT user_id INTO owner_id FROM character_work WHERE id=p_id;
  IF owner_id IS NULL THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text,51));
  SELECT * INTO j FROM character_work WHERE id=p_id FOR UPDATE;
  IF j.id IS NULL OR j.status<>'running' OR j.lease_token IS DISTINCT FROM p_token THEN RETURN false; END IF;
  IF p_error='story_changed' THEN
    m:=queue_character_memory(j.user_id,j.project_id,j.character_id,coalesce((j.payload->>'trial_limit')::integer,50));
    IF NOT(m ? 'error') AND j.kind='chat' THEN
      UPDATE character_work SET status='queued',memory_id=(m->>'id')::uuid,target_revision=(m->>'revision')::bigint,
        checkpoints='{}',step='queued',lease_token=NULL,lease_until=NULL,updated_at=now(),next_run_at=now() WHERE id=j.id;
      RETURN true;
    END IF;
    IF j.kind='memory' THEN
      IF NOT(m ? 'error') THEN
        UPDATE character_work SET memory_id=(m->>'id')::uuid,target_revision=(m->>'revision')::bigint,checkpoints='{}',updated_at=now()
          WHERE memory_id=j.id AND kind='chat' AND status='queued';
        UPDATE character_work SET status='superseded',payload=jsonb_build_object('name',payload->>'name'),checkpoints='{}',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=j.id;
      ELSE UPDATE character_work SET status='failed',error_code=m->>'error',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=j.id;
      END IF;
      RETURN true;
    END IF;
  END IF;
  UPDATE character_work SET failures=failures+CASE WHEN p_progress THEN 0 ELSE 1 END,
    status=CASE WHEN p_retry AND (p_progress OR failures<2) THEN 'queued' ELSE 'failed' END,
    error_code=left(p_error,60),lease_token=NULL,lease_until=NULL,next_run_at=now()+interval '5 seconds',updated_at=now() WHERE id=j.id;
  UPDATE character_chat_turns SET status='failed' WHERE id=j.id AND j.kind='chat' AND EXISTS(SELECT 1 FROM character_work WHERE id=j.id AND status='failed');
  RETURN true;
END $$;

-- Existing outreach remains optional and cannot reserve an account ahead of a queued author message.
CREATE OR REPLACE FUNCTION public.begin_character_outreach(p_user_id uuid, p_project_id uuid, p_trial_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u character_chat_usage%ROWTYPE; c character_conversations%ROWTYPE;
  paid boolean; request_id uuid := gen_random_uuid(); token uuid := gen_random_uuid();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = p_project_id AND user_id = p_user_id)
    THEN RETURN jsonb_build_object('skipped', 'not_found'); END IF;
  INSERT INTO character_chat_usage(user_id) VALUES(p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO u FROM character_chat_usage WHERE user_id = p_user_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM character_work WHERE user_id=p_user_id AND kind='chat' AND status IN ('queued','running')) THEN RETURN jsonb_build_object('skipped','busy'); END IF;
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

REVOKE ALL ON FUNCTION public.queue_character_memory(uuid,uuid,uuid,integer),public.queue_character_message(uuid,uuid,uuid,uuid,text,integer),public.claim_character_work(uuid,integer),public.checkpoint_character_work(uuid,uuid,text,jsonb,text),public.complete_character_work(uuid,uuid,jsonb),public.release_character_work(uuid,uuid,text,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_character_memory(uuid,uuid,uuid,integer),public.queue_character_message(uuid,uuid,uuid,uuid,text,integer),public.claim_character_work(uuid,integer),public.checkpoint_character_work(uuid,uuid,text,jsonb,text),public.complete_character_work(uuid,uuid,jsonb),public.release_character_work(uuid,uuid,text,boolean,boolean) TO service_role;

-- One-minute recovery sweep. Immediate workers are also kicked by admission.
-- Install/configure with scripts/configure-character-worker.cjs after migration.
CREATE TABLE public.character_worker_config(id boolean PRIMARY KEY DEFAULT true CHECK(id),url text NOT NULL,token text NOT NULL);
ALTER TABLE public.character_worker_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.character_worker_config FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.character_worker_config TO service_role;
CREATE FUNCTION public.tick_character_worker() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c character_worker_config%ROWTYPE;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM character_work WHERE status='queued' OR (status='running' AND lease_until<now())) THEN RETURN; END IF;
  SELECT * INTO c FROM character_worker_config WHERE id=true;
  IF NOT FOUND THEN RETURN; END IF;
  EXECUTE 'SELECT net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 5000)'
    USING c.url,jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||c.token),'{}'::jsonb;
END $$;
CREATE FUNCTION public.configure_character_worker(p_url text,p_token text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF p_url !~ '^https://[a-zA-Z0-9.-]+/api/internal/character-worker$' OR p_token !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid worker configuration'; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron') OR NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_net') THEN RAISE EXCEPTION 'Enable pg_cron and pg_net before configuring the worker'; END IF;
  INSERT INTO character_worker_config VALUES(true,p_url,p_token) ON CONFLICT(id) DO UPDATE SET url=excluded.url,token=excluded.token;
  EXECUTE 'SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname=''character-worker-recovery''';
  EXECUTE 'SELECT cron.schedule(''character-worker-recovery'',''* * * * *'',''SELECT public.tick_character_worker()'')';
END $$;
REVOKE ALL ON FUNCTION public.tick_character_worker(),public.configure_character_worker(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tick_character_worker(),public.configure_character_worker(text,text) TO service_role;

-- Saves persist a cheap dirty marker; preparation is debounced outside the edit.
CREATE TABLE public.character_dirty_projects(project_id uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE, changed_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.character_dirty_projects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.character_dirty_projects FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.character_dirty_projects TO service_role;
CREATE FUNCTION public.mark_character_memory_dirty() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.character_story_revision IS DISTINCT FROM OLD.character_story_revision THEN
    INSERT INTO character_dirty_projects(project_id) VALUES(NEW.id) ON CONFLICT(project_id) DO UPDATE SET changed_at=now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER character_memory_dirty AFTER UPDATE OF character_story_revision ON public.projects FOR EACH ROW EXECUTE FUNCTION public.mark_character_memory_dirty();
CREATE FUNCTION public.schedule_character_memory_refresh() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE dirty record; c record;
BEGIN
  IF NOT pg_try_advisory_xact_lock(51515152) THEN RETURN; END IF;
  FOR dirty IN SELECT * FROM character_dirty_projects WHERE changed_at<now()-interval '10 seconds' ORDER BY changed_at LIMIT 5 LOOP
    FOR c IN SELECT cc.* FROM character_conversations cc JOIN projects p ON p.id=cc.project_id AND p.user_id=cc.user_id WHERE cc.project_id=dirty.project_id LOOP
      PERFORM queue_character_memory(c.user_id,c.project_id,c.character_id,50);
    END LOOP;
    DELETE FROM character_dirty_projects WHERE project_id=dirty.project_id AND changed_at=dirty.changed_at;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.schedule_character_memory_refresh(),public.mark_character_memory_dirty() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_character_memory_refresh() TO service_role;
CREATE OR REPLACE FUNCTION public.tick_character_worker() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c character_worker_config%ROWTYPE;
BEGIN
  PERFORM schedule_character_memory_refresh();
  IF NOT EXISTS(SELECT 1 FROM character_work WHERE status='queued' OR (status='running' AND lease_until<now())) THEN RETURN; END IF;
  SELECT * INTO c FROM character_worker_config WHERE id=true;
  IF NOT FOUND THEN RETURN; END IF;
  EXECUTE 'SELECT net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 5000)'
    USING c.url,jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||c.token),'{}'::jsonb;
END $$;

-- Service-only rollout check: no credentials, story, or message content.
CREATE FUNCTION public.character_worker_status() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE extensions_ready boolean; configured boolean; scheduled boolean:=false;
BEGIN
  SELECT count(*)=2 INTO extensions_ready FROM pg_extension WHERE extname IN ('pg_cron','pg_net');
  SELECT EXISTS(SELECT 1 FROM character_worker_config WHERE id=true) INTO configured;
  IF extensions_ready THEN EXECUTE 'SELECT EXISTS(SELECT 1 FROM cron.job WHERE jobname=''character-worker-recovery'' AND active)' INTO scheduled; END IF;
  RETURN jsonb_build_object('schema_version',51,'extensions_ready',extensions_ready,'configured',configured,'scheduled',scheduled,'ready',extensions_ready AND configured AND scheduled);
END $$;
REVOKE ALL ON FUNCTION public.character_worker_status() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.character_worker_status() TO service_role;
