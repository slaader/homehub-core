// Renaming a project's id, ticket key and linked Wiki space (server/project-lifecycle.mjs → rename): what moves,
// what stays, and that the old addresses keep leading to the project over HTTP and MCP.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {copyFile,mkdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {hub} from './hub-helper.mjs';
import {DB_SCHEMA,openDb} from '../server/db.mjs';

const base='/api/tickets/projects',PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const text=value=>({t:'text',text:value});

async function fixture(t,options){
 const h=await hub(t,options);
 async function read(response,status=200){
  const res=await response,body=await res.json();
  assert.equal(res.status,status,JSON.stringify(body));
  return body;
 }
 const get=(url,status=200,headers=h.admin)=>read(fetch(h.origin+url,{headers}),status);
 const post=(url,body,status=200,headers=h.admin)=>read(h.post(url,body,headers),status);
 const put=(url,bytes,status=201,headers=h.admin)=>read(fetch(h.origin+url,{method:'PUT',headers:{Origin:h.origin,'Content-Type':'application/octet-stream',...headers},body:bytes}),status);
 const agent=(await h.account('rename-agent',['read','tickets:write','references:write','review:write'])).headers;
 async function call(name,args,headers=agent){
  const {result}=await post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},200,headers);
  return result;
 }
 const tool=async(name,args,headers)=>{
  const result=await call(name,args,headers);
  assert.equal(result.isError,false,JSON.stringify(result.content));
  return result.structuredContent;
 };
 const project=async id=>(await get('/api/tickets')).projects.find(p=>p.id===id);
 const rename=async(id,change,status=200)=>post(base+'/rename',{id,rev:(await project(id)).rev,...change},status);
 return {...h,get,post,put,call,tool,project,rename,agent,db:openDb(path.join(h.dir,'hub.db'))};
}

// A project with one of everything that names it, and a second project whose wiki mentions it.
async function populated(t,options){
 const f=await fixture(t,options),{get,post,put}=f;
 const made=await post(base,{id:'alpha',key:'ALPHA',name:'Alpha',createWiki:true},201);
 await post(base,{id:'other',key:'OTH',name:'Other',createWiki:true},201);
 await post('/api/tickets/releases',{project:'alpha',version:'1.0'});
 const epic=await post('/api/tickets/epics/create',{project:'alpha',title:'First epic',release:'1.0'},201);
 const first=await post('/api/tickets',{project:'alpha',title:'Lantern marker',release:'1.0'},201);
 const second=await post('/api/tickets',{project:'alpha',title:'Second item',epic:epic.id},201);
 await post('/api/tickets/comment',{id:second.id,text:`See ${first.id} and @[First](ref:ticket/${first.id}).`});
 await put(`/api/tickets/${first.id}/attachments?name=note.txt`,Buffer.from('attached words'));
 const {home}=await get('/api/wiki/alpha');
 const upload=await post('/api/wiki/uploads',{project:'alpha',name:'pic.png',size:PNG.length,digest:sha(PNG)},201);
 await put(`/api/wiki/uploads/${upload.uploadId}?offset=0`,PNG,200);
 const {asset}=await post('/api/wiki/uploads/finish',{uploadId:upload.uploadId});
 const child=await post('/api/wiki/pages',{project:'alpha',title:'Guide',requestId:'guide-1',doc:{v:1,blocks:[
  {t:'p',c:[text('See '),{t:'ticket',id:first.id},{t:'ref',kind:'epic',id:epic.id,label:'First epic'},{t:'ref',kind:'wiki',id:'alpha/'+home,label:'Home'},{t:'ref',kind:'project',id:'alpha',label:'Alpha'}]},
  {t:'attachments',id:'files',attachments:[{assetId:asset.id,label:'Picture'}]},
  {t:'html',id:'habcdefgh',label:'Static',height:100,source:'<p>static</p>'}]}},201);
 await post('/api/references/share',{kind:'ticket',id:first.id,rev:0});
 await post('/api/references/share',{kind:'wiki',id:'alpha/'+child.id,rev:0});
 const local=await post('/api/references/local/save',{project:'alpha',kind:'custom',label:'Trooper'});
 const otherHome=(await get('/api/wiki/other')).home;
 const mention=await post('/api/wiki/pages/update',{project:'other',id:otherHome,rev:1,doc:{v:1,blocks:[
  {t:'p',c:[{t:'ref',kind:'wiki',id:'alpha/'+child.id,label:'Guide'},{t:'ticket',id:first.id}]}]}});
 const review=await post('/api/review/publish',{project:'alpha',title:'Lantern looks',tickets:[first.id],items:[{id:'look',title:'Look',kind:'html',
  variants:[{id:'a',media:[{type:'text/html',html:'<p>A</p>'}]}]}]},201);
 return {...f,made,epic,first,second,home,asset,child,local,otherHome,mention,review};
}
const settled=f=>f.handler.state('tracker').ticketSearch.whenIdle();

