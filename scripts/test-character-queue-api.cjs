const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const id='eebcf2ad-5850-4c1a-af68-4ba6ba641757',character='1d6646a5-ebfc-4457-aa0c-3c109f523659',project='b06d8074-13ab-4be4-9d19-908a9243a537';
let config,calls,queries,background;
function query(table){const filters=[];let select='';const q=new Proxy({}, {get(_,key){if(key==='then')return resolve=>{queries.push({table,filters,select});const data=table==='character_conversations'?(config.noConversation?null:{id:'conversation'}):table==='character_chat_turns'?(config.noTurn?null:{id,user_text:'Hey',reply:config.accepted?'Hi.':null,status:config.accepted?'accepted':'pending'}):table==='character_work'?(filters.some(f=>f[0]==='id'&&f[1]==='memory')?{status:config.memoryStatus??'ready',error_code:'empty_story'}:{status:config.jobStatus??'queued',memory_id:'memory',error_code:'request_failed'}):null;return Promise.resolve({data,error:config.readError?{}:null}).then(resolve);};if(key==='select')return x=>{select=x;return q;};if(key==='eq')return(k,v)=>{filters.push([k,v]);return q;};return()=>q;}});return q;}
const db={from:query,async rpc(name,args){calls.push({name,args});return{data:config.queueError?{error:config.queueError}:{id,status:'queued'},error:config.dbError?{}:null};}};
function load(rel){const file=path.join(root,rel),m=new Module(file,module);m.paths=Module._nodeModulePaths(root);const original=m.require.bind(m);m.require=n=>{
 if(n==='next/server')return{after:fn=>background.push(fn)};
 if(n==='@/lib/posthog-server')return{captureServerEvent:async()=>{}};
 if(n==='@/lib/character-chat-diagnostics')return{characterFailureDetails:()=>({category:'database'})};
 if(n==='@/lib/auth')return{createServiceClient:()=>db};
 if(n==='@/lib/character-worker')return{characterQueueTrialLimit:()=>50,runCharacterWorker:async()=>{calls.push({name:'worker'});}};
 if(n==='@/lib/character-chat-server')return{characterUUID:x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x),characterOwner:async p=>config.ownerError?{error:Response.json({error:'Forbidden'},{status:404})}:{user:{id:'owner'},project:{id:p}},loadCharacterAccess:async()=>({paid:false,remaining:49}),characterServiceError:()=>Response.json({error:'Unavailable'},{status:503})};
 return original(n);
};m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);return m.exports;}
const route=load('src/app/api/studio/characters/[characterId]/chat/route.ts'),warm=load('src/app/api/studio/characters/[characterId]/prepare/route.ts');
const params={params:Promise.resolve({characterId:character})};
const request=body=>({headers:new Headers(),json:async()=>body});
const send=()=>route.POST(request({projectId:project,requestId:id,message:'Hey'}),params);
const read=()=>route.GET({nextUrl:new URL(`http://localhost/chat?projectId=${project}&requestId=${id}`)},params);
let count=0;async function test(name,fn){config={};calls=[];queries=[];background=[];await fn();count++;console.log('PASS '+name);}
(async()=>{
 await test('admission persists a request and returns 202 before model work starts',async()=>{const r=await send();assert.equal(r.status,202);assert.equal((await r.json()).requestId,id);assert.equal(calls[0].name,'queue_character_message');assert.equal(calls[0].args.p_user_id,'owner');assert.equal(background.length,1);assert.ok(!calls.some(c=>c.name==='worker'));await background[0]();assert.ok(calls.some(c=>c.name==='worker'));});
 await test('invalid or unowned requests cannot enqueue any model work',async()=>{config.ownerError=true;assert.equal((await send()).status,404);assert.equal(calls.length,0);config={};assert.equal((await route.POST(request({projectId:project,requestId:'bad',message:'Hey'}),params)).status,400);assert.equal(calls.length,0);});
 await test('admission preserves entitlement, conflict and concurrency errors',async()=>{for(const [code,status]of[['trial_exhausted',403],['busy',409],['request_conflict',409]]){config.queueError=code;assert.equal((await send()).status,status);}assert.equal(background.length,0);});
 await test('status reads are scoped to exact owner project character and conversation',async()=>{const r=await read();assert.equal((await r.json()).phase,'reply');const turns=queries.find(q=>q.table==='character_chat_turns');assert.ok(turns.filters.some(f=>f[0]==='user_id'&&f[1]==='owner'));assert.ok(turns.filters.some(f=>f[0]==='conversation_id'&&f[1]==='conversation'));const work=queries.find(q=>q.table==='character_work');assert.ok(work.filters.some(f=>f[0]==='project_id'&&f[1]===project));assert.ok(work.filters.some(f=>f[0]==='character_id'&&f[1]===character));assert.equal(calls.length,0);assert.ok(queries.every(q=>!/payload|checkpoints|result/.test(q.select)));});
 await test('incomplete memory is application progress and does not expose provisional replies',async()=>{config.memoryStatus='running';const data=await(await read()).json();assert.deepEqual(data,{status:'pending',phase:'memory'});assert.ok(!('turn'in data));});
 await test('only accepted persisted turns are delivered with refreshed access',async()=>{config.accepted=true;const r=await read();const data=await r.json();assert.equal(data.status,'accepted');assert.equal(data.turn.id,id);assert.equal(data.access.remaining,49);assert.equal(r.headers.get('Cache-Control'),'private, no-store');});
 await test('failed preparation returns a specific safe message without leaking private data',async()=>{config.memoryStatus='failed';const r=await read();assert.equal(r.status,503);assert.match((await r.json()).error,/Write some story prose/);});
 await test('unknown conversations and requests return no work or another users result',async()=>{config.noConversation=true;assert.equal((await read()).status,404);assert.ok(!queries.some(q=>q.table==='character_chat_turns'));config={noTurn:true};assert.equal((await read()).status,404);});
 await test('opening preparation is independently queued and never charges a chat turn',async()=>{const r=await warm.POST(request({projectId:project}),params);assert.equal(r.status,202);assert.equal(calls[0].name,'queue_character_memory');assert.equal(calls.length,1);assert.equal(background.length,1);});
 console.log(`\n${count} queue API checks passed.`);
})().catch(e=>{console.error(e);process.exitCode=1;});
