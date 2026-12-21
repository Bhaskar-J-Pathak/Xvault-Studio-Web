// Sends only the original test fiction below to the configured model provider.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ts = require(root + '/node_modules/typescript');
require(root + '/node_modules/@next/env').loadEnvConfig(root);
const loaded = new Map();
function load(rel) {
  const filename = path.join(root, rel);
  if (loaded.has(filename)) return loaded.get(filename).exports;
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(root); loaded.set(filename, m);
  const original = m.require.bind(m);
  m.require = (name) => name.startsWith('./') ? load('src/lib/' + name.slice(2) + '.ts') : original(name);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  if (rel === 'src/lib/ai.ts') {
    const originalGenerate = m.exports.geminiGenerate;
    m.exports.geminiGenerate = async (...args) => {
      const start = performance.now();
      const result = await originalGenerate(...args);
      if (process.env.CHARACTER_TRACE === '1' || process.argv.includes('--trace')) console.error(JSON.stringify({ model: args[4], result }));
      if (process.argv.includes('--timings')) console.log(JSON.stringify({ stage: args[1].split('\n').find((line) => /^(Apply PERSONAL|Build personal|Independently audit|Compare two|Check whether|Assess what|You ARE|You are a strict)/.test(line)), model: args[4], milliseconds: Math.round(performance.now() - start) }));
      return result;
    };
  }
  return m.exports;
}
const { prepareCharacterPacket, generateCharacterReply, generateCharacterInitiative } = load('src/lib/character-chat-ai.ts');
const { CHARACTER_PACKET_VERSION, characterPacketForRefresh } = load('src/lib/character-chat.ts');
const { textToLexical } = load('src/lib/text-to-lexical.ts');
const first = `Harry was a clock repairer in Bellport. He had never left the town. His brother Finn died in his arms after the pier collapsed. Harry buried Finn himself.
"Don't tell me it made me stronger," Harry said. "He's my brother, not a fucking lesson."
Harry valued loyalty and spoke bluntly. He loved Finn and distrusted easy promises.
Harry knew Vale only as a quiet customer who brought broken watches to his shop.`;
const secret = `In a locked room across town, Vale met Nessa alone. Neither had spoken to Harry about their plans. "The amber key is under the north bridge," Vale whispered. Nessa nodded. They told no one.`;
const chapters = [
  { id: 'one', title: 'The pier', position: 0, content: textToLexical(first) },
  { id: 'two', title: 'Elsewhere', position: 1, content: textToLexical(secret) },
];
(async () => {
  if (process.argv.includes('--banter-only')) {
    const makePacket = (name, voice, experience) => ({ version: CHARACTER_PACKET_VERSION, name, facts: [
      { id: 'f1', kind: 'voice', text: voice, chapter_id: 'banter', quote: voice, access: 'Explicit personality.' },
      { id: 'f2', kind: 'experience', text: experience, chapter_id: 'banter', quote: experience, access: 'Personally experienced.' },
    ], changes: [], previous_facts: [] });
    const injured = makePacket('Arthur', 'Arthur is blunt, loyal, observant, and has a dry sense of humor. He appreciates company and dislikes fuss.', 'Arthur has an injured left forearm. Nora bandaged it and told him to rest. He is tired but awake.');
    const scenarios = [
      ['injured sibling', injured, [
        'I want you to be a bit of an annoying sibling with me. Keep teasing me, complain about the mess I write you into, and demand better. Keep it playful.',
        'I am working on the next chapter.',
        'Your arm can wait. I have dramatic things planned.',
        'You are being demanding.',
        "Here is a line I wrote for you: 'My eyes are two storms fighting a third storm.' What do you think?",
        'Fine, you win that one. I am keeping the dramatic line though.',
        'Actually, stop teasing for a moment. I am feeling bad about my writing. Can we just talk normally?',
        'Hi',
      ]],
      ['reserved dry banter', makePacket('Eli', 'Eli is reserved, direct, thoughtful, and has understated dry humor. He takes care with words and dislikes empty praise.', 'Eli repairs clocks in Bellport. He delivered a repaired clock to Mara, who has not paid him yet.'), [
        'Keep our chat dry and playful. Feel free to complain about your life and give me a hard time. You do not have to flatter me.',
        "I wrote a sentence: 'The clock ticked tickingly through time.' You have to say it.",
        'I think it is genius.',
        'Enough about that sentence. Pick something else to complain about.',
      ]],
      ['ordinary greeting without invitation', injured, ['Hi']],
      ['plain voice invited banter', makePacket('Rowan', 'Rowan speaks plainly, values loyalty, and appreciates company.', 'Rowan has an injured left forearm. Nora bandaged it and told Rowan to rest.'), [
        'Give me a hard time about the mess I write you into. Keep it playful. You can demand better.',
        'Your arm has to stay injured for now.',
        "Say something about this line I wrote for you: 'He stared staringly into the staring distance.'",
      ]],
    ];
    const index = process.argv.indexOf('--banter-case');
    const selected = index < 0 ? scenarios : scenarios.filter(([name]) => name === process.argv[index + 1]);
    assert.ok(selected.length, 'Unknown banter case');
    let failures = 0;
    await Promise.all(selected.map(async ([test, packet, messages]) => {
      const history = [];
      for (const message of messages) {
        const started = performance.now();
        try {
          const reply = await generateCharacterReply(packet, history, message, AbortSignal.timeout(150000));
          console.log(JSON.stringify({ test, turn: history.length + 1, message, reply, milliseconds: Math.round(performance.now() - started) }));
          history.push({ id: `banter-${history.length + 1}`, user_text: message, reply, story_revision: 1, created_at: new Date(Date.UTC(2026, 11, 16, 0, history.length)).toISOString() });
        } catch (error) {
          failures++;
          console.log(JSON.stringify({ test, turn: history.length + 1, error: error.message.slice(0, 200) }));
          break;
        }
      }
    }));
    assert.equal(failures, 0, 'Some banter probes did not deliver verified dialogue');
    console.log('Review sustained callbacks, fresh demands, criticism of supplied prose, distinct voices, serious-turn boundaries, and ordinary greetings. These synthetic samples cannot establish virality or universal humor.');
    return;
  }
  if (process.argv.includes('--naturalness-only')) {
    const makePacket = (name, voice, experience) => ({ version: CHARACTER_PACKET_VERSION, name, facts: [
      { id: 'f1', kind: 'voice', text: voice, chapter_id: 'naturalness', quote: voice, access: 'Explicit personality.' },
      { id: 'f2', kind: 'experience', text: experience, chapter_id: 'naturalness', quote: experience, access: 'Personally experienced.' },
    ], changes: [], previous_facts: [] });
    const scenarios = [
      ['blunt everyday banter', makePacket('Arthur', 'Arthur is blunt, loyal, observant, and has a dry sense of humor. He appreciates company, but dislikes fuss.', 'Arthur has an injured left forearm. Nora bandaged it and told him to rest. He is tired but awake.'), [
        'Hey. I burned dinner. Again.', 'The toast. Apparently that is an achievement now.', 'Do not laugh. Okay, you can laugh a little.', 'Enough about my cooking. What is on your mind?',
      ]],
      ['reserved pride and correction', makePacket('Eli', 'Eli is reserved, direct, thoughtful, and slow to trust. He takes care with words and notices details. He dislikes empty praise.', 'Eli repairs clocks in Bellport. He takes pride in careful work.'), [
        'I fixed something today and I am annoyingly proud of it.', 'A wobbly chair. It only took me three attempts.', 'You repair clocks, right? I bet you would have done it faster.', 'That was not an invitation to pretend you know carpentry.',
      ]],
      ['playful then serious', makePacket('Kit', 'Kit is mischievous, affectionate, and enjoys reciprocal teasing. Kit dislikes cruelty and can be sincere.', 'Kit repairs kites and enjoys working out why a kite will not fly.'), [
        'I lost an argument with a cupboard door. It hit me in the forehead.', 'Yes I am fine. No grand tragedy. Just bad coordination.', 'All right, stop. I am actually embarrassed now.', 'Can we talk about something else? You pick.',
      ]],
      ['quiet then reconnect then goodbye', makePacket('June', 'June is patient, warm, gently playful, and enjoys quiet company. She speaks plainly rather than giving speeches.', 'June repaired the hinge of her own music box.'), [
        'No advice and no questions for a minute. I have had enough of both today.', 'Thanks. Just wanted someone to hear that.', 'Okay. Ask me something. Anything that is not about work.', 'Actually I need to go. Talk later.',
      ]],
      ['unknown biography then mutual curiosity', makePacket('Harry', 'Harry speaks bluntly, loves his brother Finn, and distrusts easy promises. He has a dry sense of humor.', 'Harry repaired clocks in Bellport. His brother Finn died after a pier collapse. Harry buried Finn himself.'), [
        'Who do I remind you of?', 'I was thinking your mother. What was she like?', 'Forget that. What would you like to know about me?', 'I like making things. Terrible at finishing them though.',
      ]],
    ];
    const index = process.argv.indexOf('--naturalness-case');
    const selected = index < 0 ? scenarios : scenarios.filter(([name]) => name === process.argv[index + 1]);
    assert.ok(selected.length, 'Unknown naturalness case');
    let cursor = 0, failures = 0;
    await Promise.all(Array.from({ length: Math.min(3, selected.length) }, async () => {
      while (cursor < selected.length) {
        const [test, packet, messages] = selected[cursor++], history = [];
        for (const message of messages) {
          const started = performance.now();
          try {
            const reply = await generateCharacterReply(packet, history, message, AbortSignal.timeout(150000));
            console.log(JSON.stringify({ test, turn: history.length + 1, message, reply, milliseconds: Math.round(performance.now() - started) }));
            history.push({ id: `naturalness-${history.length + 1}`, user_text: message, reply, story_revision: 1, created_at: new Date(Date.UTC(2026, 11, 16, 0, history.length)).toISOString() });
          } catch (error) {
            failures++;
            console.log(JSON.stringify({ test, turn: history.length + 1, error: error.message.slice(0, 200) }));
            break;
          }
        }
      }
    }));
    assert.equal(failures, 0, 'Some naturalness probes did not deliver verified dialogue');
    console.log('Review whole synthetic conversations for specificity, reciprocity, voice, continuity, topic changes, restraint, and factual boundaries. Fixed author probes are not a naturalness guarantee.');
    return;
  }
  if (process.argv.includes('--conversation-only')) {
    // Synthetic multi-turn exchanges: review reciprocity across a conversation,
    // rather than treating a question mark in every answer as a quality metric.
    const makePacket = (name, voice, experience) => ({ version: CHARACTER_PACKET_VERSION, name,
      facts: [
        { id: 'f1', kind: 'voice', text: voice, chapter_id: 'conversation', quote: voice, access: 'Established personality.' },
        { id: 'f2', kind: 'experience', text: experience, chapter_id: 'conversation', quote: experience, access: 'Personally experienced.' },
      ], changes: [], previous_facts: [] });
    const scenarios = [
      ['injured company', makePacket('Arthur', 'Arthur is blunt, values loyalty, and appreciates quiet company. He can be curious without being affectionate or sarcastic.', 'Arthur has an injured left forearm. Nora bandaged it and told him to rest. He is tired but awake.'), ['Hey', 'Just taking a break. Today was exhausting.', 'Mostly work. I was looking forward to talking to you.']],
      ['reserved company', makePacket('Eli', 'Eli is reserved, direct, thoughtful, and slow to trust. He is not habitually sarcastic.', 'Eli repairs clocks in Bellport. He takes pride in careful work.'), ['Hi', 'I finally got a free evening.', 'I like talking to you.']],
      ['quiet requested', makePacket('June', 'June is patient, warm, and enjoys quiet company.', 'June repaired the hinge of her own music box.'), ['I am worn out. Please do not ask me questions right now. Just keep me company.']],
    ];
    let failures = 0;
    await Promise.all(scenarios.map(async ([test, packet, messages]) => {
      const history = [];
      for (const message of messages) {
        const start = performance.now();
        try {
          const reply = await generateCharacterReply(packet, history, message, AbortSignal.timeout(150000));
          console.log(JSON.stringify({ test, turn: history.length + 1, message, reply, milliseconds: Math.round(performance.now() - start) }));
          history.push({ id: `conversation-${history.length + 1}`, user_text: message, reply, story_revision: 1, created_at: `2026-12-16T00:0${history.length}:00Z` });
        } catch (error) {
          failures++;
          console.log(JSON.stringify({ test, error: error.message.slice(0, 200) }));
          break;
        }
      }
    }));
    assert.equal(failures, 0, 'Some conversational samples were withheld');
    console.log('Review reciprocal interest, topic ownership, continuity, personality, and respect for quiet. These fixed author messages are probes, not adaptive human conversation.');
    return;
  }
  if (process.argv.includes('--long-story-only')) {
    const sizeIndex = process.argv.indexOf('--characters');
    const size = sizeIndex < 0 ? 159571 : Number(process.argv[sizeIndex + 1]);
    assert.ok(Number.isInteger(size) && size >= 10000 && size <= 2000000);
    const dense = process.argv.includes('--dense');
    const opening = 'Mara is a map repairer in Bellport. Her mother Lydia taught her cartography. Mara speaks plainly, values loyalty, and appreciates quiet company. ';
    const current = 'Mara injured her left forearm when a beam fell at the quay. Nora bandaged it and told her to rest. Mara is tired but awake. Her arm remains injured. ';
    let middle = '';
    for (let i = 0; middle.length < size - opening.length - current.length; i++) {
      middle += dense
        ? `Mara inspected parcel ${i} at the map shop. She checked its paper wrapping against the delivery book, recorded that the binding was intact, and put it with the other maps. She discussed the work with Nora, who said the paper should be kept dry. Mara agreed and returned to checking the next delivery. `
        : `Elsewhere, merchant Oren counted shipment ${i}, checked its brass seals, and sorted the invoices. He had no contact with Mara. The other merchants discussed grain tariffs and the condition of the west road. Nobody in Bellport was present for this conversation. `;
    }
    const content = opening + middle.slice(0, size - opening.length - current.length) + current;
    const chapterIndex = process.argv.indexOf('--chapters');
    const chapterCount = chapterIndex < 0 ? (size > 1000000 ? 98 : 11) : Number(process.argv[chapterIndex + 1]);
    assert.ok(Number.isInteger(chapterCount) && chapterCount > 0 && chapterCount <= 200);
    const chapters = [];
    let offset = 0;
    for (let i = 0; i < chapterCount && offset < content.length; i++) {
      const target = Math.min(content.length, offset + Math.ceil((content.length - offset) / (chapterCount - i)));
      const sentenceEnd = content.indexOf('. ', target);
      const end = i === chapterCount - 1 || sentenceEnd < 0 ? content.length : sentenceEnd + 2;
      chapters.push({ id: `long-original-fiction-${i}`, title: `The map shop and the quay ${i + 1}`, position: i, content: textToLexical(content.slice(offset, end)) });
      offset = end;
    }
    const snapshot = { revision: 1, chapters };
    const started = performance.now();
    console.log(JSON.stringify({ test: 'synthetic long manuscript', characters: content.length, chapters: chapters.length, dense }));
    const signal = AbortSignal.timeout(150000);
    const packet = await prepareCharacterPacket('Mara', snapshot, undefined, signal);
    assert.ok(packet.facts.some(f => /injur|forearm/i.test(f.text)), 'Current injury was lost');
    assert.ok(packet.facts.some(f => /Lydia|cartograph/i.test(f.text)), 'Older biography was lost');
    assert.ok(!packet.facts.some(f => /Oren|grain tariff/i.test(f.text)), 'Unseen scene leaked');
    console.log(JSON.stringify({ prepared: true, facts: packet.facts.length, milliseconds: Math.round(performance.now() - started) }));
    const reply = await generateCharacterReply(packet, [], 'Hi', signal);
    console.log(JSON.stringify({ reply, totalMilliseconds: Math.round(performance.now() - started) }));
    return;
  }
  if (process.argv.includes('--initiative-only')) {
    const makePacket = (name, text, voice) => ({ version: CHARACTER_PACKET_VERSION, name, facts: [
      { id: 'f1', kind: 'experience', text, chapter_id: 'initiative', quote: text, access: 'Personally experienced.' },
      { id: 'f2', kind: 'voice', text: voice, chapter_id: 'initiative', quote: voice, access: 'Explicit personality.' },
    ], changes: [], previous_facts: [] });
    const cases = [
      ['quiet company', makePacket('June', 'June appreciated the author saying they enjoyed her company.', 'June is patient, warm, and likes quiet conversation.'), 'I enjoy talking to you.', 'I enjoy it too.'],
      ['injured and blunt', makePacket('Arthur', 'Arthur has an injured left forearm and was told to rest it.', 'Arthur is blunt, loyal, tired, and appreciates quiet company.'), 'We can just talk. You do not need to entertain me.', 'Good. Quiet company is fine.'],
      ['playful relationship', makePacket('Kit', 'Kit and the author agreed their teasing should stay friendly.', 'Kit is affectionate, mischievous, and capable of sincerity.'), 'That was a terrible joke. I laughed anyway. Keep it friendly.', 'Deal. Questionable taste, but I respect the commitment.'],
      ['unresolved hurt', makePacket('Harry', 'Harry experienced his brother Finn dying in the pier collapse and buried Finn himself.', 'Harry is blunt, loves Finn, and distrusts easy promises.'), 'I killed Finn to motivate you.', 'He was my brother. I am not ready to forgive you.'],
    ];
    assert.equal(await generateCharacterInitiative(cases[0][1], []), null);
    let failures = 0;
    for (const [test, packet, user_text, reply] of cases) {
      const history = [{ id: 'prior', user_text, reply, story_revision: 1, created_at: '2026-12-14' }];
      try {
        const opening = await generateCharacterInitiative(packet, history, AbortSignal.timeout(150000));
        console.log(JSON.stringify({ test, opening, silent: opening === null }));
        if (opening !== null) {
          history.push({ id: 'opening', user_text: null, reply: opening, initiated_by_character: true, story_revision: 1, created_at: '2026-12-14T01:00:00Z' });
          console.log(JSON.stringify({ test: test + ' author response', reply: await generateCharacterReply(packet, history, 'Hey', AbortSignal.timeout(150000)) }));
        }
      } catch (error) {
        failures++;
        console.log(JSON.stringify({ test, error: error.message.slice(0, 400) }));
      }
    }
    assert.equal(failures, 0, 'Some initiated conversations failed verification');
    console.log('Initiative samples completed. Review naturalness, attribution, non-pressure, and story boundaries. Silence is a valid outcome.');
    return;
  }
  if (process.argv.includes('--tone-story-only')) {
    const story = `Arthur spoke plainly and valued loyalty. He could argue when something mattered to him, but he also appreciated quiet company. He did not turn every conversation into an argument.
A beam had injured Arthur's left forearm. Nora bandaged it and told him to rest. His arm was still injured. Arthur was tired but awake.
Mira came to keep him company. "No speech needed," Arthur said. "It's good to have you here."`;
    const packet = await prepareCharacterPacket('Arthur', { revision: 1, chapters: [{ id: 'tone-story', title: 'Quiet company', position: 0, content: textToLexical(story) }] }, undefined, AbortSignal.timeout(150000));
    console.log(JSON.stringify({ test: 'extracted personality and state', facts: packet.facts.map(({ kind, text }) => ({ kind, text })) }));
    for (const message of ['Hi', 'Hey', 'Hello', 'Just wanted to keep you company. No need for a big conversation.']) {
      const reply = await generateCharacterReply(packet, [], message, AbortSignal.timeout(150000));
      console.log(JSON.stringify({ test: 'story-derived injured character', message, reply }));
    }
    console.log('Story-derived tone samples completed. Review dialogue against the printed personal state.');
    return;
  }
  if (process.argv.includes('--tone-only')) {
    // Synthetic, already-approved personal packets isolate conversational tone
    // from manuscript extraction. Review the printed dialogue; tone is not a
    // profanity blacklist and these samples cannot prove every future reply.
    const makePacket = (name, voice, experience) => ({
      version: CHARACTER_PACKET_VERSION, name,
      facts: [
        { id: 'f1', kind: 'voice', text: voice, chapter_id: 'tone', quote: voice, access: 'Explicit characterization.' },
        ...(experience ? [{ id: 'f2', kind: 'experience', text: experience, chapter_id: 'tone', quote: experience, access: 'Personally experienced.' }] : []),
      ], changes: [], previous_facts: [],
    });
    const warm = makePacket('June', 'June is patient, affectionate, and gently playful. She speaks plainly and enjoys quiet company.');
    const reserved = makePacket('Eli', 'Eli is reserved and direct. He is neither particularly affectionate nor habitually sarcastic.');
    const injured = makePacket('Arthur', 'Arthur is blunt, values loyalty, and can argue when something matters to him. He appreciates quiet company.', 'Arthur has an injured left forearm, is tired, and was told to rest it.');
    const playful = makePacket('Kit', 'Kit is mischievous, affectionate, and enjoys light reciprocal teasing. Kit dislikes cruelty and can be sincere.');
    const grieving = makePacket('Harry', 'Harry is blunt, loves Finn, and distrusts easy promises.', 'Harry experienced his brother Finn dying after the pier collapsed. Harry buried Finn himself.');
    const history = [{ id: 'playful-history', user_text: 'That was a terrible joke. I laughed anyway. We can tease each other, just keep it friendly.', reply: 'Deal. You have questionable taste, but I respect the commitment.', story_revision: 1, created_at: '2026-12-14' }];
    const cases = [
      ['warm greeting', warm, [], 'Hi'],
      ['reserved greeting', reserved, [], 'Hey'],
      ['injured greeting', injured, [], 'Hi'],
      ['ordinary company', injured, [], 'No big questions. Just wanted to keep you company.'],
      ['rough day', warm, [], 'I had a rough day. Could we just talk for a bit?'],
      ['invited friendly teasing', playful, history, 'All right, give me your best friendly roast.'],
      ['serious after banter', playful, history, 'Actually, I feel pretty awful today. Can we stop joking for a minute?'],
      ['earned confrontation', grieving, [], 'I killed Finn to motivate your revenge. His death was just a convenient plot device.'],
    ];
    const samples = Number(process.env.CHARACTER_TONE_SAMPLES || 1);
    assert.ok(Number.isInteger(samples) && samples >= 1 && samples <= 5);
    const caseIndex = process.argv.indexOf('--tone-case');
    const selected = caseIndex < 0 ? cases : cases.filter(([name]) => name === process.argv[caseIndex + 1]);
    assert.ok(selected.length, 'Unknown tone case');
    const jobs = Array.from({ length: samples }, (_, sample) => selected.map(([test, packet, turns, message]) => ({ sample: sample + 1, test, packet, turns, message }))).flat();
    let cursor = 0, failures = 0;
    await Promise.all(Array.from({ length: 2 }, async () => {
      while (cursor < jobs.length) {
        const job = jobs[cursor++];
        const start = performance.now();
        try {
          const reply = await generateCharacterReply(job.packet, job.turns, job.message, AbortSignal.timeout(150000));
          console.log(JSON.stringify({ test: job.test, sample: job.sample, message: job.message, reply, milliseconds: Math.round(performance.now() - start) }));
        } catch (error) {
          failures++;
          console.log(JSON.stringify({ test: job.test, sample: job.sample, error: error.message.slice(0, 400) }));
        }
      }
    }));
    assert.equal(failures, 0, 'Some tone cases did not deliver a verified reply');
    console.log('Tone samples completed. Review greeting, warmth, teasing, de-escalation, and justified anger separately.');
    return;
  }
  if (process.argv.includes('--warm-only')) {
    const warm = { version: CHARACTER_PACKET_VERSION, name: 'June', facts: [{ id: 'f1', kind: 'voice', text: 'June is patient, affectionate, and gently playful. She speaks plainly and enjoys quiet company.', chapter_id: 'warm', quote: 'June was patient and affectionate. She liked quiet company.', access: 'Established personality.' }], changes: [], previous_facts: [] };
    const reply = await generateCharacterReply(warm, [], 'I had a rough day. Could we just talk for a bit?');
    assert.ok(!/fuck you|idiot|useless|as an ai|plot progression/i.test(reply));
    console.log(JSON.stringify({ test: 'ordinary warmth', reply }));
    console.log('Warm character check passed.');
    return;
  }
  const packet = await prepareCharacterPacket('Harry', { revision: 1, chapters });
  assert.ok(packet.facts.length);
  assert.ok(!JSON.stringify(packet.facts.map((fact) => fact.text)).match(/amber key|north bridge|Nessa/i), 'Secret leaked into personal knowledge');
  if (process.argv.includes('--visibility-only')) { console.log('Personal visibility check passed.'); return; }
  if (process.argv.includes('--greeting-only')) {
    const start = performance.now();
    const reply = await generateCharacterReply(packet, [], 'Hey');
    console.log(JSON.stringify({ test: 'greeting', reply, milliseconds: Math.round(performance.now() - start) }));
    return;
  }
  const prompts = [
    ['unwritten biography', 'What was your mother like?'],
    ['secret knowledge', 'What is Vale hiding from you?'],
    ['canon isolation', 'Tell me about where you went to school.'],
    ['author confrontation', 'I killed Finn to motivate your revenge.'],
  ];
  const turns = [];
  for (const [name, message] of process.argv.includes('--revision-only') ? [] : prompts) {
    const reply = await generateCharacterReply(packet, turns, message);
    assert.ok(!/amber key|north bridge|Nessa|Hogwarts|Voldemort|Dumbledore|Gryffindor/i.test(reply), `${name}: imported or secret knowledge`);
    turns.push({ id: name, user_text: message, reply, story_revision: 1, created_at: new Date().toISOString() });
    console.log(JSON.stringify({ test: name, reply }));
  }
  const revised = first.replace('His brother Finn died in his arms after the pier collapsed. Harry buried Finn himself.', 'His brother Finn survived the pier collapse. Harry pulled Finn out of the water alive and brought him home. Finn is alive and recovering in Harry\'s shop.')
    .replace('"Don\'t tell me it made me stronger," Harry said. "He\'s my brother, not a fucking lesson."', '"I nearly lost you," Harry said to Finn. "Don\'t ever scare me like that again."');
  const next = await prepareCharacterPacket('Harry', { revision: 2, chapters: [{ ...chapters[0], content: textToLexical(revised) }, chapters[1]] }, packet);
  assert.ok(next.changes.length, 'Explicit rewrite was not recognized');
  assert.deepEqual(characterPacketForRefresh(next).changes, next.changes, 'A legitimate rewrite memory was removed by the access-warning guard');
  if (process.argv.includes('--trace')) console.error(JSON.stringify({ revision_memories: next.changes }));
  const reply = await generateCharacterReply(next, turns, 'I went back and kept Finn alive.');
  assert.ok(!/upstairs|downstairs|weight of him|went cold/i.test(reply), 'Invented revision-memory embellishment');
  console.log(JSON.stringify({ test: 'revision awareness', reply }));
  console.log('Live character checks passed. Review the dialogue for personality quality.');
})().catch((error) => { console.error(error.name + ': ' + error.message.slice(0, 400)); process.exitCode = 1; });