test('a full rename keeps records, revisions and history and answers both old and new addresses',async t=>{
 const f=await populated(t),{get,post,project}=f;
 const before={first:await get('/api/tickets/ALPHA-1'),second:await get('/api/tickets/ALPHA-2'),page:await get('/api/wiki/alpha/pages/'+f.child.id),
  review:await get('/api/review/sets/'+f.review.id)};
 const saved=await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 assert.deepEqual([saved.id,saved.key,saved.wikiId,saved.rev,saved.dryRun],['beta','BETA','beta',f.made.rev+1,false]);
 assert.deepEqual(saved.changes,{id:{from:'alpha',to:'beta'},key:{from:'ALPHA',to:'BETA'},wikiId:{from:'alpha',to:'beta'}});
 assert.deepEqual(saved.counts,{epics:1,tickets:2,releases:1,wikiPages:2,wikiFiles:1,reviewSets:1,localReferences:1,mentions:2});
 const row=await project('beta');
 assert.deepEqual([row.key,row.name,row.formerIds,row.formerKeys],['BETA','Alpha',['alpha'],['ALPHA']]);
 assert.equal(await project('alpha'),undefined);

 // Tickets, epics, releases: the same record under the new id, whichever id asks.
 for(const id of ['ALPHA-1','BETA-1']){
  const ticket=await get('/api/tickets/'+id);
  assert.deepEqual([ticket.id,ticket.project,ticket.rev,ticket.updatedAt,ticket.history,ticket.release],
   ['BETA-1','beta',before.first.rev,before.first.updatedAt,before.first.history,'1.0']);
  const file=await fetch(`${f.origin}/api/tickets/${id}/attachments/${ticket.attachments[0].id}`,{headers:f.admin});
  assert.equal(await file.text(),'attached words');
 }
 const second=await get('/api/tickets/ALPHA-2');
 assert.equal(second.epic,'BETA-E1');
 assert.deepEqual(second.comments,before.second.comments,'comment text stays as it was written');
 assert.equal((await get('/api/tickets/epics/ALPHA-E1')).id,'BETA-E1');
 for(const query of ['project=alpha','project=beta','epic=ALPHA-E1&project=alpha']){
  const list=await get('/api/tickets?'+query);
  assert.deepEqual(list.tickets.map(x=>x.id).sort(),query.startsWith('epic')?['BETA-2']:['BETA-1','BETA-2']);
 }
 const releases=(await get('/api/tickets?project=beta')).releases;
 assert.deepEqual(releases.map(r=>[r.project,r.version,r.total]),[['beta','1.0',1]]);
 assert.equal((await post('/api/tickets',{project:'alpha',title:'After the rename'},201)).id,'BETA-3');
 assert.equal((await post('/api/tickets/epics/create',{project:'alpha',title:'Next epic'},201)).id,'BETA-E2');

 // Wiki: page ids, revisions, history, files and typed links.
 for(const space of ['alpha','beta']){
  const listed=await get('/api/wiki/'+space);
  assert.deepEqual([listed.id,listed.projectId,listed.home,listed.formerIds],['beta','beta',f.home,['alpha']]);
  const page=await get(`/api/wiki/${space}/pages/${f.child.id}`);
  assert.deepEqual([page.project,page.rev,page.history,page.updatedAt],['beta',before.page.rev,before.page.history,before.page.updatedAt]);
  assert.deepEqual(page.doc.blocks[0].c.slice(1).map(run=>run.id),['BETA-1','BETA-E1','beta/'+f.home,'beta']);
  assert.deepEqual(page.links.tickets,['BETA-1']);
  assert.equal(page.assets[0].url,'/api/wiki/beta/assets/'+f.asset.id);
  const file=await fetch(`${f.origin}/api/wiki/${space}/assets/${f.asset.id}`,{headers:f.admin});
  assert.equal(file.status,200);assert.deepEqual(Buffer.from(await file.arrayBuffer()),PNG);
  const frame=await fetch(`${f.origin}/api/wiki/frame/${space}/${f.child.id}/habcdefgh`,{headers:f.admin});
  assert.match(await frame.text(),/static/);
  assert.equal((await get(`/api/wiki/${space}/assets`)).assets.length,1);
 }
 for(const id of ['ALPHA-1','BETA-1'])assert.deepEqual((await get(`/api/wiki/tickets/${id}/backlinks`)).pages.map(p=>p.project).sort(),['beta','other']);
 const other=await get('/api/wiki/other/pages/'+f.otherHome);
 assert.deepEqual([other.rev,other.doc.blocks[0].c.map(run=>run.id)],[f.mention.rev,['beta/'+f.child.id,'BETA-1']]);

 // Review, references and the search.
 const set=await get('/api/review/sets/'+f.review.id);
 assert.deepEqual([set.project,set.tickets,set.rev],['beta',['BETA-1'],before.review.rev]);
 for(const query of ['project=alpha','project=beta','ticket=ALPHA-1'])assert.equal((await get('/api/review?status=all&'+query)).sets.length,1,query);
 const localRefs=await get('/api/references?scope=local&kind=custom&project=alpha');
 assert.deepEqual(localRefs.items.map(r=>[r.id,r.project]),[[f.local.id,'beta']]);
 const item=await get('/api/references/item?kind=ticket&id=ALPHA-1');
 assert.deepEqual([item.record.id,item.record.scope,item.note.shared],['BETA-1','global',true]);
 assert.deepEqual(item.usages.map(u=>u.source.id).sort(),['BETA-2','beta/'+f.child.id,'other/'+f.otherHome].sort());
 const [found]=(await post('/api/references/resolve',{refs:[{kind:'ticket',id:'ALPHA-1'}]})).items;
 assert.deepEqual([found.id,found.href,found.label,found.requested],['BETA-1','#items/BETA-1','Lantern marker',['ALPHA-1']]);
 await settled(f);
 for(const project of ['alpha','beta'])assert.deepEqual((await get(`/api/search?q=Lantern&project=${project}`)).results.map(r=>r.id).sort(),['BETA-1',f.review.id].sort());
 for(const q of ['ALPHA-1','BETA-1'])assert.equal((await get('/api/search?kind=ticket&q='+q)).results[0].id,'BETA-1',q);
 assert.equal((await get('/api/search?kind=epic&q=ALPHA-E1')).results[0].id,'BETA-E1');
 assert.deepEqual((await get('/api/tickets/search/hybrid?query=attached&project=alpha')).results.map(r=>[r.ticket,r.project]),[['BETA-1','beta']]);
 assert.ok((await get('/api/tickets/search/hybrid?query=ALPHA-1')).results.some(r=>r.ticket==='BETA-1'&&r.source==='ticket'));
 assert.equal(f.db.db.prepare("SELECT count(*) n FROM docs WHERE id LIKE 'alpha/%' OR id LIKE 'ALPHA-%' OR id='alpha'").get().n,0);
 assert.equal(f.db.db.prepare("SELECT count(*) n FROM search WHERE id LIKE 'ALPHA-%' OR project='alpha'").get().n,0);
});

