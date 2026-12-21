// Model-free contracts for server-triggered messages, inbox and preferences.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ts = require(root + '/node_modules/typescript');
const coreFile = path.join(root, 'src/lib/character-chat.ts'), coreModule = new Module(coreFile,module);
coreModule._compile(ts.transpileModule(fs.readFileSync(coreFile,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,coreFile);
const core = coreModule.exports;
const ids = { project:'b06d8074-13ab-4be4-9d19-908a9243a537', character:'1d6646a5-ebfc-4457-aa0c-3c109f523659', turn:'eebcf2ad-5850-4c1a-af68-4ba6ba641757' };
const packet = {version:core.CHARACTER_PACKET_VERSION,name:'June',facts:[],changes:[],previous_facts:[]};
const authorTurn = {id:'previous',user_text:'Hi.',reply:'Hello.',story_revision:2,created_at:'2026-12-14'};
let config,calls,queries,prepared,generated,history;
function query(table,data) {
  const record={table,operations:[]}; queries.push(record);
  const q = new Proxy({}, {get(_,key) {
    if (key==='then') return fn=>Promise.resolve({data,error:null}).then(fn);
    return (...args)=>{record.operations.push([key,...args]);return q;};
  }});
  return q;
}
const admin={
  async rpc(name,args) {
    calls.push({name,args});
    if(name==='begin_character_outreach') return {data:config.begin??{request_id:ids.turn,lease_token:'token',conversation_id:'conversation',character_id:ids.character},error:null};
    if(name==='character_story_snapshot') return {data:{revision:2,chapters:[]},error:null};
    if(name==='finish_character_outreach') return {data:config.finish??(args.p_reply===null?{skipped:'silent'}:{turn:{id:ids.turn}}),error:null};
    return {data:null,error:null};
  },
  from(table) {
    if(table==='character_chat_states') return query(table,config.state??{story_revision:2,packet});
    if(table==='character_chat_reports') return query(table,config.reports??[]);
    if(table==='character_chat_turns') return query(table,config.inboxMode?(config.unread??[]):config.history??[authorTurn]);
    if(table==='character_conversations') return query(table,config.inboxMode?(config.conversations??[]):config.preferenceMissing?null:{id:'conversation'});
    throw new Error('Unexpected table '+table);
  },
};
function load(rel) {
  const file=path.join(root,rel), m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(root);
  const original=m.require.bind(m);
  m.require=name=>{
    if(name==='@/lib/auth')return {createServiceClient:()=>admin};
    if(name==='@/lib/character-chat')return core;
    if(name==='@/lib/character-chat-server')return {
      characterUUID:value=>typeof value==='string'&&/^[a-f0-9-]{36}$/.test(value),
      characterOwner:async()=>config.ownerError?{error:Response.json({error:'Not found'},{status:404})}:{user:{id:'owner'},project:{id:ids.project},db:{from:()=>query('entities',{name:'June'})}},
      characterServiceError:()=>Response.json({error:'Unavailable'},{status:503}),
    };
    if(name==='@/lib/character-chat-ai')return {
      characterStoryFingerprint:()=>'digest',
      prepareCharacterPacket:async()=>{prepared++;return packet;},
      generateCharacterInitiative:async(_,turns)=>{generated++;history=turns;if(config.modelFailure)throw new Error('Verification failed');return Object.hasOwn(config,'opening')?config.opening:'Want some company?';},
    };
    return original(name);
  };
  m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
  return m.exports;
}
const outreach=load('src/app/api/studio/characters/outreach/route.ts');
const inbox=load('src/app/api/studio/characters/inbox/route.ts');
const conversation=load('src/app/api/studio/characters/[characterId]/route.ts');
const params={params:Promise.resolve({characterId:ids.character})};
const request=(body,method='POST')=>new Request('http://localhost/api/studio/characters/outreach',{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const send=()=>outreach.POST(request({projectId:ids.project}));
const getRequest=()=>({nextUrl:new URL('http://localhost/api/studio/characters/inbox?projectId='+ids.project)});
let passed=0;
async function test(name,fn){config={};calls=[];queries=[];prepared=generated=0;history=[];await fn();passed++;console.log('PASS',name);}
(async()=>{
  await test('invalid or unowned outreach requests never reserve an account or invoke models',async()=>{
    assert.equal((await outreach.POST(request({}))).status,400);
    config.ownerError=true;assert.equal((await send()).status,404);
    assert.deepEqual(calls,[]);assert.equal(generated,0);
  });
  await test('all server eligibility gates skip without manuscript preparation or model calls',async()=>{
    for(const skipped of ['not_due','busy','cooldown','unread','access','not_found']){
      config.begin={skipped};const response=await send();assert.equal(response.status,200);assert.equal((await response.json()).skipped,true);
    }
    assert.equal(prepared,0);assert.equal(generated,0);
    assert.ok(calls.every(call=>call.name==='begin_character_outreach'));
  });
  await test('only audited openings are passed to the separate zero-charge finish transaction',async()=>{
    const response=await send();assert.deepEqual(await response.json(),{sent:true});
    const finish=calls.find(call=>call.name==='finish_character_outreach');
    assert.equal(finish.args.p_reply,'Want some company?');assert.equal(finish.args.p_revision,2);
    assert.equal(prepared,0);assert.equal(generated,1);
    assert.ok(!calls.some(call=>/credit|quota|finish_character_turn|begin_character_turn/.test(call.name)));
    assert.ok(!calls.some(call=>call.name==='abort_character_turn'));
  });
  await test('current personal packets are reused and stale memory defers optional outreach',async()=>{
    config.state={story_revision:2,packet};await send();assert.equal(prepared,0);
    config.state={story_revision:1,packet:{...packet,source_digest:'digest'}};await send();assert.equal(prepared,0);
    config.state={story_revision:1,packet:{...packet,source_digest:'old'}};assert.equal((await (await send()).json()).skipped,true);assert.equal(prepared,0);
    config.state={story_revision:2,packet:{...packet,version:1}};assert.equal((await (await send()).json()).skipped,true);assert.equal(prepared,0);
  });
  await test('reported exchanges are excluded and character-only history remains character-only',async()=>{
    config.history=[authorTurn,{id:'opening',user_text:null,reply:'Want company?',initiated_by_character:true,story_revision:2,created_at:'2026-12-15'},{id:'reported',user_text:'Secret?',reply:'Invented.',story_revision:2,created_at:'2026-12-16'}];
    config.reports=[{turn_id:'reported'}];await send();
    assert.ok(!history.some(turn=>turn.id==='reported'));
    assert.equal(history.find(turn=>turn.id==='opening').user_text,null);
  });
  await test('silence is persisted as no message and releases the account lease',async()=>{
    config.opening=null;assert.deepEqual(await (await send()).json(),{skipped:true});
    assert.equal(calls.find(call=>call.name==='finish_character_outreach').args.p_reply,null);
    assert.ok(calls.some(call=>call.name==='abort_character_turn'));
  });
  await test('failed verification never reaches delivery and releases the exact reservation',async()=>{
    config.modelFailure=true;assert.equal((await send()).status,503);
    assert.ok(!calls.some(call=>call.name==='finish_character_outreach'));
    const abort=calls.find(call=>call.name==='abort_character_turn');assert.equal(abort.args.p_request_id,ids.turn);assert.equal(abort.args.p_lease_token,'token');
  });
  await test('stale stories, mute changes, entitlement loss and expired leases never announce delivery',async()=>{
    for(const skipped of ['story_changed','not_found','access','lease_expired']){
      config.finish={skipped};assert.deepEqual(await (await send()).json(),{skipped:true});
    }
    assert.equal(calls.filter(call=>call.name==='abort_character_turn').length,4);
  });
  await test('inbox reads are owner scoped, do not generate messages, and do not mark anything read',async()=>{
    config.inboxMode=true;config.unread=[{id:ids.turn,conversation_id:'own'},{id:'orphan',conversation_id:'missing'}];
    config.conversations=[{id:'own',project_id:ids.project,character_id:ids.character}];
    const response=await inbox.GET(getRequest());assert.equal(response.headers.get('Cache-Control'),'private, no-store');
    assert.deepEqual((await response.json()).unread,[{id:ids.turn,projectId:ids.project,characterId:ids.character}]);
    for(const table of ['character_chat_turns','character_conversations'])assert.ok(queries.find(q=>q.table===table).operations.some(op=>op[0]==='eq'&&op[1]==='user_id'&&op[2]==='owner'));
    assert.deepEqual(calls,[]);assert.equal(generated,0);
  });
  await test('read acknowledgements validate IDs and pass ownership and explicit message IDs to the server RPC',async()=>{
    assert.equal((await conversation.POST(request({projectId:ids.project,turnIds:['invalid']}),params)).status,400);
    assert.equal((await conversation.POST(request({projectId:ids.project,turnIds:Array(41).fill(ids.turn)}),params)).status,400);
    assert.deepEqual(calls,[]);
    assert.equal((await conversation.POST(request({projectId:ids.project,turnIds:[ids.turn]}),params)).status,200);
    assert.deepEqual(calls[0],{name:'read_character_messages',args:{p_user_id:'owner',p_project_id:ids.project,p_character_id:ids.character,p_turn_ids:[ids.turn]}});
  });
  await test('unowned read acknowledgements and preferences never write',async()=>{
    config.ownerError=true;
    assert.equal((await conversation.POST(request({projectId:ids.project,turnIds:[ids.turn]}),params)).status,404);
    assert.equal((await conversation.PATCH(request({projectId:ids.project,outreachEnabled:false},'PATCH'),params)).status,404);
    assert.deepEqual(calls,[]);assert.deepEqual(queries,[]);
  });
  await test('per-character preferences are validated and restricted to an existing owned conversation',async()=>{
    assert.equal((await conversation.PATCH(request({projectId:ids.project,outreachEnabled:'false'},'PATCH'),params)).status,400);
    const response=await conversation.PATCH(request({projectId:ids.project,outreachEnabled:false},'PATCH'),params);
    assert.deepEqual(await response.json(),{outreachEnabled:false});
    const q=queries.find(q=>q.table==='character_conversations');
    assert.ok(q.operations.some(op=>op[0]==='eq'&&op[1]==='user_id'&&op[2]==='owner'));
    assert.ok(q.operations.some(op=>op[0]==='eq'&&op[1]==='project_id'&&op[2]===ids.project));
    config.preferenceMissing=true;
    assert.equal((await conversation.PATCH(request({projectId:ids.project,outreachEnabled:false},'PATCH'),params)).status,404);
  });
  console.log(`\n${passed} outreach API checks passed.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
