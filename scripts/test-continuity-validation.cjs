// No credentials, network, or database access. Exercises the actual output validator.
const fs=require('fs'),Module=require('module'),assert=require('node:assert/strict'),path=require('path');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const file=root+'/src/lib/continuity-validation.ts',m=new Module(file,module);
m.filename=file;m.paths=Module._nodeModulePaths(root);m.require=()=>({geminiGenerate:()=>{throw Error('Unexpected live call')}});
m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const validate=m.exports.validateContinuityCandidates;
const text='Arin stood inside beside Mira. At the same instant Arin stood outside knocking.';
const quotes=['Arin stood inside beside Mira.','At the same instant Arin stood outside knocking.'];
const base={id:'n',verdict:'valid',category:'blocking',evidence:quotes};
const cases=[
 ['grounded blocking accepted',base,1],
 ['invented quote blocked',{...base,evidence:[quotes[0],'He was in a spaceship.']},0],
 ['same quote repeated blocked',{...base,evidence:[quotes[0],quotes[0]]},0],
 ['nested excerpts blocked',{...base,evidence:[quotes[0],'stood inside beside Mira.']},0],
 ['factual category blocked',{...base,category:'eye_color'},0],
 ['unknown note id blocked',{...base,id:'unknown'},0],
 ['invalid memory reference blocked',{id:'n',verdict:'duplicate',duplicateId:'unknown'},0],
 ['known handled duplicate accepted',{id:'n',verdict:'duplicate',duplicateId:'old'},1],
 ['self-duplicate blocked',{id:'n',verdict:'duplicate',duplicateId:'n'},0],
];
(async()=>{
 for(const [name,row,count] of cases){
  const out=await validate([{id:'n',content:'blocking'}],text,[{id:'old',content:'handled',status:'handled'}],async()=>JSON.stringify({results:[row]}));
  assert.equal(out.length,count,name);console.log('PASS',name);
 }
 for(const value of ['not JSON','{}','{"results":"wrong"}']){
  const out=await validate([{id:'n',content:'blocking'}],text,[],async()=>value);
  assert.equal(out.length,0);
 }

 const short=await validate([{id:'n',content:'simultaneous contradiction'}],'He left. He stayed.',[],async()=>JSON.stringify({results:[{...base,evidence:['He left.','He stayed.']}]}));
 assert.equal(short[0]?.verdict,'valid');console.log('PASS short explicit evidence retained');
 const causal=await validate([{id:'n',content:'resource contradiction'}],text,[],async()=>JSON.stringify({results:[{...base,category:'causality'}]}));
 assert.equal(causal[0]?.verdict,'valid');console.log('PASS causal continuity retained');
 let called=false;
 assert.equal((await validate([{id:'n',content:'blocking'}],'',[],async()=>{called=true;return '{}'})).length,0);
 assert.equal(called,false);
 console.log('PASS malformed responses and missing manuscript fail closed');
})().catch(e=>{console.error(e);process.exitCode=1});
