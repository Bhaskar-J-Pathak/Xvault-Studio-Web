const fs=require('fs'),path=require('path'),Module=require('module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const file=root+'/src/app/studio/[projectId]/bible/_components/style-voice-guide.tsx';
const mod=new Module(file,module);mod.filename=file;mod.paths=Module._nodeModulePaths(root);
mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
const {default:Guide,STYLE_VOICE_PROMPTS,appendStyleVoicePrompts:append}=mod.exports;
for(const notes of ['', 'My existing voice notes.', 'Keep this exact spacing.  \n', 'Existing paragraph.\n\n']){
 const result=append(notes);
 assert.ok(result.startsWith(notes),'preserve existing notes exactly');
 assert.ok(result.endsWith(STYLE_VOICE_PROMPTS),'append blank prompts');
 assert.equal(append(result),result,'do not duplicate prompts');
}
console.log('PASS starter prompts preserve notes and are idempotent');
const React=require(root+'/node_modules/react'),{renderToStaticMarkup}=require(root+'/node_modules/react-dom/server');
let calls=0;
const markup=renderToStaticMarkup(React.createElement(Guide,{onAddPrompts:()=>calls++,promptsAdded:false}));
assert.equal(calls,0,'rendering guide must not change notes');
assert.ok(markup.includes('aria-labelledby="style-voice-guide-title"'));
assert.ok(markup.includes('id="style-voice-guide"'));
assert.ok(markup.includes('temperament and motives'));
assert.ok(markup.includes('warm family story'));
assert.ok(markup.includes('tense character drama'));
assert.ok(markup.includes('Add starter prompts to my notes'));
const used=renderToStaticMarkup(React.createElement(Guide,{onAddPrompts:()=>calls++,promptsAdded:true}));
assert.ok(used.includes('disabled=""'));
console.log('PASS guide renders labeled guidance and examples without editing notes');
console.log('PASS template action disabled after prompts are present');