test('writes and MCP arguments with the old names reach the renamed records',async t=>{
 const f=await populated(t),{tool,call}=f;
 const plan=await tool('project_rename',{id:'alpha',newId:'beta',newKey:'BETA',newWikiId:'gamma',dryRun:true});
 const saved=await tool('project_rename',{id:'alpha',rev:plan.rev,newId:'beta',newKey:'BETA',newWikiId:'gamma'});
 assert.equal(saved.wikiId,'gamma');
 // A revision read under the old id is still the right one.
 const updated=await tool('ticket_update',{id:'ALPHA-1',rev:f.first.rev,status:'done',epic:'ALPHA-E1'});
 assert.deepEqual([updated.id,updated.status,updated.epic],['BETA-1','done','BETA-E1']);
 assert.equal((await tool('ticket_comment',{id:'ALPHA-1',text:'By the old id, @[Epic](ref:epic/ALPHA-E1)'})).id,'BETA-1');
 assert.equal((await tool('ticket_get',{id:'ALPHA-2'})).id,'BETA-2');
 const small=await tool('ticket_attachment_put',{id:'ALPHA-2',name:'a.txt',data:Buffer.from('small').toString('base64')});
 assert.equal((await tool('ticket_attachment_get',{id:'ALPHA-2',attachment:small.attachments[0].id})).ticket,'BETA-2');
 const epic=await tool('epic_get',{id:'ALPHA-E1'});
 assert.equal((await tool('epic_update',{id:'ALPHA-E1',rev:epic.rev,status:'in-progress'})).id,'BETA-E1');
 assert.equal((await tool('epics_list',{project:'alpha'})).total,1);
 assert.equal((await tool('tickets_list',{project:'alpha'})).total,2);
 assert.equal((await tool('ticket_search',{query:'Lantern',project:'alpha'})).tickets[0].id,'BETA-1');
 const release=(await tool('tickets_list',{project:'beta'})).releases[0];
 assert.equal((await tool('release_save',{project:'alpha',version:'1.0',rev:release.rev,notes:'Changed'})).project,'beta');
 assert.equal((await tool('project_save',{id:'alpha',key:'ALPHA',rev:saved.rev,description:'By the old id'})).id,'beta');
 // Any of the names lists the wiki; its pages and files take the id of the space, current or former.
 for(const project of ['alpha','beta','gamma']){
  const listed=await tool('wiki_list',{project});
  assert.deepEqual([listed.id,listed.pages.length],['gamma',2],project);
  if(project==='beta')continue;
  assert.equal((await tool('wiki_get',{project,pageId:f.child.id})).project,'gamma');
  assert.equal((await tool('wiki_assets_list',{project})).total,1);
 }
 assert.equal((await tool('wiki_list',{project:'alpha'})).project,'gamma');
 const page=await tool('wiki_get',{project:'gamma',pageId:f.child.id});
 const doc={v:1,blocks:[{t:'p',c:[{t:'ticket',id:'ALPHA-2'},{t:'ref',kind:'wiki',id:'alpha/'+f.home,label:'Home'}]}]};
 const wrote=await tool('wiki_page_save',{project:'alpha',pageId:f.child.id,rev:page.rev,doc});
 assert.deepEqual([wrote.project,wrote.url],['gamma',`/#wiki/gamma/${f.child.id}`]);
 const stored=await tool('wiki_get',{project:'gamma',pageId:f.child.id});
 assert.deepEqual(stored.doc.blocks[0].c.map(run=>run.id),['BETA-2','gamma/'+f.home],'links are stored under the current names');
 // A retry across the rename still finds its receipt.
 const again=await f.post('/api/wiki/pages',{project:'alpha',title:'Fresh',requestId:'fresh-1'},201);
 assert.equal(again.project,'gamma');
 assert.equal((await tool('wiki_page_move',{project:'alpha',pageId:again.id,rev:1,parentId:f.child.id})).project,'gamma');
 assert.deepEqual((await tool('review_list',{project:'alpha'})).sets.map(s=>s.id),[f.review.id]);
 const linked=await tool('review_set_save',{id:f.review.id,rev:f.review.rev,tickets:['ALPHA-2']});
 assert.deepEqual(linked.tickets,['BETA-2']);
 assert.equal((await tool('review_publish',{project:'alpha',title:'More',tickets:['ALPHA-1'],items:[{id:'x',title:'X',kind:'html',variants:[{id:'a',media:[{type:'text/html',html:'<p>x</p>'}]}]}]})).project,'beta');
 const local=(await tool('references_search',{project:'alpha',kind:'custom'})).items[0];
 assert.equal((await tool('reference_get',{kind:'wiki',id:'alpha/'+f.child.id})).record.id,'gamma/'+f.child.id);
 const record=await tool('project_reference_save',{project:'alpha',kind:'custom',id:local.id,rev:1,label:'Trooper two'});
 assert.equal(record.project,'beta');
 const preview=await tool('project_delete_preview',{id:'alpha'});
 assert.equal(preview.id,'beta');
 const refused=await call('project_delete',{id:'alpha',rev:preview.rev,confirmation:'ALPHA',snapshot:preview.snapshot});
 assert.equal(refused.isError,true,'a deletion is confirmed with the current key or name');
});

