// Isolated PostgreSQL-compatible tests. Install @electric-sql/pglite in a temporary
// directory and point CHARACTER_TEST_TOOLS to that directory's node_modules.
const { PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [process.env.CHARACTER_TEST_TOOLS || process.cwd()] }));
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const db = new PGlite();
const user = randomUUID(), other = randomUUID(), paidUser = randomUUID();
const project = randomUUID(), otherProject = randomUUID(), paidProject = randomUUID();
const character = randomUUID(), otherCharacter = randomUUID(), paidCharacter = randomUUID();
const packet = { version: 1, name: 'Mara', facts: [], changes: [], previous_facts: [] };
let count = 0;
async function test(name, fn) { await fn(); count++; console.log('PASS', name); }
async function rpc(name, args) {
  const result = await db.query(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) as value`, args);
  return result.rows[0].value;
}
const begin = (id, text = 'I promise to keep him alive.', u = user, p = project, c = character, limit = 50) => rpc('begin_character_turn', [u, p, c, id, text, limit]);
const revision = async (p = project, u = user) => (await rpc('character_story_snapshot', [p, u])).revision;
const finish = (id, token, rev, u = user, limit = 50) => rpc('finish_character_turn', [u, id, token, rev, 'You had better keep that promise.', packet, limit]);
const release = (id, token, u = user) => rpc('abort_character_turn', [u, id, token]);
const cooldown = (u = user) => db.query("update character_chat_usage set last_started_at = now() - interval '5 seconds' where user_id=$1", [u]);

(async () => {
  await db.exec(`
    create schema auth;
    create role anon; create role authenticated; create role service_role bypassrls;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table profiles(id uuid primary key references auth.users, plan text, is_lifetime boolean default false, subscription_status text, dodo_subscription_id text, ai_requests_total int default 0);
    create table projects(id uuid primary key, user_id uuid references auth.users);
    create table chapters(id uuid primary key default gen_random_uuid(), project_id uuid references projects on delete cascade, title text, position int, content jsonb);
    create table entities(id uuid primary key, project_id uuid references projects on delete cascade, name text, type text);
    grant usage on schema public, auth to authenticated, anon, service_role;
    grant select, update on projects, profiles, chapters to authenticated;
  `);
  await db.exec(fs.readFileSync(path.join(__dirname, '../supabase/migrations/0049_character_conversations.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../supabase/migrations/0050_character_initiated_messages.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../supabase/migrations/0051_character_work_queue.sql'), 'utf8'));
  await db.query('insert into auth.users values ($1),($2),($3)', [user, other, paidUser]);
  await db.query("insert into profiles(id,plan,subscription_status) values ($1,'free',null),($2,'free',null),($3,'hobbyist','active')", [user, other, paidUser]);
  await db.query('insert into projects values ($1,$2,0),($3,$4,0),($5,$6,0)', [project,user,otherProject,other,paidProject,paidUser]);
  await db.query("insert into entities values ($1,$2,'Mara','character'),($3,$4,'Vale','character'),($5,$6,'Finn','character')", [character,project,otherCharacter,otherProject,paidCharacter,paidProject]);
  await db.query("insert into chapters(project_id,title,position,content) values($1,'One',0,'{}')", [project]);
  let first, firstId = randomUUID();
  await test('migration compiles and snapshots include content with revision', async () => {
    const snapshot = await rpc('character_story_snapshot', [project, user]);
    assert.equal(snapshot.chapters.length, 1);
    assert.equal(snapshot.revision, 2);
    assert.equal(await rpc('character_story_snapshot', [project, other]), null);
  });
  await test('cross-project characters cannot be opened', async () => {
    assert.equal((await begin(randomUUID(), 'hi', user, project, otherCharacter)).error, 'not_found');
    assert.equal((await begin(randomUUID(), 'hi', other, project, character)).error, 'not_found');
  });
  await test('concurrent requests share one account lease', async () => {
    first = await begin(firstId);
    assert.ok(first.lease_token);
    assert.equal((await begin(randomUUID())).error, 'busy');
  });
  await test('accepted exchanges consume one trial unit and no writing credits', async () => {
    const accepted = await finish(firstId, first.lease_token, await revision());
    assert.equal(accepted.trial_used, 1);
    assert.equal(accepted.turn.status, 'accepted');
    assert.equal((await db.query('select ai_requests_total from profiles where id=$1', [user])).rows[0].ai_requests_total, 0);
  });
  await test('retries return the same persisted reply without a second charge', async () => {
    const cached = await begin(firstId);
    assert.equal(cached.cached, true);
    assert.equal(cached.turn.id, firstId);
    assert.equal((await finish(firstId, first.lease_token, 0)).cached, true);
    assert.equal((await db.query('select trial_used from character_chat_usage where user_id=$1', [user])).rows[0].trial_used, 1);
    assert.equal((await begin(firstId, 'different')).error, 'request_conflict');
  });
  await test('trial exhaustion is account-wide', async () => {
    await cooldown();
    const anotherProject = randomUUID(), anotherCharacter = randomUUID();
    await db.query('insert into projects values ($1,$2,0)', [anotherProject, user]);
    await db.query("insert into entities values ($1,$2,'Second character','character')", [anotherCharacter, anotherProject]);
    assert.equal((await begin(randomUUID(), 'hi', user, anotherProject, anotherCharacter, 1)).error, 'trial_exhausted');
  });
  await test('story changes block stale replies and do not spend allowance', async () => {
    const id = randomUUID(), start = await begin(id), rev = await revision();
    await db.query("update chapters set content='{\"edited\":true}' where project_id=$1", [project]);
    assert.equal((await finish(id, start.lease_token, rev)).error, 'story_changed');
    await release(id, start.lease_token);
    assert.equal((await db.query('select trial_used from character_chat_usage where user_id=$1', [user])).rows[0].trial_used, 1);
  });
  await test('an expired worker cannot commit or cancel its replacement lease', async () => {
    await cooldown();
    const id = randomUUID(), old = await begin(id);
    await db.query("update character_chat_usage set lease_until=now()-interval '1 second', last_started_at=now()-interval '5 seconds' where user_id=$1", [user]);
    const replacement = await begin(id);
    assert.notEqual(replacement.lease_token, old.lease_token);
    await release(id, old.lease_token);
    assert.equal((await finish(id, old.lease_token, await revision())).error, 'lease_expired');
    assert.equal((await finish(id, replacement.lease_token, await revision())).turn.status, 'accepted');
  });
  await test('paid and lifetime access uses neither trial allowance nor credits', async () => {
    const id = randomUUID(), start = await begin(id, 'hi', paidUser, paidProject, paidCharacter, 0);
    assert.equal(start.paid, true);
    const done = await finish(id, start.lease_token, await revision(paidProject, paidUser), paidUser, 0);
    assert.equal(done.trial_used, 0);
    await db.query("update profiles set plan='free', is_lifetime=true, subscription_status='cancelled' where id=$1", [paidUser]);
    await cooldown(paidUser);
    const next = await begin(randomUUID(), 'hi', paidUser, paidProject, paidCharacter, 0);
    assert.equal(next.paid, true);
  });
  await test('natural relationship questions retrieve older promises', async () => {
    const results = await db.query('select * from search_character_relationship($1,$2,$3)', [user, first.conversation_id, 'Do you remember what I promised you?']);
    assert.ok(results.rows.some((row) => row.id === firstId));
  });
  await test('reports invalidate state, exclude disputed recall, and enforce ownership', async () => {
    assert.equal(await rpc('report_character_turn', [other, project, character, firstId, 'memory']), false);
    const before = await revision();
    assert.equal(await rpc('report_character_turn', [user, project, character, firstId, 'memory']), true);
    assert.equal(await revision(), before + 1);
    const state = (await db.query('select story_revision from character_chat_states where conversation_id=$1', [first.conversation_id])).rows[0];
    assert.equal(Number(state.story_revision), -1);
    const matches = await db.query('select * from search_character_relationship($1,$2,$3)', [user, first.conversation_id, 'promise']);
    assert.ok(!matches.rows.some((row) => row.id === firstId));
  });
  await test('browser roles cannot forge replies, state, usage or server RPC calls', async () => {
    await db.exec('set role authenticated');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
    await assert.rejects(db.query('update character_chat_usage set trial_used=0'), /permission denied/);
    await assert.rejects(db.query('select * from character_chat_states'), /permission denied/);
    await assert.rejects(rpc('begin_character_turn', [user, project, character, randomUUID(), 'hi', 50]), /permission denied/);
    const own = await db.query('select * from character_chat_turns');
    assert.ok(own.rows.every((row) => row.user_id === user));
    await db.exec('reset role');
  });
  await test('browser row updates cannot forge subscription access or rewind revisions', async () => {
    await db.exec('set role authenticated');
    await assert.rejects(db.query('update projects set character_story_revision=0 where id=$1', [project]), /server managed/);
    await assert.rejects(db.query("update profiles set plan='hobbyist',subscription_status='active' where id=$1", [user]), /server managed/);
    await assert.rejects(db.query('update profiles set is_lifetime=true where id=$1', [user]), /server managed/);
    await db.query('update profiles set subscription_status=subscription_status where id=$1', [user]);
    await db.exec('reset role');
    const before = await revision();
    await db.exec('set role authenticated');
    await db.query("update chapters set content='{\"browser_edit\":true}' where project_id=$1", [project]);
    await db.exec('reset role');
    assert.equal(await revision(), before + 1);
  });
  await test('chapter deletion and character rename invalidate the story revision', async () => {
    const before = await revision();
    await db.query('delete from chapters where project_id=$1', [project]);
    await db.query("update entities set name='Mara Renamed' where id=$1", [character]);
    assert.equal(await revision(), before + 2);
  });
  async function outreachFixture(withRelationship = true) {
    const u = randomUUID(), p = randomUUID(), c = randomUUID(), id = randomUUID();
    await db.query('insert into auth.users values($1)', [u]);
    await db.query("insert into profiles(id,plan) values($1,'free')", [u]);
    await db.query('insert into projects values($1,$2,0)', [p,u]);
    await db.query("insert into entities values($1,$2,'June','character')", [c,p]);
    const started = await begin(id, 'Hello.', u,p,c);
    if (withRelationship) await finish(id, started.lease_token, await revision(p,u), u);
    else await release(id, started.lease_token,u);
    await db.query("update character_chat_turns set created_at=now()-interval '7 hours', accepted_at=case when status='accepted' then now()-interval '7 hours' else null end where user_id=$1", [u]);
    await db.query("update character_chat_usage set last_started_at=now()-interval '7 hours' where user_id=$1", [u]);
    return { u,p,c,conversation: started.conversation_id };
  }
  const initiate = ({u,p}, limit = 50) => rpc('begin_character_outreach', [u,p,limit]);
  const deliver = async (f, r, text = 'Want some company?') => rpc('finish_character_outreach', [f.u,r.request_id,r.lease_token,await revision(f.p,f.u),text,packet,50]);
  await test('outreach requires an accepted unreported author exchange, not merely an opened or failed chat', async () => {
    const f = await outreachFixture(false);
    assert.equal((await initiate(f)).skipped, 'not_due');
    assert.equal((await initiate({u:other,p:f.p})).skipped, 'not_found');
    const g = await outreachFixture();
    await db.query("insert into character_chat_reports(turn_id,user_id,reason) select id,$1,'memory' from character_chat_turns where user_id=$1", [g.u]);
    assert.equal((await initiate(g)).skipped, 'not_due');
  });
  await test('outreach waits six hours after the most recent accepted exchange', async () => {
    const f = await outreachFixture();
    await db.query('update character_chat_turns set accepted_at=now() where user_id=$1', [f.u]);
    assert.equal((await initiate(f)).skipped, 'not_due');
  });
  await test('outreach is an actual standalone unread message and spends neither trial nor writing credits', async () => {
    const f = await outreachFixture(), r = await initiate(f);
    assert.ok(r.lease_token);
    assert.equal((await initiate(f)).skipped, 'busy');
    const sent = await deliver(f,r);
    assert.equal(sent.turn.user_text, null);
    assert.equal(sent.turn.initiated_by_character, true);
    assert.equal(sent.turn.trial_charged, false);
    assert.equal(sent.turn.read_at, null);
    assert.equal((await db.query('select trial_used from character_chat_usage where user_id=$1', [f.u])).rows[0].trial_used, 1);
    assert.equal((await db.query('select ai_requests_total from profiles where id=$1', [f.u])).rows[0].ai_requests_total, 0);
    assert.equal((await deliver(f,r)).cached, true);
    await cooldown(f.u);
    assert.equal((await begin(r.request_id, 'Hello.', f.u,f.p,f.c)).error, 'request_conflict');
    assert.equal((await finish(r.request_id,r.lease_token,await revision(f.p,f.u),f.u)).error, 'not_found');
  });
  await test('read acknowledgements are explicit, owner-scoped, and limited to displayed message IDs', async () => {
    const f = await outreachFixture(), r = await initiate(f), sent = await deliver(f,r);
    await rpc('read_character_messages', [other,f.p,f.c,[sent.turn.id]]);
    assert.equal((await db.query('select read_at from character_chat_turns where id=$1',[sent.turn.id])).rows[0].read_at, null);
    await rpc('read_character_messages', [f.u,f.p,f.c,[randomUUID()]]);
    assert.equal((await db.query('select read_at from character_chat_turns where id=$1',[sent.turn.id])).rows[0].read_at, null);
    await rpc('read_character_messages', [f.u,f.p,f.c,[sent.turn.id]]);
    assert.ok((await db.query('select read_at from character_chat_turns where id=$1',[sent.turn.id])).rows[0].read_at);
  });
  await test('outreach cooldown is account-wide across projects and an unread message blocks later outreach', async () => {
    const f = await outreachFixture(), r = await initiate(f);
    await deliver(f,r);
    await cooldown(f.u);
    const p = randomUUID(), c = randomUUID();
    await db.query('insert into projects values($1,$2,0)',[p,f.u]);
    await db.query("insert into entities values($1,$2,'Kit','character')",[c,p]);
    assert.equal((await initiate({...f,p})).skipped, 'cooldown');
    await db.query("update character_chat_usage set outreach_attempted_at=now()-interval '2 days',outreach_sent_at=now()-interval '2 days' where user_id=$1",[f.u]);
    assert.equal((await initiate({...f,p})).skipped, 'unread');
  });
  await test('reading without replying does not invite another unsolicited message', async () => {
    const f = await outreachFixture(), r = await initiate(f), sent = await deliver(f,r);
    await rpc('read_character_messages',[f.u,f.p,f.c,[sent.turn.id]]);
    await cooldown(f.u);
    await db.query("update character_chat_usage set outreach_attempted_at=now()-interval '2 days',outreach_sent_at=now()-interval '2 days' where user_id=$1",[f.u]);
    await db.query("update character_chat_turns set accepted_at=now()-interval '2 days' where user_id=$1",[f.u]);
    assert.equal((await initiate(f)).skipped, 'not_due');
  });
  await test('a character may stay silent without creating an unread message or spending allowance', async () => {
    const f = await outreachFixture(), r = await initiate(f);
    assert.equal((await deliver(f,r,null)).skipped, 'silent');
    const usage = (await db.query('select * from character_chat_usage where user_id=$1',[f.u])).rows[0];
    assert.equal(usage.trial_used,1);
    assert.equal(usage.active_request,null);
    assert.equal(usage.outreach_sent_at,null);
    await cooldown(f.u);
    assert.equal((await initiate(f)).skipped,'cooldown');
    assert.equal((await db.query("select count(*)::int as n from character_chat_turns where user_id=$1 and initiated_by_character and status='accepted'",[f.u])).rows[0].n,0);
  });
  await test('outreach rechecks latest story revision and a stale result cannot be delivered', async () => {
    const f = await outreachFixture(), r = await initiate(f), rev = await revision(f.p,f.u);
    await db.query("update entities set name='June revised' where id=$1",[f.c]);
    assert.equal((await rpc('finish_character_outreach',[f.u,r.request_id,r.lease_token,rev,'Hello.',packet,50])).skipped,'story_changed');
    await release(r.request_id,r.lease_token,f.u);
    assert.equal((await db.query('select trial_used from character_chat_usage where user_id=$1',[f.u])).rows[0].trial_used,1);
  });
  await test('muting a character prevents scheduling and cancels in-flight outreach', async () => {
    const f = await outreachFixture();
    await db.query('update character_conversations set outreach_enabled=false where id=$1',[f.conversation]);
    assert.equal((await initiate(f)).skipped,'not_due');
    await db.query('update character_conversations set outreach_enabled=true where id=$1',[f.conversation]);
    const r = await initiate(f);
    await db.query('update character_conversations set outreach_enabled=false where id=$1',[f.conversation]);
    assert.equal((await deliver(f,r)).skipped,'not_found');
    await release(r.request_id,r.lease_token,f.u);
  });
  await test('expired trials and cancelled paid access cannot receive new outreach', async () => {
    const f = await outreachFixture();
    assert.equal((await initiate(f,1)).skipped,'access');
    await db.query("update profiles set plan='hobbyist',subscription_status='active' where id=$1",[f.u]);
    const r = await initiate(f,1);
    assert.ok(r.lease_token);
    await db.query("update profiles set subscription_status='cancelled' where id=$1",[f.u]);
    assert.equal((await rpc('finish_character_outreach',[f.u,r.request_id,r.lease_token,await revision(f.p,f.u),'Hello.',packet,1])).skipped,'access');
    await release(r.request_id,r.lease_token,f.u);
  });
  await test('outreach cannot outlive its account lease or release a replacement worker', async () => {
    const f = await outreachFixture(), old = await initiate(f);
    await db.query("update character_chat_usage set lease_until=now()-interval '1 second', last_started_at=now()-interval '5 seconds' where user_id=$1",[f.u]);
    const id = randomUUID(), next = await begin(id,'Hello again.',f.u,f.p,f.c);
    assert.ok(next.lease_token);
    assert.equal((await deliver(f,old)).skipped,'lease_expired');
    await release(old.request_id,old.lease_token,f.u);
    assert.equal((await finish(id,next.lease_token,await revision(f.p,f.u),f.u)).turn.status,'accepted');
  });
  await test('an explicit author message preempts background outreach without waiting for generation', async () => {
    const f = await outreachFixture(), old = await initiate(f);
    const id = randomUUID(), started = await begin(id,'Hello again.',f.u,f.p,f.c);
    assert.ok(started.lease_token);
    assert.equal((await deliver(f,old)).skipped,'lease_expired');
    await release(old.request_id,old.lease_token,f.u);
    assert.equal((await finish(id,started.lease_token,await revision(f.p,f.u),f.u)).turn.status,'accepted');
    assert.equal((await db.query('select status from character_chat_turns where id=$1',[old.request_id])).rows[0].status,'failed');
  });
  await test('standalone messages participate in recall without fabricating author speech, and remain reportable', async () => {
    const f = await outreachFixture(), r = await initiate(f), sent = await deliver(f,r,'Want some quiet company?');
    const found = await db.query('select * from search_character_relationship($1,$2,$3)',[f.u,f.conversation,'quiet company']);
    assert.ok(found.rows.some(t => t.id===sent.turn.id && t.user_text===null));
    assert.equal(await rpc('report_character_turn',[f.u,f.p,f.c,sent.turn.id,'personality']),true);
    assert.ok((await db.query('select read_at from character_chat_turns where id=$1',[sent.turn.id])).rows[0].read_at);
    const again = await db.query('select * from search_character_relationship($1,$2,$3)',[f.u,f.conversation,'quiet company']);
    assert.ok(!again.rows.some(t => t.id===sent.turn.id));
  });
  await test('browser roles cannot initiate, finish, mark read, or forge standalone-message preferences directly', async () => {
    await db.exec('set role authenticated');
    await assert.rejects(rpc('begin_character_outreach',[user,project,50]),/permission denied/);
    await assert.rejects(rpc('finish_character_outreach',[user,randomUUID(),randomUUID(),1,'hi',packet,50]),/permission denied/);
    await assert.rejects(rpc('read_character_messages',[user,project,character,[]]),/permission denied/);
    await assert.rejects(db.query('update character_conversations set outreach_enabled=false'),/permission denied/);
    await assert.rejects(db.query('update character_chat_turns set read_at=now()'),/permission denied/);
    await db.exec('reset role');
  });
  console.log(`\n${count} database integrity checks passed.`);
  await db.close();
})().catch(async (error) => { console.error(error); process.exitCode = 1; await db.close(); });
