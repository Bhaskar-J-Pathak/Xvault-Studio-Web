const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const mod={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(root+'/src/lib/manuscript-import.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:mod,exports:mod.exports});
const {detectChapters:parse}=mod.exports;
const tests=[
 ['wrapped prose mentioning books', 'Chapter 1\nStart.\n\nbook on Apparition. The concept was quite fascinating and\ncontinued.\nbook and hopped off the couch, darting out of the room with a\ncontinued.\nBook of Spells. "Here, let me give you a hand," he offered\n\nChapter 2\nEnd.',2],
 ['numbered headings','Chapter 1\nFirst.\nChapter 2\nSecond.',2],
 ['roman and spelled headings','Chapter I\nFirst.\nChapter Two\nSecond.\nChapter Twenty-One\nThird.',3],
 ['titles with separators','CHAPTER 1: Arrival\nFirst.\nChapter 2 — Departure\nSecond.',2],
 ['mentions inside sentences','Chapter 1\nChapter two was the hardest part to write.\nBook of Spells.\npart of his history.\nChapter 2\nEnd.',2],
 ['zero-width spaces and page breaks','\uFEFFChapter 1\u200b\r\nFirst.\f\r\nChapter 2\r\nSecond.',2],
 ['numbered titles without separator','Chapter 1 The Arrival\n\nFirst.\n\nChapter 2 The Escape\n\nSecond.',2],
 ['punctuated bare headings','Chapter 1.\nFirst.\nChapter 2:\nSecond.',2],
 ['special sections','Prologue\nBefore.\nChapter 1\nStory.\nEpilogue\nAfter.',3],
 ['prologue prose','Chapter 1\nPrologue to disaster, he thought.\nMore prose.',1],
 ['unmarked manuscript','Some prose.\n\nMore prose.',1],
 ['empty','\uFEFF\u200b\n\n',0],
];
for(const [name,text,count] of tests){assert.equal(parse(text).length,count,name);console.log('PASS',name)}
if(process.argv[2]){
 const source=fs.readFileSync(process.argv[2],'utf8'),chapters=parse(source);
 assert.equal(chapters.length,20,'Uploaded manuscript must yield 20 chapters');
 assert.deepEqual(Array.from(chapters,c=>c.title),Array.from({length:20},(_,i)=>'Chapter '+(i+1)));
 const expected=source.replace(/\r\n?/g,'\n').replace(/\f/g,'\n').replace(/[\u200B\uFEFF]/g,'').split('\n')
   .filter(l=>!/^Chapter \d+$/.test(l.trim())).join(' ').split(/\s+/u).filter(Boolean);
 const actual=chapters.map(c=>c.body).join(' ').split(/\s+/u).filter(Boolean);
 assert.deepEqual(actual,expected,'Every body word must remain in source order');
 console.log('PASS uploaded manuscript: 20 chapters; all body words preserved');
 console.log(JSON.stringify(chapters.map(c=>({title:c.title,words:c.words}))));
}
// Exercise the real preview handler with mocked auth. No persistence is available.
if (process.argv[2]) {
 const Module=require('module');
 const load=(rel)=>{
  const file=root+'/'+rel,m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(root);
  const req=m.require.bind(m);
  m.require=n=>n==='@/lib/auth'?{createServerSupabaseClient:async()=>({auth:{getUser:async()=>({data:{user:{id:'test-user'}}})}})}:
    n.startsWith('@/lib/')?load('src/lib/'+n.slice(6)+'.ts'):req(n);
  m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
  return m.exports;
 };
 (async()=>{
  const route=load('src/app/api/studio/import/route.ts'),form=new FormData();
  form.append('file',new File([fs.readFileSync(process.argv[2])],path.basename(process.argv[2]),{type:'text/plain'}));
  const response=await route.POST(new Request('http://localhost/api/studio/import',{method:'POST',body:form}));
  assert.equal(response.status,200);
  const data=await response.json();assert.equal(data.chapters.length,20);
  assert.equal(data.chapters[1].words,4517);assert.equal(data.chapters[2].words,4297);
  console.log('PASS real import preview handler returns 20 intact chapters');
 })().catch(e=>{console.error(e);process.exitCode=1});
}