test('a retry with a request id still finds its receipt after the rename',async t=>{
 const f=await fixture(t),{post}=f;
 await post(base,{id:'alpha',key:'ALPHA',name:'Alpha',createWiki:true},201);
 const ticket=await post('/api/tickets',{project:'alpha',title:'Linked'},201);
 const input={project:'alpha',title:'Guide',requestId:'guide-1',doc:{v:1,blocks:[{t:'p',c:[{t:'ticket',id:ticket.id}]}]}};
 const made=await post('/api/wiki/pages',input,201);
 await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 const again=await post('/api/wiki/pages',input);
 assert.deepEqual([again.id,again.project,again.replayed,again.links.tickets],[made.id,'beta',true,['BETA-1']]);
});

test('each name changes alone, and only what carries it',async t=>{
 const f=await populated(t),{get}=f;
 let saved=await f.rename('alpha',{newKey:'NEW'});
 assert.deepEqual([saved.id,saved.key,saved.wikiId,Object.keys(saved.changes)],['alpha','NEW','alpha',['key']]);
 assert.equal((await get('/api/tickets/ALPHA-1')).id,'NEW-1');
 assert.equal((await get('/api/wiki/alpha/pages/'+f.child.id)).links.tickets[0],'NEW-1');
 saved=await f.rename('alpha',{newWikiId:'handbook'});
 assert.deepEqual([saved.id,saved.wikiId,saved.counts.tickets],['alpha','handbook',0]);
 assert.equal((await get('/api/wiki/alpha')).id,'handbook');
 assert.equal((await get('/api/tickets?project=alpha')).total,2);
 saved=await f.rename('alpha',{newId:'beta'});
 assert.deepEqual([saved.id,saved.key,saved.wikiId],['beta','NEW','handbook']);
 assert.equal((await get('/api/wiki/handbook')).projectId,'beta');
 for(const id of ['alpha','handbook'])assert.equal((await get(`/api/wiki/${id}/pages/${f.child.id}`)).project,'handbook',id);
 assert.equal((await get('/api/review/sets/'+f.review.id)).project,'beta');
});

test('chains resolve in one step, a project may take an own old name back, and nobody else can',async t=>{
 const f=await fixture(t),{get,post,project}=f;
 await post(base,{id:'alpha',key:'ALPHA',name:'Alpha',createWiki:true},201);
 await post(base,{id:'other',key:'OTH',name:'Other'},201);
 const ticket=await post('/api/tickets',{project:'alpha',title:'Item'},201);
 await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 await f.rename('beta',{newId:'gamma',newKey:'GAMMA',newWikiId:'gamma'});
 assert.deepEqual([(await project('gamma')).formerIds,(await project('gamma')).formerKeys],[['alpha','beta'],['ALPHA','BETA']]);
 for(const id of ['ALPHA-1','BETA-1','GAMMA-1'])assert.equal((await get('/api/tickets/'+id)).id,'GAMMA-1');
 for(const id of ['alpha','beta','gamma'])assert.equal((await get('/api/wiki/'+id)).id,'gamma');

 // Reserved for everyone else, as a project, a key and a wiki.
 for(const id of ['alpha','beta']){
  await post(base,{id,key:'FREE',name:'Taken'},409);
  await post('/api/wiki/spaces',{id,name:'Taken',create:true},409);
  await post('/api/wiki/spaces',{id,projectId:'other',create:true},409);
  await f.rename('other',{newId:id},409);
 }
 for(const key of ['ALPHA','BETA']){
  await post(base,{id:'free',key,name:'Taken'},409);
  await f.rename('other',{newKey:key},409);
 }
 assert.equal((await project('other')).key,'OTH');

 // Back to the first name: no loop, the newer names keep resolving.
 await f.rename('gamma',{newId:'alpha',newKey:'ALPHA',newWikiId:'alpha'});
 const back=await project('alpha');
 assert.deepEqual([back.key,back.formerIds,back.formerKeys],['ALPHA',['beta','gamma'],['BETA','GAMMA']]);
 for(const id of ['ALPHA-1','BETA-1','GAMMA-1'])assert.equal((await get('/api/tickets/'+id)).title,ticket.title);
 for(const id of ['alpha','beta','gamma'])assert.equal((await get('/api/wiki/'+id)).id,'alpha');
});

