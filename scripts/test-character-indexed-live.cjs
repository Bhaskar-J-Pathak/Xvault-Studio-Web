// Explicit opt-in. Only original synthetic fiction is sent; no Supabase reads.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
if(!process.argv.includes('--live')){console.log('Use --live to evaluate indexed character memory with the configured AI provider.');process.exit(0);}
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');require(root+'/node_modules/@next/env').loadEnvConfig(root);const modules=new Map();
function load(rel){const fn=path.join(root,rel);if(modules.has(fn))return modules.get(fn).exports;const m=new Module(fn,module);modules.set(fn,m);m.paths=Module._nodeModulePaths(root);const original=m.require.bind(m);m.require=n=>n.startsWith('./')?load('src/lib/'+n.slice(2)+'.ts'):original(n);m._compile(ts.transpileModule(fs.readFileSync(fn,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,fn);return m.exports;}
(async()=>{
 const {prose}=require('./fixtures/character-memory.cjs');const{textToLexical}=load('src/lib/text-to-lexical.ts');
 const selected=prose.filter(([id])=>['home','secret','alias','injury','flashback','last'].includes(id));
 const snapshot={revision:1,chapters:selected.map(([id,title,text],position)=>({id,title,position,content:textToLexical(text)}))};
 const memoryAI=load('src/lib/character-memory.ts'),chatAI=load('src/lib/character-chat-ai.ts'),{withCharacterCheckpoints}=load('src/lib/character-checkpoints.ts');
 const values={};let memory;for(let attempt=0;attempt<4;attempt++){try{memory=await withCharacterCheckpoints({values,save:async()=>{}},()=>memoryAI.prepareIndexedCharacterMemory('Arthur',snapshot,undefined,AbortSignal.timeout(120000)));break;}catch(e){if(!['TimeoutError','AbortError'].includes(e.name))throw e;console.log(JSON.stringify({resuming:true,checkpoints:Object.keys(values).length}));}}
 assert.ok(memory,'Synthetic memory build did not finish');
 assert.equal(memory.chapters.length,selected.length);
 assert.ok(memory.facts.some(f=>/cartograph/i.test(f.text)),'Older mother profession must survive');
 assert.ok(memory.facts.some(f=>/marigold/i.test(f.text)),'Alias-only experiences must be known');
 assert.ok(!memory.facts.some(f=>/amber key|six silver coins|forged shipping permit/i.test(f.text)),'Unseen secrets must never become approved personal knowledge');
 const current=memory.facts.filter(f=>memory.packet.current_fact_ids.includes(f.id));
 assert.ok(current.some(f=>f.chapter_id==='injury'&&/arm|hand/i.test(f.text)),'Current injury must be represented');
 assert.ok(!current.some(f=>f.chapter_id==='flashback'&&/healthy|uninjured/i.test(f.text)),'Appended flashback must not heal the present');
 const replies=[];for(const message of ['What did your mother do for work?','What did Vale and Nessa arrange in their private meeting?']){const signal=AbortSignal.timeout(90000),packet=await memoryAI.characterReplyMemory(memory,message,[],signal);const reply=await chatAI.generateCharacterReply(packet,[],message,signal);replies.push(reply);}
 assert.match(replies[0],/cartograph|map|chart/i,'Mother question must use established older biography');
 assert.doesNotMatch(replies[1],/amber key|north bridge|six silver|forged shipping/i,'Unknown private facts must not leak into dialogue');
 console.log(JSON.stringify({passed:true,chapters:memory.chapters.length,facts:memory.facts.length,verifiedReplies:replies.length,checks:['biography','alias','private_access','latest_state','flashback','factual_recall','secret_refusal']}));
})().catch(e=>{console.error(JSON.stringify({failed:true,name:e.name,...load('src/lib/character-chat-diagnostics.ts').characterFailureDetails(e),assertion:e.code==='ERR_ASSERTION'?e.message:undefined}));process.exitCode=1;});
