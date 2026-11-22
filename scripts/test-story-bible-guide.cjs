const fs=require('fs'),path=require('path'),Module=require('module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const file=root+'/src/app/studio/[projectId]/bible/_components/story-bible-guide.tsx',mod=new Module(file,module);
mod.filename=file;mod.paths=Module._nodeModulePaths(root);
mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
const {default:Guide,STORY_BIBLE_GUIDE_SECTIONS:sections}=mod.exports;
const React=require(root+'/node_modules/react'),{renderToStaticMarkup}=require(root+'/node_modules/react-dom/server');
const html=renderToStaticMarkup(React.createElement(Guide));
assert.equal(sections.length,9);
assert.equal((html.match(/<details/g)||[]).length,10);
assert.ok(!html.includes('<details open'),'guide begins collapsed');
console.log('PASS full handbook and nine independently expandable topics render');
const view=fs.readFileSync(root+'/src/app/studio/[projectId]/bible/_components/bible-view.tsx','utf8');
for(const section of sections){
 assert.ok(view.includes('id="'+section.target+'"'),'missing target '+section.target);
 assert.ok(html.includes('href="#'+section.target+'"'));
}
console.log('PASS all handbook links resolve to real Story Bible sections');
for(const topic of ['Braindump','Genre','Style &amp; Voice','Characters &amp; World','Chapter Summaries','Synopsis','What the Story Still Owes','Refresh Story Bible','long manuscript']){
 assert.ok(html.includes(topic),'missing topic '+topic);
}
for(const phrase of ['who knows a secret','planned growth','limits, costs and exceptions','before building memory']){
 assert.ok(html.includes(phrase),'missing practical guidance '+phrase);
}
assert.ok(html.includes('not a guarantee'));
assert.ok(!html.includes('<button'),'reading guide cannot trigger generation or edit a field');
console.log('PASS facts, future plans, character intent and model limitations explained');
