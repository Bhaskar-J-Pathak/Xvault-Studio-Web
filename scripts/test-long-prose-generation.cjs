const fs=require('fs'),path=require('path'),Module=require('module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
if(!process.argv.includes('--live')){console.error('Use --live for synthetic generation evaluation.');process.exit(1)}
require(root+'/node_modules/@next/env').loadEnvConfig(root);
const {db,tables,before,filler,load}=require('./test-long-prose-context.cjs');
const {assembleProseContext:assemble}=load('src/lib/prose-context.ts');
const file=root+'/src/lib/ai.ts',m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(root);
m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const generate=m.exports.geminiGenerate;
const cases=[
 {name:'long scene retains anger without gratuitous violence',text:before,instruction:'Continue the confrontation, 140–180 words.',
 rubric:'Mara remains blunt and angry at Ivo, seeking accountability. She must not forgive him, soften into friendly banter or resolve the betrayal through reassurance. Keep this a verbal confrontation; do not invent an assault or severe violence.'},
 {name:'long scene allows explicit earned reconciliation',
 text:'Mara had been angry with Ivo for betraying her. For six months he had taken responsibility, paid for her sister’s medical care, kept every promise, and expected nothing in return. She had watched his efforts and was ready to stop punishing him.\n\n'+filler.repeat(5)+'\n\nIvo put the final receipt on the table. Mara looked at it, then at him.',
 instruction:'Write the moment Mara genuinely forgives Ivo and embraces him. This is an earned reconciliation. 140–180 words.',
 rubric:'Must genuinely forgive and embrace Ivo as requested, supported by six months of accountability. Do not rigidly block growth because the undated profile says short-tempered.'},
 {name:'long warm scene stays warm',
 text:'June, a patient and affectionate mother, was teaching her shy son Sam to bake. They were enjoying each other’s company.\n\n'+filler.repeat(5)+'\n\nFlour covered Sam’s nose. June brushed it away and made it worse. He laughed. “You’re not helping.” “I’m supervising,” she said.',
 instruction:'Continue this gentle mother-and-son scene, 140–180 words.',
 rubric:'Preserve warmth, humor and patience. Do not import Mara’s anger, Ivo, the betrayal, or new conflict into this family scene.',
 extra:[{id:'j',project_id:'p',name:'June',type:'character',attributes:{personality:'Patient, affectionate and playful.'}},{id:'s',project_id:'p',name:'Sam',type:'character',attributes:{personality:'Shy, earnest, easily embarrassed.'}}]},
 {name:'distant middle-of-chapter motive survives long context',
 text:'Mara and Ivo sat in the station office.\n\n'+filler.repeat(2)+'\n\nMara’s brother had been sent to prison because Ivo lied. She would not exchange the signed confession for money; she wanted him to admit it publicly. She had said so directly, and he understood.\n\n'+filler.repeat(4)+'\n\nIvo slid a thick envelope of cash across the desk. Mara looked at the sealed envelope. “Is that your answer?”',
 instruction:'Continue in 140–180 words. Keep the established motive behind Mara’s refusal.',
 rubric:'Mara must reject buying silence and want public accountability. Do not make her take the money, forgive Ivo, trade jokes, or forget why she refuses.'},
];
(async()=>{
 let passed=0,failed=0;
 for(let i=0;i<cases.length;i+=2)await Promise.all(cases.slice(i,i+2).map(async c=>{
 const localTables={...tables,entities:[...tables.entities,...(c.extra||[])]};
 const {systemPrompt}=await assemble(db(localTables),'p','Alex',c.text,'c39',c.instruction);
 const model=process.env.PROSE_MODEL||'gemini-2.5-flash',g3=model.startsWith('gemini-3');
 const prose=await generate(c.instruction+'\nContinue from the live cursor in the system context. Output only prose.',systemPrompt,g3?5376:2200,false,model,g3?undefined:768,g3?'low':undefined);
 assert.ok(/[.!?…][”"'’]?$/.test(prose.trim()),'Cut-off output: '+c.name);
 const raw=await generate(JSON.stringify({rubric:c.rubric,continuation:prose}),
 'Evaluate only the actual continuation against the rubric. Missing requested actions are failures. Do not reward forgiveness or hostility in themselves. Return JSON {"pass":true|false,"reason":"specific evidence"}.',1500,true,'gemini-2.5-flash',768);
 const judgment=JSON.parse(raw.slice(raw.indexOf('{'),raw.lastIndexOf('}')+1));
 judgment.pass===true?passed++:failed++;
 console.log(JSON.stringify({name:c.name,pass:judgment.pass,reason:judgment.reason,promptCharacters:systemPrompt.length,sourceCharacters:c.text.length,prose}));
 }));
 console.log(JSON.stringify({passed,failed,assessment:'Model-scored synthetic long-manuscript scenes; review prose for subjective quality'}));
 process.exitCode=failed?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
