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
async function test(name, fn) { await fn(); count++; console.log('PASS', name); await db.exec("update character_work set status='queued',lease_until=null,lease_token=null where status='running'"); }
async function rpc(name, args) {
  const result = await db.query(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) as value`, args);
  return result.rows[0].value;
}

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
  async function fixture() {
    const u=randomUUID(),p=randomUUID(),c=randomUUID(),id=randomUUID();
    await db.query('insert into auth.users values($1)',[u]);
    await db.query("insert into profiles(id,plan) values($1,'free')",[u]);
    await db.query('insert into projects values($1,$2,0)',[p,u]);
    await db.query("insert into entities values($1,$2,'Arthur','character')",[c,p]);
    await db.query("insert into chapters(project_id,title,position,content) values($1,'One',0,'{}')",[p]);
    return {u,p,c,id};
  }
  const queue=(f,text='Hey')=>rpc('queue_character_message',[f.u,f.p,f.c,f.id,text,50]);
  const claim=id=>rpc('claim_character_work',[id]);
  const done=(j,result)=>rpc('complete_character_work',[j.id,j.lease_token,result]);
  const memoryResult={policy:'indexed-personal-v1',facts:[],packet};
  async function readyMemory(f) { await queue(f); const m=await claim(f.id); assert.equal(m.kind,'memory'); assert.equal((await done(m,memoryResult)).ok,true); return m; }
  await test('admission is idempotent and binds request ID to exact owner, character and message',async()=>{
    const f=await fixture(); assert.equal((await queue(f)).id,f.id);
    assert.equal((await queue(f)).id,f.id);
    assert.equal((await queue(f,'Different')).error,'request_conflict');
    assert.equal((await queue({...f,u:other})).error,'request_conflict');
    assert.equal((await queue({...f,id:randomUUID()})).error,'busy');
    assert.equal((await db.query('select count(*)::int as n from character_chat_turns where id=$1',[f.id])).rows[0].n,1);
  });
  await test('a pending message cannot publish or charge while waiting for memory',async()=>{
    const f=await fixture(); await queue(f); const m=await claim(f.id); assert.equal(m.kind,'memory');
    assert.equal((await claim(f.id)),null);
    assert.equal((await db.query('select trial_used from character_chat_usage where user_id=$1',[f.u])).rows[0].trial_used,0);
    assert.equal((await db.query('select reply from character_chat_turns where id=$1',[f.id])).rows[0].reply,null);
  });
  await test('approved memory is published independently and survives a failed reply',async()=>{
    const f=await fixture(); const m=await readyMemory(f);
    assert.equal((await db.query('select packet from character_chat_states where conversation_id=$1',[m.conversation_id])).rows[0].packet.name,'Mara');
    assert.ok(!('snapshot' in (await db.query('select payload from character_work where id=$1',[m.id])).rows[0].payload),'Finished jobs release full manuscript snapshots');
    const chat=await claim(f.id); assert.equal(chat.kind,'chat');
    await rpc('release_character_work',[chat.id,chat.lease_token,'reply_unverified',false,false]);
    assert.equal((await db.query('select status from character_work where id=$1',[m.id])).rows[0].status,'ready');
    assert.equal((await db.query('select trial_used from character_chat_usage where user_id=$1',[f.u])).rows[0].trial_used,0);
  });
  await test('accepted message is committed once and spends no prose credits',async()=>{
    const f=await fixture(); await readyMemory(f); const chat=await claim(f.id);
    assert.equal((await done(chat,{reply:'Hey back.'})).ok,true);
    assert.equal((await done(chat,{reply:'Duplicate'})).cached,true);
    assert.equal((await queue(f)).status,'ready');
    const usage=(await db.query('select trial_used from character_chat_usage where user_id=$1',[f.u])).rows[0]; assert.equal(usage.trial_used,1);
    assert.equal((await db.query('select ai_requests_total from profiles where id=$1',[f.u])).rows[0].ai_requests_total,0);
    assert.equal((await db.query('select reply from character_chat_turns where id=$1',[f.id])).rows[0].reply,'Hey back.');
  });
  await test('checkpoints survive process loss and an old worker cannot publish or cancel a replacement',async()=>{
    const f=await fixture(); await queue(f); const old=await claim(f.id);
    assert.equal(await rpc('checkpoint_character_work',[old.id,old.lease_token,'a'.repeat(64),{approved:['x']},'knowledge_audit']),true);
    await db.query("update character_work set lease_until=now()-interval '1 second' where id=$1",[old.id]);
    const replacement=await claim(f.id); assert.notEqual(replacement.lease_token,old.lease_token); assert.deepEqual(replacement.checkpoints['a'.repeat(64)],{approved:['x']});
    assert.equal((await done(old,memoryResult)).error,'lease_expired');
    assert.equal(await rpc('release_character_work',[old.id,old.lease_token,'old_worker',false,false]),false);
    assert.equal((await done(replacement,memoryResult)).ok,true);
  });
  await test('mid-build edits rebase the waiting message onto the new revision',async()=>{
    const f=await fixture(); await queue(f); const old=await claim(f.id);
    await db.query("update chapters set title='Changed' where project_id=$1",[f.p]);
    assert.equal(await rpc('checkpoint_character_work',[old.id,old.lease_token,'b'.repeat(64),{stage:'old'},'extraction']),false);
    assert.equal((await done(old,memoryResult)).error,'story_changed');
    await rpc('release_character_work',[old.id,old.lease_token,'story_changed',false,false]);
    const chat=(await db.query('select * from character_work where id=$1',[f.id])).rows[0]; assert.notEqual(chat.memory_id,old.id);
    const next=await claim(f.id); assert.equal(next.id,chat.memory_id); assert.ok(Number(next.target_revision)>Number(old.target_revision));
    assert.equal((await done(next,memoryResult)).ok,true);
  });
  await test('mid-reply edits cannot publish stale state and rebase preserves the original message',async()=>{
    const f=await fixture(); await readyMemory(f); const chat=await claim(f.id);
    await db.query("update chapters set title='New present' where project_id=$1",[f.p]);
    assert.equal((await done(chat,{reply:'Old reply'})).error,'story_changed');
    await rpc('release_character_work',[chat.id,chat.lease_token,'story_changed',false,false]);
    const updated=(await db.query('select * from character_work where id=$1',[f.id])).rows[0]; assert.equal(updated.status,'queued'); assert.equal(updated.payload.message,'Hey');
    assert.equal((await db.query('select reply from character_chat_turns where id=$1',[f.id])).rows[0].reply,null);
  });
  await test('bounded failed preparation terminates dependent requests without charging',async()=>{
    const f=await fixture(); await queue(f); const m=await claim(f.id);
    await rpc('release_character_work',[m.id,m.lease_token,'invalid_response',false,false]);
    await claim(f.id);
    assert.equal((await db.query('select status from character_work where id=$1',[f.id])).rows[0].status,'failed');
    assert.equal((await db.query('select status from character_chat_turns where id=$1',[f.id])).rows[0].status,'failed');
    assert.equal((await db.query('select trial_used from character_chat_usage where user_id=$1',[f.u])).rows[0].trial_used,0);
  });
  await test('expiry and cancellation are rechecked at the actual allowance transaction',async()=>{
    const f=await fixture(); await readyMemory(f); const chat=await claim(f.id);
    await db.query('update character_chat_usage set trial_used=50 where user_id=$1',[f.u]);
    assert.equal((await done(chat,{reply:'Must not publish'})).error,'trial_exhausted');
    assert.equal((await db.query('select reply from character_chat_turns where id=$1',[f.id])).rows[0].reply,null);
  });
  await test('optional outreach never competes with a queued explicit author message',async()=>{
    const f=await fixture(); await queue(f);
    assert.equal((await rpc('begin_character_outreach',[f.u,f.p,50])).skipped,'busy');
  });
  await test('story revisions persist a dirty marker without invoking any model or queue snapshot',async()=>{
    const f=await fixture(); await db.query("update chapters set title='Dirty' where project_id=$1",[f.p]);
    assert.equal((await db.query('select count(*)::int as n from character_dirty_projects where project_id=$1',[f.p])).rows[0].n,1);
    assert.equal((await db.query('select count(*)::int as n from character_work where project_id=$1',[f.p])).rows[0].n,0);
  });
  await test('rollout status fails closed when hosted worker extensions are unavailable',async()=>{
    const health=await rpc('character_worker_status',[]);
    assert.equal(health.schema_version,51);assert.equal(health.ready,false);assert.equal(health.extensions_ready,false);
    assert.ok(!('token' in health));
  });
  await test('browser roles cannot read private checkpoints or invoke worker/configuration RPCs',async()=>{
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select * from character_work'),/permission denied/);
    await assert.rejects(db.query('select * from character_worker_config'),/permission denied/);
    await assert.rejects(rpc('claim_character_work',[null]),/permission denied/);
    await assert.rejects(rpc('character_worker_status',[]),/permission denied/);
    await assert.rejects(rpc('queue_character_memory',[user,project,character,50]),/permission denied/);
    await assert.rejects(rpc('configure_character_worker',['https://example.com/api/internal/character-worker','a'.repeat(64)]),/permission denied/);
    await db.exec('reset role');
  });
  console.log(`\n${count} durable queue checks passed.`); await db.close();
})().catch(async error=>{console.error(error);process.exitCode=1;await db.close();});