test('the dry run lists the change and what blocks it, and writes nothing',async t=>{
 const f=await populated(t),{post}=f;
 const rows=()=>JSON.stringify([f.db.db.prepare('SELECT * FROM docs ORDER BY rowid').all(),f.db.db.prepare('SELECT * FROM meta ORDER BY kind').all(),
  f.db.db.prepare('SELECT * FROM search ORDER BY rowid').all()]);
 const before=rows();
 const names=await post(base+'/rename',{id:'alpha',dryRun:true});
 assert.deepEqual([names.id,names.key,names.wikiId,names.rev,names.ready,names.changes],['alpha','ALPHA','alpha',f.made.rev,false,{}]);
 const plan=await post(base+'/rename',{id:'alpha',newId:'beta',newKey:'BETA',newWikiId:'beta',dryRun:true});
 assert.equal(plan.ready,true);assert.deepEqual(plan.blockers,[]);
 const blocked=await post(base+'/rename',{id:'alpha',newId:'other',newKey:'OTH',newWikiId:'setup',dryRun:true});
 assert.equal(blocked.ready,false);
 assert.deepEqual(blocked.blockers,[{field:'newId',reason:'in-use'},{field:'newKey',reason:'in-use'},{field:'newWikiId',reason:'not-allowed'}]);
 assert.equal(rows(),before);
 const done=await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 assert.deepEqual(done.counts,plan.counts,'the preview counts what the rename does');
});

test('a rename needs the current revision, the scope, valid names and something to change',async t=>{
 const f=await populated(t),{post}=f,{rev}=f.made;
 const reader=(await f.account('reader',['read'])).headers;
 await post(base+'/rename',{id:'alpha',rev,newId:'beta'},403,reader);
 assert.equal((await f.call('project_rename',{id:'alpha',rev,newId:'beta'},reader)).structuredContent.error.code,'SCOPE_REQUIRED');
 await post(base+'/rename',{id:'alpha',rev:rev+1,newId:'beta'},409);
 await post(base+'/rename',{id:'alpha',rev:rev+1,newId:'beta',dryRun:true},409);
 for(const change of [{},{newId:'alpha'},{newId:'Beta'},{newKey:'b'},{newWikiId:'-x'},{newId:null},{newId:'beta',extra:1}])
  await post(base+'/rename',{id:'alpha',rev,...change},400);
 await post(base+'/rename',{id:'alpha',newId:'beta'},400);
 await post(base+'/rename',{id:'missing',rev,newId:'beta'},404);
 await post(base,{id:'plain',key:'PLAIN',name:'Plain'},201);
 await f.rename('plain',{newWikiId:'plain-wiki'},400);
 // A key a deleted project used is not free: its old ticket links would open other tickets.
 await post('/api/tickets',{project:'plain',title:'One'},201);
 const preview=await f.get(base+'/plain/delete-preview');
 await post(base+'/delete',{id:'plain',rev:preview.rev,confirmation:'PLAIN',snapshot:preview.snapshot});
 const plan=await post(base+'/rename',{id:'alpha',newKey:'PLAIN',dryRun:true});
 assert.deepEqual(plan.blockers,[{field:'newKey',reason:'retired'}]);
 await f.rename('alpha',{newKey:'PLAIN'},409);
});

for(const [store,when] of [['wiki',"NEW.kind='wiki' AND NEW.coll='assets'"],['references',"NEW.kind='references' AND NEW.coll='notes'"]])
 test(`a failure in the ${store} step rolls the whole rename back`,async t=>{
  const f=await populated(t),{get,post}=f;
  f.db.db.exec(`CREATE TRIGGER test_rename_failure BEFORE UPDATE ON docs WHEN ${when} BEGIN SELECT RAISE(ABORT,'Injected rename failure'); END`);
  const change={id:'alpha',rev:f.made.rev,newId:'beta',newKey:'BETA',newWikiId:'beta'};
  try{await post(base+'/rename',change,503);}finally{f.db.db.exec('DROP TRIGGER test_rename_failure');}
  assert.equal((await get('/api/tickets/ALPHA-1')).id,'ALPHA-1');
  await get('/api/tickets/BETA-1',404);
  assert.equal((await get('/api/wiki/alpha/pages/'+f.child.id)).links.tickets[0],'ALPHA-1');
  assert.deepEqual((await get('/api/search?q=Lantern')).results.map(r=>r.id).sort(),['ALPHA-1',f.review.id].sort());
  assert.equal((await post(base+'/rename',change)).id,'beta');
 });

