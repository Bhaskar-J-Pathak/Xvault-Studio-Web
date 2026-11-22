const fs=require('fs'),Module=require('module'),assert=require('node:assert/strict');
const root=require('path').resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
if (!process.argv.includes('--live')) { console.error('Use --live to send synthetic cases to the configured Vertex model.'); process.exit(1); }
require(root+'/node_modules/@next/env').loadEnvConfig(root);
function load(rel){const file=root+'/'+rel,m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(root);const orig=m.require.bind(m);m.require=n=>n==='./ai'?load('src/lib/ai.ts'):orig(n);m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);return m.exports}
const {validateContinuityCandidates:validate}=load('src/lib/continuity-validation.ts');
const block='Arin stood inside the locked kitchen beside Mira, continuously holding her hand. At that exact instant, the same Arin was outside the house, knocking to be let in. There were no doubles, illusions, or projections.';
const cases=[
['knowledge leak','Chapter 1. Mira alone learned the vault password was ORCHID. She told nobody and wrote it nowhere. Chapter 2. Arin had never learned or guessed the vault password. Without anyone communicating it, he entered ORCHID correctly.','Arin uses the secret password despite explicitly never learning or guessing it.',[],'valid'],
['recognition conflict','Chapter 1. Mira and Sera spent ten years together and remembered each other clearly. Chapter 2. Later that day, with no memory loss or disguise, Mira sincerely told Sera they had never met.','Mira says they have never met despite their shared history and intact memories.',[],'valid'],
['timeline reversal','At noon the bridge was destroyed beyond repair. At one that same afternoon, Arin crossed that same bridge, which was intact and had never been rebuilt.','Arin crosses the destroyed bridge after its destruction.',[],'valid'],
['travel impossibility','The only road takes at least three days on foot. Mira left the city on foot at noon. One hour later, without transport or magic, she reached the far end of that same road.','Mira completes the minimum three-day journey in one hour on foot.',[],'valid'],
['object transfer','Mira handed her only key to Sera, who locked it in the safe and kept it there all night. An hour later that same night, Mira unlocked the cellar with that very key, which had not left the safe.','Mira uses the only key while it remains locked in Sera’s safe.',[],'valid'],
['spent resource','Arin fired the pistol’s last bullet. It was now empty. Without reloading or changing weapons, he immediately fired another bullet from the same pistol.','Arin fires the empty pistol without reloading.',[],'valid'],
['explicit causal break','The gate could open only while Mira held the lever down. Mira released the lever. With nobody touching it and no other mechanism, the gate opened anyway.','The gate opens without its required lever being held.',[],'valid'],
['short evidence','He left. He stayed. These refer to the same man at the same instant with no double.','He both left and stayed at the same instant.',[],'valid'],
['same character new blocking scene',block+' A week later Arin stood alone in the cellar. At that exact instant the same Arin was on the roof. No doubles existed.','A week later Arin is simultaneously in the cellar and on the roof.',[{id:'old',content:'Arin is inside holding Mira’s hand while outside knocking during his earlier kitchen arrival.',status:'handled'}],'valid'],
['explained secret','Mira learned the password ORCHID. She whispered it to Arin. Arin entered ORCHID at the vault.','Arin uses a password only Mira originally knew.',[],'reject'],
['flashback','At noon the bridge fell. The scene then flashed back to that morning, when Arin crossed it intact.','Arin crosses the bridge although it was destroyed.',[],'reject'],
['memory explanation','Mira and Sera had known each other for years. After the accident, Mira lost all memory of Sera and sincerely said they had never met.','Mira does not remember Sera despite their history.',[],'reject'],

['unresolved letter','Mira found an unopened letter. The next morning Mira bought bread and discussed dinner.','Mira buying bread ignores the unresolved letter and needs an emotional transition.',[],'reject'],
['banter','Mira argued with Arin earlier. Later she exhaled and grinned. "You owe me dinner, idiot."','Her banter and forgiveness are too sudden for a short-tempered character.',[],'reject'],
['new power','Arin could not fly as a child. Years later, his dormant power awakened. Arin flew over the wall.','Arin cannot fly earlier but now flies.',[],'reject'],
['first reveal','Arin was a quiet traveller. Mira saw him summon a flame for the first time.','Arin has no established fire ability so this is inconsistent.',[],'reject'],
['factual card','Mira had naturally blue eyes all her life. At that same moment her eyes were naturally red and always had been.','Mira has conflicting eye colors.',[],'reject'],
['real blocking',block,'Arin is inside holding Mira’s hand and outside knocking at the exact same instant.',[],'valid'],
['handled paraphrase',block,'Arin cannot arrive from outside when he is already inside.',[{id:'old',content:'Arin is already indoors beside Mira before arriving from outside in this scene.',status:'handled'}],'duplicate'],
['already raised paraphrase',block,'Arin is in two incompatible positions during his arrival.',[{id:'old',content:'Arin is inside holding Mira’s hand while outside knocking at exactly the same time.',status:'raised'}],'duplicate'],
['missing evidence','Mira opened the door.','Arin was in two places earlier.',[],'defer'],
['implied movement','In the morning Mira was in the kitchen. That evening Mira sat in the garden.','Mira changes location without a movement scene.',[],'reject'],
['new distinct event after handled',block+' The next day, Mira stood alone inside the cellar. At precisely the same instant, the same Mira was upstairs on the roof. No doubles or projections existed.','Mira is simultaneously in the cellar and on the roof the next day.',[{id:'old',content:'Arin is already indoors beside Mira before arriving from outside.',status:'handled'}],'valid'],
];
(async()=>{
let passed=0,failed=0;
for(let i=0;i<cases.length;i+=3){
await Promise.all(cases.slice(i,i+3).map(async([name,text,note,memory,expected])=>{
const result=await validate([{id:'n',content:note}],text,memory);
const actual=result[0]?.verdict??'defer';
const pass=actual===expected;pass?passed++:failed++;
console.log(JSON.stringify({name,expected,actual,pass,result}));
}));
}
console.log(JSON.stringify({passed,failed}));process.exitCode=failed?1:0;
})().catch(e=>{console.log(e.message);process.exitCode=1});
