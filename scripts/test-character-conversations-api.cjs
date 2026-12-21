const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ts = require(root + '/node_modules/typescript');
const file = path.join(root, 'scripts/fixtures/character-chat-legacy.ts');
const ids = { project: 'b06d8074-13ab-4be4-9d19-908a9243a537', character: '1d6646a5-ebfc-4457-aa0c-3c109f523659', request: 'eebcf2ad-5850-4c1a-af68-4ba6ba641757' };
const coreFile = path.join(root, 'src/lib/character-chat.ts');
const coreModule = new Module(coreFile, module);
coreModule._compile(ts.transpileModule(fs.readFileSync(coreFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, coreFile);
const core = coreModule.exports;
const transportFile = path.join(root, 'src/lib/character-chat-transport.ts');
const transportModule = new Module(transportFile, module);
transportModule._compile(ts.transpileModule(fs.readFileSync(transportFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, transportFile);
const transport = transportModule.exports;
const analyticsFile = path.join(root, 'src/lib/posthog-server.ts'), analyticsModule = new Module(analyticsFile, module);
analyticsModule._compile(ts.transpileModule(fs.readFileSync(analyticsFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, analyticsFile);
const diagnosticsFile = path.join(root, 'src/lib/character-chat-diagnostics.ts'), diagnosticsModule = new Module(diagnosticsFile, module);
diagnosticsModule.require = name => { assert.equal(name, './posthog-server'); return analyticsModule.exports; };
diagnosticsModule._compile(ts.transpileModule(fs.readFileSync(diagnosticsFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, diagnosticsFile);
const diagnostics = diagnosticsModule.exports;
let config, calls, prepared, generated, generatedHistory, preparedPrevious, failureEvents, readFilters, backgroundTasks;
const turn = { id: ids.request, user_text: 'Hello.', reply: 'Hello back.', story_revision: 2, created_at: '2026-12-12' };
function query(data) {
  const q = new Proxy({}, { get(_, key) {
    if (key === 'eq') return (key, value) => { readFilters.push([key, value]); return q; };
    if (key === 'then') return (fn) => Promise.resolve({ data, error: null }).then(fn);
    return () => q;
  } });
  return q;
}
const admin = {
  async rpc(name) {
    calls.push(name);
    if (name === 'begin_character_turn') return { data: config.begin ?? { conversation_id: 'conversation', lease_token: 'token' }, error: config.beginError ?? null };
    if (name === 'character_story_snapshot') return { data: { revision: 2, chapters: [] }, error: null };
    if (name === 'search_character_relationship') return { data: [], error: null };
    if (name === 'finish_character_turn') return { data: config.finish ?? { turn, paid: false, trial_used: 1 }, error: null };
    return { data: null, error: null };
  },
  from(table) {
    if (table === 'character_chat_states') return query(config.state ?? null);
    if (table === 'character_chat_turns') return query(Object.hasOwn(config, 'lookup') ? config.lookup : config.history ?? []);
    if (table === 'character_conversations') return query(config.noConversation ? null : { id: 'conversation' });
    if (table === 'character_chat_usage') return query(config.usage ?? null);
    if (table === 'character_chat_reports') return query(config.reports ?? []);
    throw new Error('Unexpected table ' + table);
  },
};
const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(root);
const original = m.require.bind(m);
m.require = (name) => {
  if (name === 'next/server') return { after: task => { backgroundTasks.push(task); } };
  if (name === '@/lib/auth') return { createServiceClient: () => admin };
  if (name === '@/lib/character-chat') return core;
  if (name === '@/lib/character-chat-transport') return transport;
  if (name === '@/lib/character-chat-diagnostics') return diagnostics;
  if (name === '@/lib/posthog-server') return { captureServerEvent: async (userId, event, properties) => {
    failureEvents.push({ userId, event, properties });
    if (config.analyticsFailure) throw new Error('Analytics unavailable');
  } };
  if (name === '@/lib/character-chat-server') return {
    characterUUID: (value) => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value),
    characterOwner: async () => config.ownerError ? { error: Response.json({ error: 'Not found' }, { status: 404 }) } : {
      user: { id: 'user' }, project: { id: ids.project }, db: { from: () => query({ name: 'Mara' }) },
    },
    characterServiceError: (_, __, requestId) => Response.json({ error: 'Unavailable', request_id: requestId }, { status: 503 }),
  };
  if (name === '@/lib/character-chat-ai') return {
    characterStoryFingerprint: () => 'current-prose-digest',
    prepareCharacterPacket: async (_, __, previous) => { prepared++; preparedPrevious = previous; if (config.preparationError) throw new Error(config.preparationError); return { version: core.CHARACTER_PACKET_VERSION, name: 'Mara', facts: [], changes: [], previous_facts: [] }; },
    generateCharacterReply: async (_, history) => {
      generated++; generatedHistory = history;
      if (config.generationGate) await config.generationGate;
      if (config.modelError) throw new Error(config.modelError);
      if (config.modelFailure) throw new Error('The reply could not be verified. Please try again; your allowance has not been used.');
      return 'Hello back.';
    },
  };
  return original(name);
};
m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
const POST = m.exports.POST;
const GET = m.exports.GET;
async function recover(requestId = ids.request) {
  const nextUrl = new URL(`http://localhost/api/studio/characters/${ids.character}/chat?projectId=${ids.project}&requestId=${requestId}`);
  return GET({ nextUrl }, { params: Promise.resolve({ characterId: ids.character }) });
}
async function send(overrides = {}, streaming = false) {
  return POST(new Request('http://localhost/api/studio/characters/' + ids.character + '/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(streaming ? { Accept: 'text/event-stream' } : {}) }, body: JSON.stringify({ projectId: ids.project, requestId: ids.request, message: 'Hello.', ...overrides }) }), { params: Promise.resolve({ characterId: ids.character }) });
}
let passed = 0;
async function test(name, fn) {
  config = {}; calls = []; readFilters = []; backgroundTasks = []; prepared = generated = 0; generatedHistory = []; preparedPrevious = undefined; failureEvents = [];
  await fn(); passed++; console.log('PASS', name);
}
(async () => {
  await test('request recovery enforces project ownership before looking up a turn', async () => {
    config.ownerError = true;
    assert.equal((await recover()).status, 404);
    assert.deepEqual(readFilters, []);
    assert.equal((await recover('invalid')).status, 400);
    assert.equal(prepared + generated, 0);
  });
  await test('saved reply recovery is scoped to the exact owner, project, character, conversation and request', async () => {
    config.lookup = { ...turn, status: 'accepted' };
    const response = await recover(), body = await response.json();
    assert.equal(body.status, 'accepted');
    assert.equal(body.turn.reply, turn.reply);
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    for (const pair of [['project_id', ids.project], ['character_id', ids.character], ['user_id', 'user'], ['id', ids.request], ['conversation_id', 'conversation']])
      assert.ok(readFilters.some(filter => JSON.stringify(filter) === JSON.stringify(pair)));
    assert.deepEqual(calls, [], 'Recovery must not reserve, generate, commit, or charge');
    assert.equal(prepared + generated, 0);
  });
  await test('pending, failed and expired lookups never disclose a provisional reply', async () => {
    config.lookup = { ...turn, status: 'pending', reply: 'PRIVATE_DRAFT' };
    config.usage = { active_request: ids.request, lease_until: new Date(Date.now() + 60000).toISOString() };
    assert.deepEqual(await (await recover()).json(), { status: 'pending' });
    config.usage.lease_until = new Date(Date.now() - 1000).toISOString();
    assert.deepEqual(await (await recover()).json(), { status: 'expired' });
    config.lookup.status = 'failed';
    assert.deepEqual(await (await recover()).json(), { status: 'failed' });
    assert.deepEqual(calls, []);
  });
  await test('unknown conversations and requests cannot return another saved reply', async () => {
    config.noConversation = true;
    assert.equal((await recover()).status, 404);
    config.noConversation = false; config.lookup = null;
    config.history = null;
    assert.equal((await recover()).status, 404);
    assert.equal(prepared + generated, 0);
  });
  await test('invalid requests never reserve usage or call models', async () => {
    assert.equal((await send({ message: ' ' })).status, 400);
    assert.equal((await send({ message: 'x'.repeat(4001) })).status, 400);
    assert.deepEqual(calls, []);
  });
  await test('project ownership is checked before reservation or model access', async () => {
    config.ownerError = true;
    assert.equal((await send()).status, 404);
    assert.deepEqual(calls, []);
  });
  await test('exhausted trials never call a model', async () => {
    config.begin = { error: 'trial_exhausted' };
    assert.equal((await send()).status, 403);
    assert.equal(generated, 0);
  });
  await test('cached retries return persisted replies without generating or charging again', async () => {
    config.begin = { cached: true, turn };
    const response = await send();
    assert.equal((await response.json()).turn.id, turn.id);
    assert.deepEqual(calls, ['begin_character_turn']);
    assert.equal(prepared, 0);
  });
  await test('only accepted replies reach the finish transaction and browser', async () => {
    const response = await send();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).access.remaining, 49);
    assert.equal(prepared, 1);
    assert.equal(generated, 1);
    assert.ok(calls.includes('finish_character_turn'));
    assert.ok(!calls.includes('abort_character_turn'));
    assert.ok(!calls.some((name) => /credit|quota|ai_request/.test(name)));
  });
  await test('stream connects before generation completes and holds its reservation until the verified reply is saved', async () => {
    let resolve;
    config.generationGate = new Promise(r => { resolve = r; });
    const response = await send({}, true);
    assert.match(response.headers.get('Content-Type'), /text\/event-stream/);
    const reader = response.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /^: connected/);
    assert.ok(!calls.includes('finish_character_turn'));
    assert.ok(!calls.includes('abort_character_turn'));
    reader.releaseLock();
    resolve();
    const body = await transport.readCharacterResponse(response);
    assert.equal(body.turn.id, turn.id);
    assert.equal(body.access.remaining, 49);
    assert.ok(calls.includes('finish_character_turn'));
    assert.ok(!calls.includes('abort_character_turn'));
  });
  await test('a disconnected stream keeps the original operation registered through persistence and cleanup', async () => {
    let resolve;
    config.generationGate = new Promise(r => { resolve = r; });
    const response = await send({}, true);
    assert.equal(backgroundTasks.length, 1);
    const reader = response.body.getReader();
    await reader.read(); await reader.cancel();
    assert.ok(!calls.includes('finish_character_turn'));
    resolve(); await backgroundTasks[0];
    assert.ok(calls.includes('finish_character_turn'));
    assert.equal(generated, 1);
    assert.ok(!calls.includes('abort_character_turn'));
  });
  await test('streamed verification failures release the reservation and never expose a draft', async () => {
    config.modelFailure = true;
    const response = await send({}, true);
    await assert.rejects(transport.readCharacterResponse(response), /could not be verified/);
    assert.ok(!calls.includes('finish_character_turn'));
    assert.ok(calls.includes('abort_character_turn'));
  });
  await test('streamed stale-story errors retain their retry code', async () => {
    config.finish = { error: 'story_changed' };
    await assert.rejects(transport.readCharacterResponse(await send({}, true)), error => error.code === 'story_changed');
    assert.ok(calls.includes('abort_character_turn'));
  });
  await test('deadline failures become explicit retryable errors rather than an unexplained disconnection', async () => {
    config.modelError = 'Character preparation timed out';
    await assert.rejects(transport.readCharacterResponse(await send({}, true)), error => error.status === 504 && error.code === 'preparation_timeout');
    assert.ok(!calls.includes('finish_character_turn'));
    assert.ok(calls.includes('abort_character_turn'));
  });
  await test('provider failures record only safe codes and stage with the retry request ID', async () => {
    config.preparationError = 'Vertex generate [gemini-2.5-pro] failed (429): PRIVATE_PROVIDER_BODY';
    const response = await send();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).request_id, ids.request);
    assert.equal(failureEvents.length, 1);
    const diagnostic = failureEvents[0];
    assert.equal(diagnostic.userId, 'user');
    assert.equal(diagnostic.event, 'character_chat_failed');
    assert.equal(diagnostic.properties.stage, 'memory_prepare');
    assert.equal(diagnostic.properties.request_id, ids.request);
    assert.equal(diagnostic.properties.provider_status, 429);
    assert.equal(diagnostic.properties.category, 'quota');
    assert.ok(diagnostic.properties.elapsed_ms >= 0);
    assert.ok(!JSON.stringify(diagnostic).includes('PRIVATE_PROVIDER_BODY'));
    assert.ok(calls.includes('abort_character_turn'));
    assert.ok(!calls.includes('finish_character_turn'));
  });
  await test('reservation database failures retain a technical code without exporting database details', async () => {
    config.beginError = { code: 'PGRST202', message: 'PRIVATE_DATABASE_BODY', details: 'PRIVATE_QUERY' };
    assert.equal((await send()).status, 503);
    assert.equal(failureEvents[0].properties.stage, 'reservation');
    assert.equal(failureEvents[0].properties.database_code, 'PGRST202');
    assert.equal(failureEvents[0].properties.category, 'database');
    assert.ok(!JSON.stringify(failureEvents).includes('PRIVATE'));
    assert.equal(prepared, 0);
  });
  await test('memory validation failures have specific safe codes rather than unknown categories', async () => {
    config.preparationError = 'Unsupported revision memory';
    assert.equal((await send()).status, 503);
    assert.equal(failureEvents[0].properties.stage, 'memory_prepare');
    assert.equal(failureEvents[0].properties.error_code, 'unsupported_revision_memory');
    assert.equal(failureEvents[0].properties.category, 'invalid_response');
    assert.deepEqual(diagnostics.characterFailureDetails(new Error('PRIVATE_OUTPUT')), { category: 'unknown' });
    assert.ok(calls.includes('abort_character_turn'));
    assert.ok(!calls.includes('finish_character_turn'));
  });
  await test('coverage diagnostics expose only allowlisted reasons and no reviewer content', async () => {
    const error = Object.assign(new Error('Invalid character coverage check'), { character_step: 'knowledge_audit', coverage_reason: 'unanchored_gap_quote', reviewer_text: 'PRIVATE' });
    assert.deepEqual(diagnostics.characterFailureDetails(error), { category: 'invalid_response', error_code: 'invalid_coverage_check', character_step: 'knowledge_audit', coverage_reason: 'unanchored_gap_quote' });
    error.coverage_reason = 'PRIVATE';
    assert.ok(!JSON.stringify(diagnostics.characterFailureDetails(error)).includes('PRIVATE'));
    assert.ok(!JSON.stringify(diagnostics.characterFailureDetails({ coverage_reason: 'unanchored_gap_quote' })).includes('coverage_reason'));
  });
  await test('analytics failure cannot prevent a streamed error or release of the reserved turn', async () => {
    config.modelError = 'PRIVATE_MODEL_FAILURE'; config.analyticsFailure = true;
    await assert.rejects(transport.readCharacterResponse(await send({}, true)), error => error.status === 503 && !error.message.includes('PRIVATE'));
    assert.equal(failureEvents[0].properties.stage, 'reply_generation');
    assert.ok(calls.includes('abort_character_turn'));
    assert.ok(!calls.includes('finish_character_turn'));
    assert.deepEqual(diagnostics.characterFailureDetails({ code: 'PRIVATE_CONTENT', message: 'PRIVATE' }), { category: 'unknown' });
  });
  await test('oversized-story messages survive streamed delivery without truncating or charging', async () => {
    config.preparationError = 'This manuscript is larger than the current character-memory limit of 1,500,000 text characters. Your story has not been truncated.';
    await assert.rejects(transport.readCharacterResponse(await send({}, true)), /1,500,000 text characters/);
    assert.equal(generated, 0);
    assert.ok(!calls.includes('finish_character_turn'));
    assert.ok(calls.includes('abort_character_turn'));
  });
  await test('streaming clients can recover cached replies through the existing JSON protocol', async () => {
    config.begin = { cached: true, turn };
    assert.equal((await transport.readCharacterResponse(await send({}, true))).turn.id, turn.id);
    assert.equal(generated, 0);
    assert.deepEqual(calls, ['begin_character_turn']);
  });
  await test('a current saved packet is reused without re-extracting the manuscript', async () => {
    config.state = { story_revision: 2, packet: { version: core.CHARACTER_PACKET_VERSION, name: 'Mara', facts: [], changes: [], previous_facts: [] } };
    assert.equal((await send()).status, 200);
    assert.equal(prepared, 0);
    assert.equal(generated, 1);
  });
  await test('formatting-only revisions reuse exact prose knowledge and return preparation timing', async () => {
    config.state = { story_revision: 1, packet: { version: core.CHARACTER_PACKET_VERSION, name: 'Mara', facts: [], changes: [], previous_facts: [], source_digest: 'current-prose-digest' } };
    const response = await send();
    assert.equal(response.status, 200);
    assert.equal(prepared, 0);
    assert.match(response.headers.get('Server-Timing'), /character_prepare;dur=\d+, character_reply;dur=\d+/);
  });
  await test('prose changes, reports, old packets and renamed characters still rebuild knowledge', async () => {
    for (const [revision, name, digest] of [[1, 'Mara', 'old-prose'], [-1, 'Mara', 'current-prose-digest'], [1, 'Mara', undefined], [2, 'Someone else', 'current-prose-digest']]) {
      config.state = { story_revision: revision, packet: { version: core.CHARACTER_PACKET_VERSION, name, facts: [], changes: [], previous_facts: [], source_digest: digest } };
      const before = prepared;
      assert.equal((await send()).status, 200);
      assert.equal(prepared, before + 1);
    }
  });
  await test('old policy and contaminated current caches rebuild despite matching revisions and digests', async () => {
    const safe = { id: 'f1', kind: 'experience', text: 'Finn is alive.', chapter_id: 'one', quote: 'Finn returned alive.', access: 'Mara saw him return.' };
    const warning = 'Mara did not learn about the amber key.';
    const bad = { ...safe, id: 'f2', text: warning, quote: warning, access: 'Mara knows what she did not learn.' };
    const safeChange = { text: 'The writer revised Finn dying into Finn surviving.', before_ids: ['f1'], after_ids: ['f1'] };
    for (const version of [1, 2, core.CHARACTER_PACKET_VERSION]) {
      config.state = { story_revision: 2, packet: { version, name: 'Mara', facts: [safe, bad], previous_facts: [bad], changes: [safeChange], source_digest: 'current-prose-digest' } };
      const before = prepared;
      assert.equal((await send()).status, 200);
      assert.equal(prepared, before + 1);
      assert.deepEqual(preparedPrevious.facts, [safe]);
      assert.deepEqual(preparedPrevious.previous_facts, []);
      assert.deepEqual(preparedPrevious.changes, [safeChange]);
    }
    config.state = { story_revision: 2, packet: { version: 1, name: 'Mara', facts: [safe], previous_facts: [], changes: [safeChange], source_digest: 'current-prose-digest' } };
    const before = prepared;
    assert.equal((await send()).status, 200);
    assert.equal(prepared, before + 1, 'Even a clean version-1 cache needs the new personal-visibility policy');
  });
  await test('a matching version-2 cache must rebuild even when revision and prose digest match', async () => {
    config.state = { story_revision: 2, packet: { version: 2, name: 'Mara', facts: [], previous_facts: [], changes: [], source_digest: 'current-prose-digest' } };
    assert.equal((await send()).status, 200);
    assert.equal(prepared, 1);
    assert.equal(preparedPrevious.version, 2, 'Clean earlier memories remain available during rebuilding');
  });
  await test('an incomplete preparation cannot be saved or charged', async () => {
    config.preparationError = 'Character memory could not be refreshed completely. Please try again; your allowance has not been used.';
    assert.equal((await send()).status, 422);
    assert.ok(calls.includes('abort_character_turn'));
    assert.ok(!calls.includes('finish_character_turn'));
    assert.equal(generated, 0);
  });
  await test('unverified replies release the reservation and never finish or consume usage', async () => {
    config.modelFailure = true;
    const response = await send();
    assert.equal(response.status, 422);
    assert.ok(calls.includes('abort_character_turn'));
    assert.ok(!calls.includes('finish_character_turn'));
  });
  await test('a story change before commit withholds the generated reply', async () => {
    config.finish = { error: 'story_changed' };
    const response = await send();
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'story_changed');
    assert.ok(calls.includes('abort_character_turn'));
  });
  await test('disputed exchanges are excluded from prompt history', async () => {
    config.history = [{ ...turn, id: 'disputed' }, { ...turn, id: 'valid' }];
    config.reports = [{ turn_id: 'disputed' }];
    assert.equal((await send()).status, 200);
    assert.deepEqual(generatedHistory.map((row) => row.id), ['valid']);
  });
  console.log(`\n${passed} API flow checks passed.`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