test('wiki source grants, open uploads and review provenance follow the rename',async t=>{
 const f=await populated(t),{get,post,put}=f;
 const foreign=await post('/api/review/publish',{project:'other',title:'Foreign',items:[{id:'x',title:'X',kind:'html',variants:[{id:'a',media:[{type:'text/html',html:'<p>f</p>'}]}]}]},201);
 await post('/api/admin/wiki/sources',{project:'alpha',kind:'review',set:foreign.id,enabled:true});
 const source={kind:'review',set:f.review.id,round:1,item:'look',variant:'a'};
 const copied=await post('/api/wiki/assets/import',{project:'alpha',source},201);
 assert.equal(copied.asset.source.project,'alpha');
 const bytes=Buffer.from('held open');
 const open=await post('/api/wiki/uploads',{project:'alpha',name:'open.txt',size:bytes.length,digest:sha(bytes)},201);
 await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 assert.deepEqual((await get('/api/wiki/beta/sources')).reviewGrants,[foreign.id]);
 assert.equal((await post('/api/wiki/assets/import',{project:'alpha',source:{...source,set:foreign.id,item:'x'}},201)).project,'beta');
 assert.equal((await post('/api/wiki/assets/import',{project:'beta',source},201)).asset.source.project,'beta');
 await put(`/api/wiki/uploads/${open.uploadId}?offset=0`,bytes,200);
 const done=await post('/api/wiki/uploads/finish',{uploadId:open.uploadId});
 assert.deepEqual([done.project,done.asset.url],['beta','/api/wiki/beta/assets/'+done.asset.id]);
 const listed=(await get('/api/wiki/beta/assets')).assets.find(a=>a.id===copied.asset.id);
 assert.equal(listed.source.project,'beta');
});

// One review set of the project other, for source grants to alpha.
async function foreignSet(f){
 await f.post(base,{id:'other',key:'OTH',name:'Other'},201);
 return (await f.post('/api/review/publish',{project:'other',title:'Foreign',items:[{id:'x',title:'X',kind:'html',
  variants:[{id:'a',media:[{type:'text/html',html:'<p>f</p>'}]}]}]},201)).id;
}
const grantKeys=f=>f.db.db.prepare("SELECT id FROM docs WHERE kind='wiki' AND coll='grants' ORDER BY id").all().map(r=>r.id);

test('a grant given to the project and to its wiki becomes one when both get the same id',async t=>{
 for(const [change,space] of [[{newWikiId:'alpha'},'alpha'],[{newId:'docs'},'docs'],[{newId:'beta',newWikiId:'beta'},'beta'],[{newId:'docs',newWikiId:'alpha'},'alpha']]){
  const f=await fixture(t),{get,post}=f;
  const set=await foreignSet(f),only=(await post('/api/review/publish',{project:'other',title:'Second',items:[{id:'x',title:'X',kind:'html',
   variants:[{id:'a',media:[{type:'text/html',html:'<p>g</p>'}]}]}]},201)).id;
  await post(base,{id:'alpha',key:'ALPHA',name:'Alpha'},201);
  // Granted before the project had a wiki, then again to the space it was given.
  for(const id of [set,only])await post('/api/admin/wiki/sources',{project:'alpha',kind:'review',set:id,enabled:true});
  await post('/api/wiki/spaces',{id:'docs',name:'Docs',create:true},201);
  await post('/api/wiki/spaces',{id:'docs',projectId:'alpha'});
  await post('/api/admin/wiki/sources',{project:'docs',kind:'review',set,enabled:true});
  const plan=await post(base+'/rename',{id:'alpha',...change,dryRun:true});
  assert.deepEqual([plan.ready,plan.blockers],[true,[]]);
  await f.rename('alpha',change);
  const split=change.newId&&change.newId!==space;
  assert.deepEqual(grantKeys(f),(split?[`${change.newId}/review/${set}`,`${change.newId}/review/${only}`,`${space}/review/${set}`]:
   [`${space}/review/${set}`,`${space}/review/${only}`]).sort(),JSON.stringify(change));
  assert.ok((await get(`/api/wiki/${space}/sources`)).reviewGrants.includes(set));
 }
});

test('of two grants for one repository the one the wiki used stays, and a grant of nobody never blocks a rename',async t=>{
 const f=await fixture(t);
 await f.post(base,{id:'alpha',key:'ALPHA',name:'Alpha'},201);
 await f.post('/api/wiki/spaces',{id:'docs',name:'Docs',create:true},201);
 await f.post('/api/wiki/spaces',{id:'docs',projectId:'alpha'});
 const {wiki}=f.handler.state('wiki'),grant=(project,downloadOrigin)=>({key:`${project}/lfs/c1/alice/media`,project,kind:'lfs',connection:'c1',repo:'alice/media',identity:'x',downloadOrigin});
 await wiki.lifecycle.store.change({grants:[]},data=>{
  data.grants=[grant('alpha','https://project.example.com'),grant('docs','https://space.example.com'),grant('beta','https://nobody.example.com')];
 });
 await f.rename('alpha',{newId:'beta',newWikiId:'beta'});
 const rows=f.db.db.prepare("SELECT id,doc FROM docs WHERE kind='wiki' AND coll='grants'").all();
 assert.deepEqual(rows.map(r=>[r.id,JSON.parse(r.doc)]),[['beta/lfs/c1/alice/media',grant('beta','https://space.example.com')]]);
});

