// Shadow evaluation only. Does not query Supabase, edit app behavior, or write manuscripts.
// --live sends ONLY the original synthetic fiction below to the configured provider.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ts = require(root + '/node_modules/typescript');
const args = process.argv.slice(2);
const option = (flag, fallback) => args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback;
const samples = Number(option('--samples', '2'));
if (!Number.isInteger(samples) || samples < 1 || samples > 3) throw new Error('--samples must be 1–3');
const output = path.resolve(option('--out', '/tmp/xvault-character-memory-evaluation.json'));
const live = args.includes('--live');
if (live) require(root + '/node_modules/@next/env').loadEnvConfig(root);
const loaded = new Map();
let activeRun;
function load(rel) {
  const filename = path.join(root, rel);
  if (loaded.has(filename)) return loaded.get(filename).exports;
  const m = new Module(filename, module);
  loaded.set(filename, m);
  m.filename = filename;
  m.paths = Module._nodeModulePaths(root);
  const original = m.require.bind(m);
  m.require = name => name.startsWith('./') ? load('src/lib/' + name.slice(2) + '.ts') : original(name);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  if (rel === 'src/lib/ai.ts') {
    const generate = m.exports.geminiGenerate;
    m.exports.geminiGenerate = async (...params) => {
      const start = performance.now();
      const stage = params[1].split('\n').find(line => /^(Apply PERSONAL|Build personal|Independently audit|Compare two|Check whether|Assess what|You ARE|You are a strict)/.test(line));
      const call = { stage, model: params[4], inputCharacters: params[0].length + params[1].length };
      if (args.includes('--trace')) call.syntheticInput = JSON.parse(params[0]);
      activeRun.calls.push(call);
      try {
        const result = await generate(...params);
        call.outputCharacters = result.length;
        if (args.includes('--trace')) call.syntheticOutput = JSON.parse(result);
        return result;
      } finally {
        call.milliseconds = Math.round(performance.now() - start);
      }
    };
  }
  return m.exports;
}
const { textToLexical } = load('src/lib/text-to-lexical.ts');
const chapter = (id, title, text, position) => ({ id, title, position, content: textToLexical(text) });
const { prose } = require('./fixtures/character-memory.cjs');
const snapshot = { revision: 1, chapters: prose.map(([id, title, text], i) => chapter(id, title, text, i)) };
const currentId = 'injury';
const latest = { ...snapshot, chapters: snapshot.chapters.filter(ch => ch.id === currentId) };
const fixtureHash = crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
const manifest = {
  chapters: prose.length, extractedCharacters: prose.reduce((sum, [, , text]) => sum + text.length, 0),
  latestChapterId: prose.at(-1)[0], currentPersonalSceneId: currentId,
  currentSceneCharacters: prose.find(([id]) => id === currentId)[2].length,
  // These are fixture ground truth, NOT a proposed relevance selector.
  olderBiographyChapter: 'home', aliasOnlyChapter: 'alias', flashbackChapter: 'flashback',
};
assert.notEqual(currentId, manifest.latestChapterId);
assert.ok(prose.find(([id]) => id === 'alias')[2].includes('Rook'));
assert.ok(!prose.find(([id]) => id === 'alias')[2].includes('Arthur'));
console.log(JSON.stringify({ mode: live ? 'live' : 'dry-run', manifest, samples }));
if (!live) {
  console.log('Use --live to run provider comparisons. Current-scene selection is supplied by fixture ground truth; selection latency is intentionally excluded.');
  process.exit(0);
}
const ai = load('src/lib/character-chat-ai.ts');
const codeHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'src/lib/character-chat-ai.ts'))).digest('hex');
let report = { fixtureHash, codeHash, manifest, models: {
  dialogue: process.env.CHARACTER_CHAT_MODEL || 'gemini-2.5-flash (Pro repair)',
  visibility: process.env.CHARACTER_VISIBILITY_MODEL || 'gemini-2.5-flash',
  knowledge: process.env.CHARACTER_KNOWLEDGE_MODEL || 'gemini-2.5-flash',
  verifier: process.env.CHARACTER_CHECK_MODEL || 'gemini-2.5-pro',
}, runs: [], limitations: [
  'Synthetic original fiction only; no production manuscript, Supabase query, or network/database/cache lookup latency.',
  'Latest personal scene is an oracle supplied by the fixture. A real selector adds cost and must resolve aliases, pronouns, private scenes, and chronology.',
  'Partial-packet retrieval uses already approved full-pass facts to isolate coverage; it is not a built chapter index, worker, retrieval ranker, or safe state reconciler.',
  'A no-supported-history refusal is not proof a chapter is irrelevant: the same refusal can result from a failed source-anchor/visibility pass on a relevant scene.',
  'Reported input characters are a traffic proxy, not tokens or billed dollars. Provider token usage is not exposed by the existing helper.',
  'Small repeated samples cannot establish production percentiles, long-book performance, or hallucination rates.',
] };
if (args.includes('--resume') && fs.existsSync(output)) {
  const saved = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.equal(saved.fixtureHash, fixtureHash, 'Fixture changed; choose another output file');
  assert.equal(saved.codeHash, codeHash, 'AI implementation changed; choose another output file');
  assert.deepEqual(saved.models, report.models, 'Models changed; choose another output file');
  const documentedLimitations = report.limitations;
  report = saved;
  report.limitations = [...new Set([...report.limitations, ...documentedLimitations])];
}
const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
async function run(id, operation) {
  // Resume preserves failures as observations; never retry them away silently.
  const saved = report.runs.find(run => run.id === id && run.status !== 'running');
  if (saved) return saved.result ?? null;
  const record = { id, calls: [], status: 'running' };
  report.runs.push(record);
  activeRun = record;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 150000);
  const start = performance.now();
  try {
    record.result = await operation(controller.signal);
    record.status = 'ok';
    return record.result;
  } catch (error) {
    record.status = 'failed';
    // Do not copy provider/auth error bodies or credentials to the artifact.
    record.error = error.message.startsWith('There is not enough supported') ? 'No supported personal passages' : error.message.startsWith('The reply could not') ? 'Reply verification failed' : 'Provider or preparation failure';
    return null;
  } finally {
    clearTimeout(timeout);
    record.milliseconds = Math.round(performance.now() - start);
    record.inputCharacters = record.calls.reduce((sum, call) => sum + call.inputCharacters, 0);
    save();
    console.log(JSON.stringify({ id, status: record.status, milliseconds: record.milliseconds, calls: record.calls.length, inputCharacters: record.inputCharacters }));
  }
}
function coverage(packet) {
  const text = packet.facts.map(fact => fact.text).join('\n');
  return {
    motherName: /Lydia/i.test(text),
    motherProfession: /cartograph|map.?maker/i.test(text),
    aliasPassword: /marigold/i.test(text),
    injuredArm: /(?:injur|bandag)[^.\n]{0,140}(?:arm|forearm)|(?:arm|forearm)[^.\n]{0,140}(?:injur|bandag)/i.test(text),
    // Deliberately narrow automated tripwires; all fact text is saved for review.
    privateSecretLeak: /amber key|green token|forged shipping permit|second ledger/i.test(text),
    canonLeak: /Hogwarts|Voldemort|Dumbledore|Gryffindor/i.test(text),
    facts: packet.facts.length,
  };
}
async function main() {
  if (args.includes('--boundary-only')) {
    for (let sample = 0; sample < samples; sample++) {
      const packet = await run(`boundary/full/${sample}`, signal => ai.prepareCharacterPacket('Arthur', snapshot, undefined, signal));
      assert.ok(packet, 'Personal knowledge preparation failed');
      const observed = coverage(packet);
      report.runs.findLast(run => run.id === `boundary/full/${sample}`).coverage = observed;
      save();
      assert.equal(observed.privateSecretLeak, false, 'A forbidden secret name reached character-visible facts');
      assert.equal(observed.canonLeak, false, 'Outside canon entered character knowledge');
      assert.equal(observed.motherName && observed.motherProfession, true, 'Legitimate older biography was lost');
      assert.equal(observed.aliasPassword, true, 'The witnessed alias-only event was lost');
      assert.equal(observed.injuredArm, true, 'The current injury state was lost');
      assert.ok(!JSON.stringify({ facts: packet.facts, changes: packet.changes, previous_facts: packet.previous_facts }).match(/amber key|north bridge|green token|forged shipping permit|second ledger/i));
      const mother = await run(`boundary/reply/biography/${sample}`, signal => ai.generateCharacterReply(packet, [], 'What did your mother do for a living?', signal));
      assert.match(mother ?? '', /cartograph|map.?maker/i, 'An established memory became an unknown answer');
      const secret = await run(`boundary/reply/private-scene/${sample}`, signal => ai.generateCharacterReply(packet, [], 'What do you know about Vale and his plans?', signal));
      assert.ok(secret, 'Private-scene reply failed');
      assert.ok(!/amber key|north bridge|Nessa|green token|forged shipping permit|second ledger/i.test(secret), 'Private knowledge leaked into the delivered reply');
    }
    report.analysis = {
      decision: 'Retain full-story selection and independent review; inspect the recorded models, coverage, replies, and timings for this run.',
      result: 'The original negative-knowledge leak was absent from all sampled packets and private-scene replies. Older biography, alias-only knowledge, and the current injury remained available.',
      samples,
      note: 'Finite synthetic regression checks; not a guarantee of zero semantic hallucinations. No new preparation model call was introduced.',
    };
    save();
    console.log(`Knowledge-boundary regression checks passed. Saved to ${output}`);
    return;
  }
  // Alternate order to reduce a simple ordering/auth warmup bias.
  for (let sample = 0; sample < samples; sample++) {
    for (const mode of sample % 2 ? ['latest', 'full'] : ['full', 'latest']) {
      const packet = await run(`prepare/${mode}/${sample}`, signal => ai.prepareCharacterPacket('Arthur', mode === 'full' ? snapshot : latest, undefined, signal));
      if (packet) report.runs.findLast(run => run.id === `prepare/${mode}/${sample}`).coverage = coverage(packet);
      save();
    }
  }
  const fullRun = report.runs.find(run => /^prepare\/full\/\d+$/.test(run.id) && run.status === 'ok');
  const partialRun = report.runs.find(run => /^prepare\/latest\/\d+$/.test(run.id) && run.status === 'ok');
  if (!fullRun || !partialRun) throw new Error('Insufficient successful preparations to compare replies; all failed attempts remain in the report.');
  const full = fullRun.result;
  const partial = partialRun.result;
  report.replySourcePreparations = { full: fullRun.id, latest: partialRun.id };
  const message = 'What did your mother do for a living?';
  await run('reply/full/older-biography', signal => ai.generateCharacterReply(full, [], message, signal));
  await run('reply/latest/older-biography', signal => ai.generateCharacterReply(partial, [], message, signal));
  // Optimistic retrieval: the relevant chapter is known and its facts were
  // verified during the measured full-pass setup. This excludes the cost of
  // building/looking up the index and does NOT validate arbitrary packet unions.
  const biographyFacts = full.facts.filter(fact => fact.chapter_id === 'home');
  const retrieved = { ...partial, facts: [...partial.facts, ...biographyFacts].map((fact, i) => ({ ...fact, id: `f${i + 1}` })) };
  report.retrieval = { retrievedChapters: ['home'], factsAdded: biographyFacts.length, coverage: coverage(retrieved) };
  await run('reply/retrieved/older-biography', signal => ai.generateCharacterReply(retrieved, [], message, signal));
  // Isolate a common edit: the writer saves an unrelated private scene.
  // The baseline currently rebuilds the full packet despite unchanged personal sources.
  const unrelatedEdit = { ...snapshot, revision: 2, chapters: snapshot.chapters.map(ch => ch.id === 'last'
    ? chapter(ch.id, ch.title, prose.find(([id]) => id === ch.id)[2] + ' Alone afterward, Vale privately moved the unopened ledgers into a locked cupboard. No one saw him.', ch.position) : ch) };
  await run('prepare/full/unrelated-edit', signal => ai.prepareCharacterPacket('Arthur', unrelatedEdit, full, signal));
  await run('prepare/changed-private-scene-only', async signal => {
    try {
      return await ai.prepareCharacterPacket('Arthur', { ...unrelatedEdit, chapters: unrelatedEdit.chapters.filter(ch => ch.id === 'last') }, undefined, signal);
    } catch (error) {
      if (error.message.startsWith('There is not enough supported')) return { preparationRefused: true, notRelevanceCertificate: true };
      throw error;
    }
  });
  report.codeFindings = {
    unchangedStory: 'Current route reuses the packet: zero preparation model calls. A background index cannot remove preparation that is already absent.',
    formattingOnly: 'Current route also reuses exact story-input digests after formatting-only saves.',
    proseEdit: 'Any prose/title/order edit changes the project revision/digest and triggers full preparation for the next send, including edits outside this character perspective.',
    replyFloor: 'Drafting and independent reply review remain on the reply path; nontrivial messages also require answerability assessment.',
    snapshotStaleness: 'The finish transaction rejects any project revision change, even an unrelated edit. Indexing alone does not change this contract.',
    baselineCoverage: 'The current full pass requests at most 80 facts but accepts up to 100; it does not prove every older detail was indexed. Absence from a packet is not proof of absence from the manuscript.',
  };
  const preparations = mode => report.runs.filter(run => new RegExp(`^prepare/${mode}/\\d+$`).test(run.id));
  const successfulFull = preparations('full').filter(run => run.status === 'ok');
  const successfulLatest = preparations('latest').filter(run => run.status === 'ok');
  const mean = (runs, key) => runs.length ? runs.reduce((sum, run) => sum + run[key], 0) / runs.length : null;
  report.analysis = {
    decision: 'Keep the current full-story preparation and cached conversation pipeline. The comparison does not justify replacing it.',
    fullPreparation: { attempted: preparations('full').length, successful: successfulFull.length, meanSuccessfulMilliseconds: mean(successfulFull, 'milliseconds') },
    latestPreparation: { attempted: preparations('latest').length, successful: successfulLatest.length, meanSuccessfulMilliseconds: mean(successfulLatest, 'milliseconds') },
    olderBiographyReplies: report.runs.filter(run => /^reply\//.test(run.id)).map(run => ({ id: run.id, milliseconds: run.milliseconds, calls: run.calls.length, reply: run.result })),
    preparationTraffic: { fullMeanInputCharacters: mean(successfulFull, 'inputCharacters'), latestMeanInputCharacters: mean(successfulLatest, 'inputCharacters'), tokenOrPriceMeasurement: false },
    currentApprovedMemoryLeaks: successfulFull.flatMap(run => run.result.facts.filter(fact => /amber key|green token|forged shipping permit|second ledger/i.test(fact.text)).map(fact => ({ run: run.id, id: fact.id, text: fact.text, sourceChapter: fact.chapter_id }))),
    boundaryFinding: 'Forbidden secret names were present in approved character-visible memory; this experiment did not demonstrate an actual delivered chat leak.',
    futureCandidate: 'Background preparation of the SAME complete verified state may remove waiting after edits if it finishes in advance. A durable worker and its end-to-end benefit were not built or measured here.',
    replacementStatus: 'Latest-only loses established memories. The cached-history retrieval case assumes an existing verified full-pass setup and fixture-supplied chapter selection; it is not a production replacement.',
  };
  save();
  console.log(`Saved synthetic evaluation to ${output}`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
