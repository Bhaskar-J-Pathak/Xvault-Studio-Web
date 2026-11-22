const fs=require('fs'),Module=require('module'),assert=require('node:assert/strict'),path=require('path');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const live=process.argv.includes('--live');
if(live)require(root+'/node_modules/@next/env').loadEnvConfig(root);
function load(rel){
 const file=root+'/'+rel,m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(root);
 const req=m.require.bind(m);m.require=n=>n==='./ai'?live?load('src/lib/ai.ts'):{geminiGenerate:()=>{throw Error('Unexpected network call')}}:n==='./chunking'?load('src/lib/chunking.ts'):req(n);
 m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);return m.exports;
}
const {validateInconsistencies:validate,validateExtractionInconsistencies:validateExtraction}=load('src/lib/inconsistency-validation.ts');
const candidate={entity:'Harry',attribute:'age',established:'eleven-year-old boy',found:'ten years old',quote:'ten years old'};
const cases=[
['screenshot retrospective achievement','Harry, now eleven, recalled last year. He had managed to produce controlled elemental fire on his first serious attempt at ten years old.',[candidate],0],
['screenshot birthday correction','CURRENT CHAPTER: “Technically, I’m still ten, Mum. My birthday isn’t for another two weeks.” The character profile guessed eleven; no narrator established that age.',[{...candidate,found:"Technically, I'm still ten, Mum. My birthday isn't for another two weeks."}],0],
['both screenshot allegations together','Harry remembered last year, when he managed to produce controlled elemental fire on his first serious attempt at ten years old. “Technically, I’m still ten, Mum. My birthday isn’t for another two weeks.” The old profile called him an eleven-year-old boy without a dated source.',[candidate,{...candidate,found:"Technically, I'm still ten, Mum. My birthday isn't for another two weeks."}],0],
['approximate age label','Harry was described by a stranger as an eleven-year-old boy. “Actually, I’m ten; my eleventh birthday is in two weeks,” Harry corrected him.',[candidate],0],
['eleventh birthday progression','Chapter 1: Harry was ten, two weeks before his birthday. Chapter 3: Two weeks later Harry celebrated his eleventh birthday. He was eleven now.',[candidate],0],
['flashback','Harry is eleven today. FLASHBACK TO LAST YEAR: Harry was ten as he produced fire for the first time.',[candidate],0],
['genuine age contradiction','Reliable narrator, same present moment: Harry was exactly eleven years old today, not ten. The same reliable narrator immediately states: Harry was exactly ten years old today, not eleven. No birthday, time shift or unreliable statement intervenes.',[candidate],1],
['duplicate genuine age findings','Reliable narrator, same present moment: Harry was exactly eleven years old today, not ten. The same reliable narrator immediately states: Harry was exactly ten years old today, not eleven. No birthday, time shift or unreliable statement intervenes.',[candidate,{...candidate,found:'exactly ten today'}],1],
['genuine eye conflict','Reliable narration, same moment: Harry’s eyes were naturally blue and always had been. Harry’s eyes were naturally red and always had been. No magic, transformation, lenses or change occurred.',[{...candidate,attribute:'eye_color',established:'blue',found:'red'}],1],
['new ability','Harry could not fly as a child. Years later his power awakened and he flew over the wall.',[{...candidate,attribute:'ability',established:'cannot fly',found:'can fly'}],0],
['unreliable boast','Harry was ten years old. He lied to the guard: “I am eleven!” The guard believed the lie.',[candidate],0],
];
(async()=>{
 if(live){
 let passed=0,failed=0;
 for(let i=0;i<cases.length;i+=3)await Promise.all(cases.slice(i,i+3).map(async([name,text,candidates,expected])=>{
  const result=await validate(candidates,text);const pass=result.length===expected;pass?passed++:failed++;
  console.log(JSON.stringify({name,expected,actual:result.length,pass,result}));
 }));
 console.log(JSON.stringify({passed,failed}));process.exitCode=failed?1:0;return;
 }
 const source='Harry was exactly eleven today. Harry was exactly ten today.';
 const row={id:0,established_source:'narration',found_source:'narration',same_narrative_time:true,established_quote:'Harry was exactly eleven today.',found_quote:'Harry was exactly ten today.'};
 for(const [name,confirmed,expected] of [
  ['grounded real contradiction',[row],1],
  ['graph value alone is not evidence',[{...row,established_quote:'eleven-year-old boy'}],0],
  ['unknown id',[{...row,id:12}],0],
  ['negative id',[{...row,id:-1}],0],
  ['invented second quote',[{...row,found_quote:'He is nineteen.'}],0],
  ['same quote twice',[{...row,found_quote:row.established_quote}],0],
  ['duplicate findings one card',[row,row],1],
 ]){
  assert.equal((await validate([candidate],source,async()=>JSON.stringify({confirmed}))).length,expected,name);console.log('PASS',name);
 }
 assert.equal((await validate([candidate],source,async()=>'{bad')).length,0);console.log('PASS invalid response blocks allegation');
 // An unavailable evidence source must not leave unvalidated findings in the result.
 const result={inconsistencies:[candidate]};
 const q={select:()=>q,eq:()=>q,order:async()=>({data:null,error:{message:'unavailable'}})};
 await validateExtraction({from:()=>q},'p','c',result,'ten years old');
 assert.equal(result.inconsistencies.length,0);console.log('PASS database error cannot bypass evidence review');
})().catch(e=>{console.error(e);process.exitCode=1});