test('a grant of a project whose wiki has another id follows the project, and a later owner of the id never gets it',async t=>{
 const f=await fixture(t),{get,post}=f,set=await foreignSet(f);
 await post(base,{id:'alpha',key:'ALPHA',name:'Alpha',createWiki:true},201);
 await f.rename('alpha',{newId:'beta'});
 await post('/api/admin/wiki/sources',{project:'beta',kind:'review',set,enabled:true});
 await f.rename('beta',{newId:'gamma'});
 assert.deepEqual(grantKeys(f),['gamma/review/'+set]);
 for(const id of ['beta','gamma'])assert.deepEqual((await get(`/api/wiki/${id}/sources`)).reviewGrants,[set],id);
 const preview=await get(base+'/gamma/delete-preview');
 await post(base+'/delete',{id:'gamma',rev:preview.rev,confirmation:'ALPHA',snapshot:preview.snapshot,deleteWiki:true});
 assert.deepEqual(grantKeys(f),[]);
 await post(base,{id:'beta',key:'NEW',name:'Beta',createWiki:true},201);
 assert.deepEqual((await get('/api/wiki/beta/sources')).reviewGrants,[]);
 await post('/api/wiki/assets/import',{project:'beta',source:{kind:'review',set,round:1,item:'x',variant:'a'}},403);
});

test('a source grant under way while the wiki is renamed is refused, not lost',async t=>{
 const f=await fixture(t),set=await foreignSet(f),{review}=f.handler.state('review'),{sources}=f.handler.state('wiki');
 await f.post(base,{id:'alpha',key:'ALPHA',name:'Alpha',createWiki:true},201);
 // The project keeps its id, so the old wiki id still names something: the project.
 const reached=Promise.withResolvers(),renamed=Promise.withResolvers(),read=review.get;
 t.after(()=>{review.get=read;});
 review.get=async id=>{reached.resolve();await renamed.promise;return read(id);};
 const input={project:'alpha',kind:'review',set,enabled:true},late=sources.setGrant(input);
 late.catch(()=>{});
 await reached.promise;
 await f.rename('alpha',{newWikiId:'handbook'});
 renamed.resolve();
 await assert.rejects(late,/not-found/);
 assert.deepEqual(grantKeys(f),[]);
 review.get=read;
 assert.equal((await sources.setGrant(input)).project,'handbook');
 assert.deepEqual(grantKeys(f),['handbook/review/'+set]);
});

test('a reference search under way while a project is renamed still answers',async t=>{
 const f=await populated(t),references=f.handler.state('references'),{homeDevices}=f.handler.state('home');
 const reached=Promise.withResolvers(),renamed=Promise.withResolvers(),list=homeDevices.list;
 t.after(()=>{homeDevices.list=list;});
 homeDevices.list=async(...args)=>{reached.resolve();await renamed.promise;return list(...args);};
 const search=references.search({q:'Lantern'});
 search.catch(()=>{});
 await reached.promise;
 await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 renamed.resolve();
 assert.equal((await search).items[0].label,'Lantern marker');
 assert.equal((await references.search({q:'Lantern'})).items[0].id,'BETA-1');
});

test('creating something with a former name says that the name is reserved',async t=>{
 const f=await fixture(t),{post}=f;
 await post(base,{id:'alpha',key:'ALPHA',name:'Alpha',createWiki:true},201);
 await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 for(const names of [{id:'alpha',key:'FREE'},{id:'free',key:'ALPHA'},{id:'alpha',key:'FREE',createWiki:true}]){
  assert.match((await post(base,{...names,name:'Taken'},409)).error.message,/vyhrazená/);
  const refused=await f.call('project_save',{...names,name:'Taken'});
  assert.equal(refused.isError,true);
  assert.match(refused.content[0].text,/reserved as a former name/);
 }
 const space=await post('/api/wiki/spaces',{id:'alpha',name:'Taken',create:true},409);
 assert.equal(space.error.reason,'name-taken');
 assert.match(space.error.message,/vyhrazená/);
 assert.match((await f.call('wiki_space_create',{id:'alpha',name:'Taken'})).content[0].text,/reserved as a former name/);
});

test('deleting a renamed project keeps its wiki addresses and retires every key it had',async t=>{
 const f=await populated(t),{get,post}=f;
 await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 const preview=await get(base+'/alpha/delete-preview');
 await post(base+'/delete',{id:'alpha',rev:preview.rev,confirmation:'BETA',snapshot:preview.snapshot,promoteReferences:false});
 for(const id of ['alpha','beta'])assert.deepEqual([(await get('/api/wiki/'+id)).id,(await get('/api/wiki/'+id)).projectId],['beta',null]);
 await post(base,{id:'alpha',key:'FREE',name:'Taken'},409);
 await post(base,{id:'delta',key:'ALPHA',name:'Delta'},201);
 assert.equal((await post('/api/tickets',{project:'delta',title:'New'},201)).id,'ALPHA-3','old ticket links stay dead');
});

test('a copy of the database restored later keeps the old names, and a restart answers them',async t=>{
 const f=await populated(t);
 await f.rename('alpha',{newId:'beta',newKey:'BETA',newWikiId:'beta'});
 f.db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
 const g=await fixture(t),restored=path.join(g.dir,'restored');
 await mkdir(restored);await copyFile(path.join(f.dir,'hub.db'),path.join(restored,'hub.db'));
 const {createTicketStore}=await import('../server/tickets-store.mjs');
 const {createWikiStore}=await import('../server/wiki-store.mjs');
 const db=openDb(path.join(restored,'hub.db'));t.after(()=>db.close());
 const tickets=createTicketStore(restored,{db}),wiki=createWikiStore(db,tickets);
 assert.equal((await tickets.get('ALPHA-1')).id,'BETA-1');
 assert.equal((await wiki.get('alpha',f.child.id)).project,'beta');
 await assert.rejects(tickets.saveProject({id:'alpha',key:'FREE',name:'Taken'},'alice'),/name-taken/);
});

