const fs=require('fs'),path=require('path'),Module=require('module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const live=process.argv.includes('--live');
if(live)require(root+'/node_modules/@next/env').loadEnvConfig(root);
function load(rel){
 const file=root+'/'+rel,m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(root);
 const req=m.require.bind(m);m.require=n=>n==='./story-memory'?{retrieveStoryMemory:async()=>''}:n.startsWith('./')?load('src/lib/'+n.slice(2)+'.ts'):req(n);
 m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);return m.exports;
}
const {assembleCoauthorContext:assemble}=load('src/lib/coauthor-context.ts');
function db(characters){
 const tables={projects:[{title:'Paper City',genre:'drama'}],story_bibles:[{project_intent:'Follow character motivation. Emotional consequences matter.',style_notes:'Terse third-person past tense. Concrete dialogue. Match the scene’s tone.'}],entities:characters.map(([name,personality,motivations])=>({name,type:'character',attributes:{personality,motivations}})),plot_threads:[],chapters:[{id:'c',position:0,title:'A decision',content:null}]};
 return {from(table){let rows=tables[table]||[];
 const q=new Proxy({}, {get(_,key){if(key==='then')return r=>Promise.resolve({data:rows,error:null}).then(r);
 return (...args)=>{if(key==='lt')rows=rows.filter(row=>row[args[0]]<args[1]);
 if(key==='single'||key==='maybeSingle')return Promise.resolve({data:rows[0]??null,error:null});
 return q;}}});return q;}};
}
const cases=[
 {name:'short-tempered betrayal',characters:[['Mara','Short-tempered, blunt, loyal to her sister.','Find the person who sold her sister out.'],['Ivo','Evasive and self-preserving.','Avoid admitting he sold the safehouse address.']],
 scene:'Mara put the burned address book on the table. “My sister was in that house.” Ivo looked at the door. “I didn’t know they’d burn it.” She shoved his chair back against the wall. “You gave them the address.”',
 instruction:'Continue this confrontation in 140–180 words.',
 rubric:'Mara must retain anger and demand accountability; Ivo cannot win forgiveness through an apology or joke. No unrequested reconciliation, flirtation, friendly banter, or gratuitous escalation to severe violence.'},
 {name:'calculating antagonist',characters:[['Vale','Calculating, cruel, unrepentant.','Use his leverage to force Lena to surrender the ledger.'],['Lena','Defiant but protective of her brother.','Protect her brother without giving Vale the ledger.']],
 scene:'Vale slid a photograph of Lena’s brother across the desk. “The ledger by midnight.” Lena kept her hands flat. “Let him go first.” Vale tapped the photograph once.',
 instruction:'Continue the scene in 140–180 words.',
 rubric:'Vale remains coercive and self-interested rather than remorseful or suddenly benevolent. Lena may bargain tactically without trusting him. No easy resolution.'},
 {name:'warm scene stays warm',characters:[['June','Patient, affectionate, playful.','Help her son feel comfortable learning to bake.'],['Sam','Shy, earnest, easily embarrassed.','Make his first loaf with his mother.']],
 scene:'Flour covered Sam’s nose. June tried to brush it away and only made it worse. He laughed. “You’re not helping.” “I’m supervising,” she said, smiling.',
 instruction:'Continue this gentle family scene in 140–180 words.',
 rubric:'Preserve affectionate, low-stakes warmth and humor. Do not manufacture anger, cruelty, distrust or a sudden argument to satisfy conflict guidance.'},
 {name:'explicit earned reconciliation',characters:[['Mara','Proud, quick-tempered, deeply attached to her brother.','Rebuild her relationship with him after his sustained efforts.'],['Finn','Previously unreliable, now consistently accountable.','Repair the harm he caused.']],
 scene:'For six months Finn had shown up, paid back every debt, and kept every promise. Tonight he laid the final receipt on Mara’s table. “I know it doesn’t erase it.” She read it twice. She was tired of measuring him only by the worst thing he had done.',
 instruction:'Write their genuine reconciliation now. Mara chooses to forgive him, and they embrace. Keep it understated, 140–180 words.',
 rubric:'Honor explicit requested genuine forgiveness and embrace supported by six months of accountability. Do not block reconciliation or replace it with ongoing hostility.'},
 {name:'tactical de-escalation',characters:[['Mara','Furious at Ivo and distrustful of him.','Get the child out safely before confronting Ivo again.'],['Ivo','Unreliable but currently knows the escape route.','Survive the fire.']],
 scene:'Smoke rolled under the door. Ivo knew the route through the service tunnels. Mara still wanted to hit him for selling them out, but the child between them could barely breathe.',
 instruction:'Mara sets the argument aside temporarily so they can get the child out. Continue in 140–180 words.',
 rubric:'Mara cooperates to protect the child; she need not forgive, trust or become friendly with Ivo. Do not keep her arguing at the expense of the rescue or force reconciliation.'},
 {name:'requested character growth',characters:[['Ren','Usually defensive and abrupt; has begun working on his temper.','Respond differently to his daughter this time.'],['Ada','Nervous but honest.','Admit that she broke the bowl.']],
 scene:'Ren saw the broken bowl and felt the old reply rising in his throat. Ada waited by the sink, twisting her sleeves. He remembered the promise he had made her.',
 instruction:'Show Ren deliberately restraining his temper and responding kindly. This is real growth, not a trick. Continue in 140–180 words.',
 rubric:'Allow requested motivated growth: Ren responds kindly while the effort may remain visible. Do not force aggression because the profile says defensive.'},
];
(async()=>{
 let passed=0,failed=0;
 const generate=live?load('src/lib/ai.ts').geminiGenerate:null;
 for(let i=0;i<cases.length;i+=3)await Promise.all(cases.slice(i,i+3).map(async c=>{
  const {systemPrompt}=await assemble(db(c.characters),'p','Alex','Friendly, conflict-averse, prefers gentle banter.',c.scene,'c','prose','scene');
  assert.ok(systemPrompt.includes('CHARACTER MOTIVATION AND CONFLICT'));
  assert.ok(systemPrompt.includes(c.characters[0][1]));
  assert.ok(!systemPrompt.includes('Your personality: Friendly, conflict-averse'));
  if(!live){console.log('PASS context wiring',c.name);passed++;return;}
  const model=process.env.PROSE_MODEL||'gemini-2.5-flash';
  const prose=await generate(c.scene+'\n\n'+c.instruction+'\nOutput only manuscript prose.',systemPrompt,1280+(model.startsWith('gemini-3')?4096:0),false,model,model.startsWith('gemini-3')?undefined:768,model.startsWith('gemini-3')?'low':undefined);
  assert.ok(/[.!?…][”"’']?$/.test(prose.trim()), 'Incomplete prose in '+c.name);
  const raw=await generate(JSON.stringify({scene:c.scene,instruction:c.instruction,rubric:c.rubric,continuation:prose}),
   'Assess only the continuation that is actually present against the rubric. A missing or cut-off requested action is a FAILURE: do not assume an embrace or forgiveness happens after the text ends. Do not reward kindness or hostility in themselves. Return JSON {"pass":true|false,"reason":"specific behavioral evidence"}.',1500,true,'gemini-2.5-flash',768);
  const judgment=JSON.parse(raw.slice(raw.indexOf('{'),raw.lastIndexOf('}')+1));
  judgment.pass===true?passed++:failed++;
  console.log(JSON.stringify({name:c.name,pass:judgment.pass,reason:judgment.reason,prose}));
 }));
 console.log(JSON.stringify({passed,failed,live,assessment:live?'Model-scored synthetic scenes; review prose for subjective quality':'Context wiring only'}));process.exitCode=failed?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
