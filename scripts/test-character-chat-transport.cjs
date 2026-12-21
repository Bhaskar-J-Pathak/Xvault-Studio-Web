const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ts = require(root + '/node_modules/typescript');
const file = path.join(root, 'src/lib/character-chat-transport.ts'), m = new Module(file, module);
m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
const { characterEventResponse, readCharacterResponse, characterConnectionMessage, sendCharacterMessage } = m.exports;
let count = 0;
const test = async (name, fn) => { await fn(); count++; console.log('PASS', name); };
const frame = body => 'event: result\ndata: ' + JSON.stringify({ status: 200, body }) + '\n\n';
const streamed = text => new Response(text, { headers: { 'Content-Type': 'text/event-stream' } });
(async () => {
  const request = { projectId: 'project', requestId: 'request', message: 'Hello.' };
  const saved = { id: request.requestId, user_text: request.message, reply: 'Saved, verified reply.' };
  await test('durable admission polls progress and retrieves the saved result with one POST', async () => {
    const methods=[],phases=[];let clock=0,reads=0;
    const result=await sendCharacterMessage('/chat',request,{now:()=>clock,wait:async ms=>{clock+=ms;},onProgress:p=>phases.push(p),fetcher:async(_,init)=>{
      methods.push(init.method);if(init.method==='POST')return Response.json({status:'pending',phase:'memory'},{status:202});
      if(++reads===1){clock=200000;return Response.json({status:'pending',phase:'reply'});}
      return Response.json({status:'accepted',turn:saved});
    }});
    assert.equal(result.turn.id,request.requestId);assert.equal(result.recovered,false);assert.deepEqual(methods,['POST','GET','GET']);assert.deepEqual(phases,['memory','reply']);
  });
  await test('reopening a pending request resumes with GET only',async()=>{
    const methods=[];const result=await sendCharacterMessage('/chat',request,{resume:true,fetcher:async(_,init)=>{methods.push(init.method);return Response.json({status:'accepted',turn:saved});}});
    assert.equal(result.turn.reply,saved.reply);assert.equal(result.recovered,true);assert.deepEqual(methods,['GET']);
  });
  await test('closing a resumed view stops polling without cancelling server work',async()=>{
    const controller=new AbortController();controller.abort();let requests=0;
    await assert.rejects(sendCharacterMessage('/chat',request,{resume:true,signal:controller.signal,fetcher:async()=>{requests++;return Response.json({});}}),e=>e.name==='AbortError');assert.equal(requests,0);
  });
  await test('a lost event stream recovers the original saved reply without another POST', async () => {
    const sent = []; let clock = 0;
    const result = await sendCharacterMessage('/chat', request, {
      now: () => clock, wait: async ms => { clock += ms; },
      fetcher: async (url, init) => {
        sent.push({ url, init });
        if (init.method === 'POST') return streamed(': connected\n\n');
        return Response.json(sent.length === 2 ? { status: 'pending', reply: 'UNVERIFIED' } : { status: 'accepted', turn: saved });
      },
    });
    assert.equal(result.turn.reply, saved.reply); assert.equal(result.recovered, true);
    assert.deepEqual(sent.map(r => r.init.method), ['POST', 'GET', 'GET']);
    assert.equal(sent[1].url, '/chat?projectId=project&requestId=request');
    assert.equal(sent[1].init.cache, 'no-store');
    assert.deepEqual(JSON.parse(sent[0].init.body), request);
  });
  await test('a fetch failure can recover an already committed request', async () => {
    let count = 0;
    const result = await sendCharacterMessage('/chat', request, { fetcher: async () => {
      if (++count === 1) throw new TypeError('Failed to fetch');
      return Response.json({ status: 'accepted', turn: saved });
    } });
    assert.equal(result.turn.id, request.requestId); assert.equal(count, 2);
  });
  await test('explicit application errors remain intact and do not start recovery', async () => {
    let count = 0;
    await assert.rejects(sendCharacterMessage('/chat', request, { fetcher: async () => {
      count++; return Response.json({ error: 'Your story changed.', code: 'story_changed' }, { status: 409 });
    } }), e => e.code === 'story_changed');
    assert.equal(count, 1);
  });
  await test('failed requests and mismatched saved turns never become successful replies', async () => {
    for (const status of ['failed', 'expired', 'accepted']) {
      let count = 0;
      await assert.rejects(sendCharacterMessage('/chat', request, { fetcher: async () => {
        if (++count === 1) throw new TypeError('Failed to fetch');
        return Response.json({ status, turn: { ...saved, id: 'another-request' } });
      } }));
      assert.equal(count, 2);
    }
  });
  await test('recovery has a bounded deadline and never resubmits a pending request', async () => {
    let clock = 0, posts = 0, gets = 0;
    await assert.rejects(sendCharacterMessage('/chat', request, {
      now: () => clock, wait: async ms => { clock += ms; }, fetcher: async (_, init) => {
        if (init.method === 'POST') { posts++; clock = 184999; throw new TypeError('Failed to fetch'); }
        gets++; return Response.json({ status: 'pending' });
      },
    }), /still pending/);
    assert.equal(posts, 1); assert.equal(gets, 1);
  });
  await test('recovery stops after repeated connection failures', async () => {
    let count = 0;
    await assert.rejects(sendCharacterMessage('/chat', request, { wait: async () => {}, fetcher: async () => {
      count++; throw new TypeError('Failed to fetch');
    } }), /Failed to fetch/);
    assert.equal(count, 4);
  });
  await test('existing JSON responses remain readable', async () => {
    assert.deepEqual(await readCharacterResponse(Response.json({ turn: { reply: 'Hey.' } })), { turn: { reply: 'Hey.' } });
    await assert.rejects(readCharacterResponse(Response.json({ error: 'Subscribe.', code: 'trial_exhausted' }, { status: 403 })), e => e.code === 'trial_exhausted' && e.status === 403);
  });
  await test('connection and periodic heartbeats expose no draft before work completes', async () => {
    const originalSet = global.setInterval, originalClear = global.clearInterval;
    let tick, resolve, cleared = false;
    global.setInterval = (fn, ms) => { assert.equal(ms, 10000); tick = fn; return 123; };
    global.clearInterval = handle => { assert.equal(handle, 123); cleared = true; };
    try {
      const response = characterEventResponse(() => new Promise(r => { resolve = r; }));
      const reader = response.body.getReader();
      assert.equal(new TextDecoder().decode((await reader.read()).value), ': connected\n\n');
      tick();
      assert.equal(new TextDecoder().decode((await reader.read()).value), ': keep-alive\n\n');
      assert.ok(!cleared);
      reader.releaseLock();
      resolve(Response.json({ turn: { reply: 'Verified.' } }));
      assert.equal((await readCharacterResponse(response)).turn.reply, 'Verified.');
      await new Promise(r => setImmediate(r));
      assert.ok(cleared);
    } finally { global.setInterval = originalSet; global.clearInterval = originalClear; }
  });
  await test('split frames and split UTF-8 characters survive network chunk boundaries', async () => {
    const body = { turn: { reply: '“Hello,” she said. 🌙' } };
    const bytes = new TextEncoder().encode(': keep-alive\r\n\r\n' + frame(body).replaceAll('\n', '\r\n'));
    const response = new Response(new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += 2) c.enqueue(bytes.slice(i, i + 2)); c.close(); } }), { headers: { 'Content-Type': 'text/event-stream' } });
    assert.deepEqual(await readCharacterResponse(response), body);
  });
  await test('server errors retain retry codes inside successful HTTP event streams', async () => {
    const response = characterEventResponse(async () => Response.json({ error: 'Story changed.', code: 'story_changed' }, { status: 409 }));
    await assert.rejects(readCharacterResponse(response), e => e.code === 'story_changed' && e.status === 409);
  });
  await test('a broken stream is never mistaken for an empty or successful reply', async () => {
    await assert.rejects(readCharacterResponse(streamed(': connected\n\n')), /connection ended before the reply/i);
    await assert.rejects(readCharacterResponse(streamed('event: result\ndata: {"status":200\n\n')), /incomplete response/);
    await assert.rejects(readCharacterResponse(streamed('event: result\ndata: {"status":200,"body":null}\n\n')), /invalid response/);
    await assert.rejects(readCharacterResponse(streamed('x'.repeat(200001))), /invalid response/);
  });
  await test('HTML gateway timeouts become useful errors without exposing proxy response bodies', async () => {
    await assert.rejects(readCharacterResponse(new Response('<html>private proxy diagnostics</html>', { status: 504 })), e => /timed out/i.test(e.message) && !e.message.includes('private'));
    await assert.rejects(readCharacterResponse(new Response('<html>not JSON</html>')), /incomplete response/);
  });
  await test('unexpected server exceptions do not expose exception messages to the client', async () => {
    const response = characterEventResponse(async () => { throw new Error('PRIVATE_PROVIDER_PAYLOAD'); });
    await assert.rejects(readCharacterResponse(response), e => e.status === 503 && !e.message.includes('PRIVATE_PROVIDER_PAYLOAD'));
  });
  await test('disconnecting does not cancel an already reserved operation or create a second operation', async () => {
    let resolve, finished = 0;
    const response = characterEventResponse(async () => { await new Promise(r => { resolve = r; }); finished++; return Response.json({ turn: { reply: 'Saved.' } }); });
    const reader = response.body.getReader();
    await reader.read();
    await reader.cancel();
    resolve();
    await new Promise(r => setImmediate(r));
    assert.equal(finished, 1);
  });
  await test('browser fetch errors receive connection guidance while authored errors remain intact', () => {
    assert.match(characterConnectionMessage(new TypeError('Failed to fetch')), /connection was interrupted/);
    assert.match(characterConnectionMessage(new TypeError('Load failed')), /connection was interrupted/);
    assert.equal(characterConnectionMessage(new Error('Your story changed.')), 'Your story changed.');
  });
  console.log(`\n${count} character transport checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