test('a write prepared before the rename never brings an old name back',async t=>{
 const f=await populated(t),tracker=f.handler.state('tracker'),{review}=f.handler.state('review'),{wiki}=f.handler.state('wiki');
 // Each write reads its project, then waits; the rename commits before its transaction.
 const {rev}=f.made,principal={scopes:['tickets:write']};
 const publish=review.publish({project:'alpha',title:'Late',tickets:['ALPHA-1'],items:[{id:'x',title:'X',kind:'html',variants:[{id:'a',media:[{type:'text/html',html:'<p>late</p>'}]}]}]},'alice');
 const page=wiki.create({project:'alpha',title:'Late'},'alice');
 const reference=f.handler.state('references').save({project:'alpha',kind:'custom',label:'Late'},'alice',true);
 const ticket=tracker.tickets.create({project:'alpha',title:'Late'},'alice');
 const rename=tracker.projectLifecycle.rename({id:'alpha',rev,newId:'beta',newKey:'BETA',newWikiId:'beta'},principal);
 await Promise.allSettled([publish,page,reference,ticket]);
 assert.equal((await rename).id,'beta');
 assert.deepEqual(f.db.db.prepare(`SELECT kind,coll,id FROM docs WHERE coll!='projects' AND coll!='wikis' AND
  (id LIKE 'alpha/%' OR id LIKE 'ALPHA-%' OR json_extract(doc,'$.project')='alpha')`).all(),[]);
 assert.equal((await tracker.tickets.create({project:'alpha',title:'Later'},'alice')).project,'beta');
});

test('a process killed in the middle of a rename leaves the old project whole, and the rename can be repeated',async t=>{
 const f=await populated(t),killed=path.join(f.dir,'killed');
 f.db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
 await mkdir(killed);await copyFile(path.join(f.dir,'hub.db'),path.join(killed,'hub.db'));
 // A second process renames a copy and is killed once the tracker and wiki rows have changed.
 const script=`
  const [dir,rev]=process.argv.slice(1);
  const {createHandler}=await import(${JSON.stringify(new URL('../server/index.mjs',import.meta.url).href)});
  const {state}=createHandler({directory:dir,stateDirectory:dir,credentials:{},origin:'http://127.0.0.1:1',secure:false});
  state('review').review.lifecycle.readdress=()=>{process.stdout.write('changing');process.kill(process.pid,'SIGKILL');};
  await state('tracker').projectLifecycle.rename({id:'alpha',rev:Number(rev),newId:'beta',newKey:'BETA',newWikiId:'beta'},{scopes:['tickets:write']});`;
 const child=spawn(process.execPath,['--input-type=module','-e',script,killed,String(f.made.rev)],{cwd:fileURLToPath(new URL('..',import.meta.url)),stdio:['ignore','pipe','inherit']});
 let said='';child.stdout.on('data',d=>{said+=d;});
 const [code,signal]=await new Promise(resolve=>child.on('close',(...end)=>resolve(end)));
 assert.deepEqual([said.includes('changing'),code,signal],[true,null,'SIGKILL']);
 const {createHandler}=await import('../server/index.mjs');
 const {state,hub:reopened}=createHandler({directory:killed,stateDirectory:killed,credentials:{},origin:'http://127.0.0.1:1',secure:false});
 t.after(async()=>{await state('tracker').ticketSearch.close();reopened.db.close();});
 const {tickets,projectLifecycle}=state('tracker'),{wiki}=state('wiki'),principal={scopes:['tickets:write']};
 assert.deepEqual([(await tickets.get('ALPHA-1')).project,(await wiki.get('alpha',f.child.id)).links.tickets],['alpha',['ALPHA-1']]);
 await assert.rejects(tickets.get('BETA-1'),/not-found/);
 assert.equal((await projectLifecycle.rename({id:'alpha',rev:f.made.rev,newId:'beta',newKey:'BETA',newWikiId:'beta'},principal)).id,'beta');
 assert.deepEqual((await wiki.get('alpha',f.child.id)).links.tickets,['BETA-1']);
});

test('a schema-7 database opens with every row unchanged',async t=>{
 const f=await populated(t),old=path.join(f.dir,'schema-7');
 f.db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
 await mkdir(old);await copyFile(path.join(f.dir,'hub.db'),path.join(old,'hub.db'));
 const {DatabaseSync}=process.getBuiltinModule('node:sqlite'),before=new DatabaseSync(path.join(old,'hub.db'));
 before.exec('PRAGMA user_version=7');before.close();
 const db=openDb(path.join(old,'hub.db'));t.after(()=>db.close());
 const rows=handle=>handle.db.prepare('SELECT * FROM docs ORDER BY rowid').all();
 assert.equal(db.db.prepare('PRAGMA user_version').get().user_version,DB_SCHEMA);
 assert.deepEqual(rows(db),rows(f.db));
});
