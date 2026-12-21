const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
let calls=[],config={};
const modules=new Map();
function load(rel){const fn=path.join(root,rel);if(modules.has(fn))return modules.get(fn).exports;const m=new Module(fn,module);modules.set(fn,m);m.paths=Module._nodeModulePaths(root);const original=m.require.bind(m);m.require=n=>{
 if(n==='./character-chat-ai')return {characterStoryFingerprint:s=>require('node:crypto').createHash('sha256').update(JSON.stringify(s.chapters)).digest('hex'),applyCharacterRevisionMemory:async p=>p,characterMemoryJSON:async(data,system)=>{
  calls.push({data,system});
  if(system.startsWith('Locate explicitly'))return{aliases:[]};
  if(system.startsWith('Extract this')){
   if(config.failChapter===data.chapter.id)throw new Error('Transient failure');
   const personal=data.sources.filter(s=>s.text.includes('Mara'));
   const selected=config.empty?[]:personal.filter(s=>!s.text.includes('SECRET'));
   return{facts:selected.map(s=>({kind:s.text.includes('blunt')?'voice':'experience',text:s.text,source_id:config.badSource?'unknown':s.id,access:'Personally experienced.'}))};
  }
  if(system.startsWith('Independently review'))return{approved_ids:config.badApproval?['unknown']:data.candidates.filter(f=>!f.text.includes('SECRET')).map(f=>f.id),missing_source_ids:[]};
  if(system.startsWith('Select current_ids'))return{current_ids:[data.facts.at(-1).id],defining_ids:data.facts.filter(f=>f.kind==='voice').map(f=>f.id)};
  if(system.startsWith('Select fact_ids'))return{fact_ids:data.facts.filter(f=>f.text.includes('Lydia')).map(f=>f.id)};
  throw new Error('Unexpected model stage');
 }};
 if(n.startsWith('./'))return load('src/lib/'+n.slice(2)+'.ts');return original(n);
};m._compile(ts.transpileModule(fs.readFileSync(fn,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,fn);return m.exports;}
const checkpointModule={exports:load('src/lib/character-checkpoints.ts')};
const ai=load('src/lib/character-memory.ts');
const {textToLexical}=load('src/lib/text-to-lexical.ts');
const snapshot={revision:1,chapters:[{id:'home',title:'Home',position:0,content:textToLexical('Mara’s mother Lydia was a cartographer. Mara spoke in a blunt voice. SECRET: Vale hid an amber key while Mara was absent.')},{id:'present',title:'Now',position:1,content:textToLexical('Mara broke her arm at the lighthouse.')}]};
let count=0;async function test(name,fn){calls=[];config={};await fn();count++;console.log('PASS '+name);}
(async()=>{
 await test('every chapter contributes independently reviewed personal facts',async()=>{const m=await ai.prepareIndexedCharacterMemory('Mara',snapshot);assert.equal(m.chapters.length,2);assert.ok(m.facts.some(f=>f.text.includes('Lydia')));assert.ok(m.facts.some(f=>f.text.includes('broke her arm')));assert.ok(!JSON.stringify(m).includes('amber key'));assert.equal(calls.filter(c=>c.system.startsWith('Independently review')).length,2);});
 await test('specific recall searches the ledger beyond the current working profile',async()=>{const m=await ai.prepareIndexedCharacterMemory('Mara',snapshot);assert.ok(!m.packet.facts.some(f=>f.text.includes('Lydia')));const p=await ai.characterReplyMemory(m,'What did your mother do?',[]);assert.ok(p.facts.some(f=>f.text.includes('cartographer')));assert.equal(p.current_fact_ids[0],m.packet.current_fact_ids[0]);});
 await test('a greeting reuses the verified profile without a recall model call',async()=>{const m=await ai.prepareIndexedCharacterMemory('Mara',snapshot);calls=[];assert.equal(await ai.characterReplyMemory(m,'Hey',[]),m.packet);assert.equal(calls.length,0);});
 await test('unchanged chapters reuse source-checked artifacts, while an edit rebuilds its chapter',async()=>{const m=await ai.prepareIndexedCharacterMemory('Mara',snapshot);calls=[];const changed=structuredClone(snapshot);changed.revision++;changed.chapters[1].content=textToLexical('Mara healed her arm at the lighthouse.');const next=await ai.prepareIndexedCharacterMemory('Mara',changed,m);assert.deepEqual(calls.filter(c=>c.system.startsWith('Extract this')).map(c=>c.data.chapter.id),['present']);assert.ok(next.facts.some(f=>f.text.includes('healed')));assert.ok(!next.facts.some(f=>f.text.includes('broke')));});
 await test('unknown evidence IDs cannot become facts or approve unsupported memories',async()=>{config.badSource=true;await assert.rejects(ai.prepareIndexedCharacterMemory('Mara',snapshot),/not enough supported/);config={badApproval:true};await assert.rejects(ai.prepareIndexedCharacterMemory('Mara',snapshot),/Invalid knowledge check/);});
 await test('empty personal evidence produces an explicit refusal rather than an invented packet',async()=>{config.empty=true;await assert.rejects(ai.prepareIndexedCharacterMemory('Mara',snapshot),/not enough supported personal history/);});
 await test('source IDs contain exact original sentences and omit ignorance metadata',async()=>{const source='Mara saw Finn. She did not know about the hidden key. Mara walked home.';const p=ai.characterMemorySources([{id:'c',text:source}]);assert.ok(p.every(s=>source.includes(s.text)));assert.ok(!p.some(s=>s.text.includes('hidden key')));assert.equal(new Set(p.map(s=>s.id)).size,p.length);});
 await test('checkpointed output resumes without repeating external work',async()=>{const {withCharacterCheckpoints,checkpointCharacterModel}=checkpointModule.exports;const values={},saved=[];let generated=0;const work=()=>checkpointCharacterModel({stage:1},'extraction',async()=>{generated++;return{facts:['verified']};});const context={values,save:async(k,v)=>saved.push([k,v])};await withCharacterCheckpoints(context,work);await withCharacterCheckpoints(context,work);assert.equal(generated,1);assert.equal(saved.length,1);await withCharacterCheckpoints(context,()=>checkpointCharacterModel({stage:2},'extraction',async()=>{generated++;return{};}));assert.equal(generated,2);});
 await test('a chapter completed before interruption survives the next worker execution',async()=>{const {withCharacterCheckpoints}=checkpointModule.exports;const values={};const context={values,save:async()=>{}};config.failChapter='present';await assert.rejects(withCharacterCheckpoints(context,()=>ai.prepareIndexedCharacterMemory('Mara',snapshot)),/Transient failure/);config={};calls=[];const m=await withCharacterCheckpoints(context,()=>ai.prepareIndexedCharacterMemory('Mara',snapshot));assert.equal(m.chapters.length,2);assert.deepEqual(calls.filter(c=>c.system.startsWith('Extract this')).map(c=>c.data.chapter.id),['present']);});
 await test('a failed checkpoint publication is not mistaken for persisted progress',async()=>{const {withCharacterCheckpoints,checkpointCharacterModel}=checkpointModule.exports;const values={};await assert.rejects(withCharacterCheckpoints({values,save:async()=>{throw new Error('Lease lost');}},()=>checkpointCharacterModel({stage:3},'extraction',async()=>({facts:[]}))),/Lease lost/);assert.equal(Object.keys(values).length,0);});
 console.log(`\n${count} indexed memory checks passed.`);
})().catch(e=>{console.error(e);process.exitCode=1;});
