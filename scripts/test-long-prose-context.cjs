const fs=require('fs'),path=require('path'),Module=require('module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
let retrievalCalls=[];
function load(rel,mocks={}){
 const file=root+'/'+rel,m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(root);
 const req=m.require.bind(m);m.require=n=>n in mocks?mocks[n]:n==='./story-memory'?{retrieveStoryMemory:async(...args)=>{retrievalCalls.push(args);return ''}}:n.startsWith('./')?load('src/lib/'+n.slice(2)+'.ts',mocks):req(n);
 m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);return m.exports;
}
const {assembleProseContext:assemble,selectSceneEntities,selectSourceExcerpts}=load('src/lib/prose-context.ts');
const lex=text=>({root:{children:[{type:'paragraph',children:[{type:'text',text}]}]}});
function db(tables){
 return {from(table){
 let rows=[...(tables[table]||[])];
 const q=new Proxy({}, {get(_,key){
  if(key==='then')return resolve=>Promise.resolve({data:rows,error:null}).then(resolve);
  return (...args)=>{
   if(key==='eq')rows=rows.filter(r=>r[args[0]]===args[1]);
   if(key==='lt')rows=rows.filter(r=>r[args[0]]<args[1]);
   if(key==='in')rows=rows.filter(r=>args[1].includes(r[args[0]]));
   if(key==='order')rows.sort((a,b)=>(a[args[0]]-b[args[0]])*(args[1]?.ascending===false?-1:1));
   if(key==='limit')rows=rows.slice(0,args[0]);
   if(key==='single'||key==='maybeSingle')return Promise.resolve({data:rows[0]??null,error:null});
   return q;
  };
 }});return q;
 }};
}
const filler=Array.from({length:150},(_,i)=>'A street merchant counted '+i+' jars of olives and rearranged the shelves. Nothing changed at the market.').join('\n\n');
const sceneOpening='Mara had sworn never to forgive Ivo for selling out her sister. She kept her anger cold and refused to let him turn it into a joke. Ivo wanted the sealed letter, but she would not give it to him.';
const ending='He reached for the sealed letter. She pinned it beneath her hand. “You still haven’t answered me.”';
const before=sceneOpening+'\n\n'+filler.repeat(5)+'\n\n'+ending;
const entities=[
 ...Array.from({length:250},(_,i)=>({id:'e'+i,project_id:'p',name:'Background'+i,type:'character',attributes:{personality:'Cheerful and forgiving. '.repeat(30),abilities:'FUTURE_BACKGROUND_POWER'}})),
 {id:'mara',project_id:'p',name:'Mara',type:'character',attributes:{personality:'Short-tempered, blunt and loyal.',motivations:'Get accountability from Ivo.',dialogue_style:'Terse; does not hide anger behind banter.',abilities:'FUTURE_MARA_TELEPORTATION',character_arc:'FUTURE_MARA_FORGIVES_EVERYONE'}},
 {id:'ivo',project_id:'p',name:'Ivo',type:'character',attributes:{personality:'Evasive and self-preserving.',motivations:'Get the letter without admitting responsibility.'}},
];
const tables={
 projects:[{id:'p',title:'Long City',genre:'drama'}],
 story_bibles:[{project_id:'p',style_notes:'Terse third-person prose. Allow arguments to remain unresolved.',project_intent:'Consequences matter.',synopsis:'FUTURE_ENDING_ALL_FORGIVEN'}],
 entities,
 plot_threads:Array.from({length:200},(_,i)=>({project_id:'p',description:'UNRELATED_PLOT_THREAD_'+i})),
 chapters:Array.from({length:80},(_,i)=>({id:'c'+i,project_id:'p',position:i,title:'Section '+(i+1),summary:i===0?'Mara refused to forgive Ivo for betraying her sister.':'Distant event '+i,
 content:lex(i===0?('Mara refused to forgive Ivo for betraying her sister.\n\n'+filler.repeat(3)):i===39?'SAVED_AFTER_CURSOR_FUTURE_SECRET':('Ordinary source passage '+i+'\n\n'+filler.repeat(3)))})),
};
let passed=0;
const test=async(name,fn)=>{await fn();console.log('PASS',name);passed++};
async function main(){
 let prompt='';
 await test('long manuscript keeps active cast and early emotional stakes',async()=>{
  ({systemPrompt:prompt}=await assemble(db(tables),'p','Alex',before,'c39','Continue the confrontation without changing voice.'));
  assert.ok(prompt.includes(sceneOpening));assert.ok(prompt.includes('Short-tempered, blunt and loyal.'));
  assert.ok(prompt.includes('Evasive and self-preserving.'));
  assert.ok(prompt.includes(ending));
 });
 await test('unrelated cast and plot threads do not flood the prompt',()=>{
  assert.ok(!prompt.includes('Background249'));assert.ok(!prompt.includes('UNRELATED_PLOT_THREAD_'));
  assert.ok(prompt.length<60000,'bounded prompt length '+prompt.length);
 });
 await test('future outline, profile arcs and saved after-cursor text cannot leak',()=>{
  for(const marker of ['FUTURE_ENDING','FUTURE_MARA','FUTURE_BACKGROUND','SAVED_AFTER_CURSOR'])assert.ok(!prompt.includes(marker),marker);
 });
 await test('retrieval receives current timeline boundary',()=>{
  assert.equal(retrievalCalls[0][4],39);assert.equal(retrievalCalls[0][3],'c39');
 });
 await test('no chapter id means no global temporal retrieval',async()=>{
  const count=retrievalCalls.length;
  await assemble(db(tables),'p','Alex',before,undefined,'Continue');
  assert.equal(retrievalCalls.length,count);
 });
 await test('explicit scene break prevents previous-scene opening from carrying over',async()=>{
  const text=sceneOpening+'\n\n***\n\nJune and Sam baked together, comfortable and smiling.\n\n'+filler+'\n\nJune smiled at Sam.';
  const warmEntities=[...entities,{id:'j',project_id:'p',name:'June',type:'character',attributes:{personality:'Warm and patient.'}},{id:'s',project_id:'p',name:'Sam',type:'character',attributes:{personality:'Shy and earnest.'}}];
  const selected=selectSceneEntities(warmEntities,'Continue baking.',text);
  assert.ok(selected.some(c=>c.name==='June'));assert.ok(!selected.some(c=>c.name==='Mara'));
 });
 await test('short names do not match inside unrelated words',()=>{
  assert.equal(selectSceneEntities([{id:'ann',name:'Ann',type:'character',attributes:{}}],'Cannot continue this banner.','').length,0);
 });
 await test('relevant earlier passages survive tail truncation',()=>{
  const text='Mara locked the vault password in the blue ledger.\n\n'+filler;
  assert.ok(selectSourceExcerpts(text,'Mara vault password blue ledger').includes('vault password'));
 });
 // Test actual retrieval code with fake embeddings/RPC data. No network or secrets.
 const embedded=[];
 const memory=load('src/lib/story-memory.ts',{'./ai':{geminiEmbed:async q=>{embedded.push(q);return [0,1]}}});
 let rpcCalls=[];
 const rpcDb={rpc:async(name,params)=>{rpcCalls.push({name,params});return {error:null,data:[
  {chapter_title:'Future',chapter_position:60,content:'FUTURE_EVENT',similarity:.99},
  {chapter_title:'Prior',chapter_position:2,content:'PRIOR_EVIDENCE',similarity:.7},
 ]}}};
 await test('future search results are rejected even if RPC returns them',async()=>{
  const value=await memory.retrieveStoryMemory(rpcDb,'p','Find the prior confrontation with Mara and Ivo','c39',39);
  assert.ok(value.includes('PRIOR_EVIDENCE'));assert.ok(!value.includes('FUTURE_EVENT'));
  assert.equal(rpcCalls[0].name,'search_story_memory_before');assert.equal(rpcCalls[0].params.p_before_position,39);
 });
 await test('long retrieval query preserves instruction and recent scene',async()=>{
  await memory.retrieveStoryMemory(rpcDb,'p','PRESERVE_TEMPERAMENT '+('other words '.repeat(500))+'CURRENT_CONFRONTATION','c39',39);
  assert.ok(embedded.at(-1).includes('PRESERVE_TEMPERAMENT'));assert.ok(embedded.at(-1).includes('CURRENT_CONFRONTATION'));
 });
 await test('prose retrieval does not reuse stale cached passages',async()=>{
  const n=rpcCalls.length;
  await memory.retrieveStoryMemory(rpcDb,'p','Find the prior confrontation with Mara and Ivo','c39',39);
  assert.ok(rpcCalls.length>n);
 });
 await test('missing new RPC falls back while still filtering future chapters',async()=>{
  const fallback={rpc:async name=>name==='search_story_memory_before'?{data:null,error:{message:'missing RPC'}}:{error:null,data:[
   {chapter_title:'Future',chapter_position:50,content:'DO_NOT_USE',similarity:.99},
   {chapter_title:'Prior',chapter_position:0,content:'ELIGIBLE_PRIOR',similarity:.6},
  ]}};
  const result=await memory.retrieveStoryMemory(fallback,'p','Look for the eligible history of the earlier confrontation','c39',39);
  assert.ok(result.includes('ELIGIBLE_PRIOR'));assert.ok(!result.includes('DO_NOT_USE'));
 });
 console.log(JSON.stringify({passed,promptCharacters:prompt.length,manuscriptCharacters:before.length,characters:entities.length,chapters:tables.chapters.length,corpusWords:tables.chapters.reduce((sum,c)=>sum+c.content.root.children[0].children[0].text.split(/\s+/).length,0)}));
 if(process.argv.includes('--save-prompt'))fs.writeFileSync(process.argv[process.argv.indexOf('--save-prompt')+1],prompt);
}
module.exports={db,tables,before,filler,sceneOpening,ending,load};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
