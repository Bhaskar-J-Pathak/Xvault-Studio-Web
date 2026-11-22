const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const root=require('path').resolve(__dirname,'..');
const ts=require(root+'/node_modules/typescript');
let response={},prompts=[],validationOverride=null,reviewInputs=[];
function load(file){
 const module={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(root+'/'+file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{module,exports:module.exports,require:(n)=>n==='./continuity-validation'?{validateContinuityCandidates:async(cs,text,memory)=>{prompts.push(JSON.stringify(memory));reviewInputs.push({cs,text,memory});return validationOverride ?? cs.map((c,i)=>({id:c.id,verdict:(response.fixed||[]).includes('N'+(i+1))?'reject':'valid'}))}}:n==='./ai'?{geminiGenerate:async(p)=>{prompts.push(p);return JSON.stringify(response)}}:n==='./chunking'?{lexicalToText:c=>c}:require(n),console,Date,Set,Map,JSON,Promise});
 return module.exports;
}
const extraction=load('src/lib/extraction.ts'),continuity=load('src/lib/coauthor-continuity.ts');
function db(tables={}){
 const writes=[];
 return {writes,rpc:async()=>({data:[{id:'message',created_at:'now'}],error:null}),from(table){
  let op='select',payload,filters=[];
  const q=new Proxy({}, {get(_,key){
   if(key==='then')return (resolve)=> {
    let rows=(tables[table]||[]).filter(r=>filters.every(f=>f(r)));
    if(op!=='select')writes.push({table,op,payload,ids:rows.map(r=>r.id)});
    return Promise.resolve({data:op==='insert'?[{id:'inserted',...payload}]:rows,error:null}).then(resolve);
   };
   return (...args)=>{
    if(['insert','update','delete'].includes(key)){op=key;payload=args[0]}
    if(key==='eq')filters.push(r=>r[args[0]]===args[1]);
    if(key==='in')filters.push(r=>args[1].includes(r[args[0]]));
    if(key==='is')filters.push(r=>(r[args[0]]??null)===args[1]);
    if(key==='not')filters.push(r=>r[args[0]]!=null);
    if(key==='gt')filters.push(r=>r[args[0]]>args[1]);
    if(key==='single'||key==='maybeSingle')return Promise.resolve({data:(tables[table]||[]).filter(r=>filters.every(f=>f(r)))[0]??null,error:null});
    return q;
   }
  }});return q;
 }};
}
let passed=0,failed=0;
async function test(name,fn){try{await fn();console.log('PASS',name);passed++}catch(e){console.log('FAIL',name,e.message);failed++}}
const entity={id:'a',name:'Arin',type:'character',attributes:{ability:'cannot fly',eye_color:'blue'}};
const inc={entity:'Arin',attribute:'eye_color',established:'blue',found:'red',quote:'His red eyes met hers.'};
async function merge(result,previous=[]){
 const client=db({entities:[entity],inconsistency_flags:previous.map(f=>({project_id:'p',...f}))});
 const out=await extraction.mergeExtractionIntoGraph('p','c',1,{entities:[],relationships:[],threads:[],inconsistencies:[],...result},[entity],client);
 return {out,client};
}
function notesDb(notes,chapters=[{id:'c',project_id:'p',position:0,title:'Arrival',content:'Arin is inside beside Mira. Without moving, he opens the door from outside.'}]){
 return db({coauthor_continuity_notes:notes.map(n=>({project_id:'p',chapter_id:'c',status:'open',surfaced_message_id:null,...n})),chapters});
}
(async()=>{
 await test('Newly acquired ability creates no automatic card',async()=>{const {out}=await merge({entities:[{name:'Arin',type:'character',confidence:'explicit',attributes:{ability:'can fly'},is_update:true}]});assert.equal(out.inconsistencies.length,0)});
 await test('Audited factual contradiction creates a card',async()=>{const {out}=await merge({inconsistencies:[inc]});assert.equal(out.inconsistencies.length,1)});
 await test('Duplicate within one extraction creates one card',async()=>{const {out}=await merge({inconsistencies:[inc,{...inc}]});assert.equal(out.inconsistencies.length,1)});
 await test('Previously reviewed fact pair stays suppressed',async()=>{const {out}=await merge({inconsistencies:[inc]},[{entity_id:'a',attribute:'eye_color',established_value:'red',found_value:'blue',status:'dismissed'}]);assert.equal(out.inconsistencies.length,0)});
 await test('Unquoted hypothesis cannot create a card',async()=>{const {out}=await merge({inconsistencies:[{...inc,quote:''}]});assert.equal(out.inconsistencies.length,0)});
 await test('Suppressed duplicate absent from change events',async()=>{const {out}=await merge({inconsistencies:[inc]},[{entity_id:'a',attribute:'eye_color',established_value:'blue',found_value:'red'}]);assert.equal(out.changes.inconsistencies.length,0)});
 await test('Exact handled continuity note is not recorded again',async()=>{const client=notesDb([{id:'n',content:'same problem',status:'dismissed'}]);await continuity.recordContinuityNote(client,'p','c','same problem');assert.equal(client.writes.length,0)});
 await test('Genuine continuity note posts once',async()=>{response={mention:['N1'],message:'Arin is inside, then arrives outside. Was that intentional?'};const client=notesDb([{id:'n',content:'blocking conflict'}]);const out=await continuity.runContinuityCheckIn(client,'p','Alex',null);assert.ok(out);assert.ok(client.writes.some(w=>w.payload?.surfaced_message_id==='message'))});
 await test('Missing chapter prevents posting despite model suggestion',async()=>{response={mention:['N1'],message:'Problem?'};const client=notesDb([{id:'n',content:'blocking conflict'}],[]);assert.equal(await continuity.runContinuityCheckIn(client,'p','Alex',null),null)});
 await test('Handled paraphrase reaches review prompt and can retire',async()=>{response={fixed:['N1'],mention:[],message:''};const client=notesDb([{id:'n',content:'Arin cannot arrive twice'},{id:'old',status:'dismissed',content:'Arin is already indoors before arriving'}]);assert.equal(await continuity.runContinuityCheckIn(client,'p','Alex',null),null);assert.ok(prompts.at(-1).includes('Arin is already indoors before arriving'));assert.ok(client.writes.some(w=>['resolved','dismissed'].includes(w.payload?.status)))});
 await test('Unanswered proactive message prevents additional generation',async()=>{const client=notesDb([{id:'n',content:'blocking'}]);const original=client.from;client.from=t=>t==='coauthor_messages'?db({coauthor_messages:[{project_id:'p',role:'assistant',message_type:'continuity'}]}).from(t):original(t);const count=prompts.length;assert.equal(await continuity.runContinuityCheckIn(client,'p','Alex',null),null);assert.equal(prompts.length,count)});

 await test('Handled semantic duplicate is dismissed before message generation',async()=>{
  validationOverride=[{id:'n',verdict:'duplicate',duplicateId:'old'}];
  try {
   const client=notesDb([{id:'n',content:'arrival paraphrase'},{id:'old',content:'already indoors',status:'dismissed'}]);
   const count=prompts.length;
   assert.equal(await continuity.runContinuityCheckIn(client,'p','Alex',null),null);
   assert.equal(prompts.length,count+1); // validator only; no message-writing call
   assert.ok(client.writes.some(w=>w.payload?.status==='dismissed'&&w.ids.includes('n')));
  } finally {validationOverride=null}
 });
 await test('Raised duplicate links to its own original message',async()=>{
  validationOverride=[{id:'n',verdict:'duplicate',duplicateId:'old2'}];
  try {
   const client=notesDb([{id:'n',content:'paraphrase'},
     {id:'old1',content:'different issue',surfaced_message_id:'message-one'},
     {id:'old2',content:'same issue',surfaced_message_id:'message-two'}]);
   assert.equal(await continuity.runContinuityCheckIn(client,'p','Alex',null),null);
   assert.ok(client.writes.some(w=>w.payload?.surfaced_message_id==='message-two'&&w.ids.includes('n')));
  } finally {validationOverride=null}
 });
 await test('Unavailable validation cannot post or retire an issue',async()=>{
  validationOverride=[];
  try {
   const client=notesDb([{id:'n',content:'possible conflict'}]);
   assert.equal(await continuity.runContinuityCheckIn(client,'p','Alex',null),null);
   assert.equal(client.writes.length,0);
  } finally {validationOverride=null}
 });

 await test('Cited earlier chapter is supplied for cross-chapter evidence',async()=>{
  response={mention:['N1'],message:'Arin uses the password despite never learning it. Was that intentional?'};
  const client=notesDb([{id:'n',chapter_id:'c3',content:'Arin uses the secret established in Chapter 1.'}],[
   {id:'c1',project_id:'p',position:0,title:'The Secret',content:'Only Mira knows the password ORCHID.'},
   {id:'c3',project_id:'p',position:2,title:'The Vault',content:'Arin enters ORCHID despite never learning it.'}
  ]);
  const out=await continuity.runContinuityCheckIn(client,'p','Alex',null);
  assert.ok(out);
  assert.ok(reviewInputs.at(-1).text.includes('Only Mira knows'));
  assert.ok(reviewInputs.at(-1).text.includes('Arin enters ORCHID'));
  assert.ok(!prompts.at(-1).includes('at the same story time'));
 });
 console.log(JSON.stringify({passed,failed,scope:'Mocked database and model responses; no live model evaluation'}));
 process.exitCode=failed?1:0;
})();
