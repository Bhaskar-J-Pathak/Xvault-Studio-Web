const fs=require('fs'),path=require('path'),Module=require('module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),matter=require(root+'/node_modules/gray-matter'),ts=require(root+'/node_modules/typescript');
const slugs=['how-to-use-a-story-bible','how-to-keep-ai-characters-from-forgiving-too-easily','character-growth-or-continuity-error'];
(async()=>{
 const {compile}=await import(root+'/node_modules/@mdx-js/mdx/index.js');
 const variants=new Set();
 for(const slug of slugs){
  const source=fs.readFileSync(root+'/content/blog/'+slug+'.mdx','utf8'),{data,content}=matter(source);
  assert.ok(!/[\u2014\u2015]/u.test(source),'em dash in '+slug);
  for(const field of ['title','description','date','tags','readTime','author'])assert.ok(data[field],field+' missing');
  assert.equal(data.date,'2026-11-21');
  await compile(content,{outputFormat:'function-body'});
  const demo=content.match(/<WritingGuideDemo variant="([^"]+)"\s*\/>/);
  assert.ok(demo,'missing animated demo');variants.add(demo[1]);
  for(const match of content.matchAll(/\]\(\/blog\/([a-z0-9-]+)\)/g))
   assert.ok(fs.existsSync(root+'/content/blog/'+match[1]+'.mdx'),'broken internal link '+match[1]);
  console.log('PASS metadata, MDX, no em dashes, animation and links:',slug,'('+content.split(/\s+/).length+' words)');
 }
 assert.deepEqual([...variants].sort(),['bible','conflict','continuity']);
 const componentPath=root+'/src/components/blog/WritingGuideDemo.tsx',source=fs.readFileSync(componentPath,'utf8');
 assert.ok(!/[\u2014\u2015]/u.test(source),'em dash in demo text');
 assert.ok(fs.readFileSync(root+'/src/app/blog/[slug]/page.tsx','utf8').includes('  WritingGuideDemo,'));
 const mod=new Module(componentPath,module);mod.filename=componentPath;mod.paths=Module._nodeModulePaths(root);
 mod._compile(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,componentPath);
 const React=require(root+'/node_modules/react'),{renderToStaticMarkup}=require(root+'/node_modules/react-dom/server');
 for(const variant of variants){
  const html=renderToStaticMarkup(React.createElement(mod.exports.WritingGuideDemo,{variant}));
  assert.equal((html.match(/aria-pressed=/g)||[]).length,3);
  assert.ok(html.includes('aria-live="polite"'));
  assert.ok(html.includes('min-h-11'));
  assert.ok(!html.includes('opacity:0'),'initial illustration must be visible');
 }
 console.log('PASS all three animated demos render visible content with accessible controls');
})().catch(e=>{console.error(e);process.exitCode=1});
