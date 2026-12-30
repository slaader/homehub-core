import {createHash} from 'node:crypto';
import {exactKeys} from '../public/wiki-doc.js';
import {PROJECT_ID,PROJECT_KEY} from './tickets-store.mjs';
import {renaming} from './former-names.mjs';

const fail=code=>{throw new Error(code);};
const validId=id=>typeof id==='string'&&PROJECT_ID.test(id);
const validRev=rev=>Number.isSafeInteger(rev)&&rev>=1;
const flag=(input,key)=>!Object.hasOwn(input,key)||typeof input[key]==='boolean';
const deletionFlags=['deleteWiki','deleteReviews','promoteReferences'];

function requireScope(principal,scope){
 if(!principal?.scopes?.includes(scope))fail('forbidden');
}

function projectAt(data,id){
 const project=data.projects.find(row=>row.id===id);
 if(!project)fail('not-found');
 return project;
}

function recordsIn(data,collection,project){
 return data[collection].filter(row=>row.project===project);
}

function fingerprint(rows,identify){
 return rows.map(row=>[identify(row),row.rev??null]).sort(([a],[b])=>a.localeCompare(b));
}

function describeDeletion(project,tracker,wiki,review,references,wikiAdapter,refsAdapter){
 const sets=recordsIn(review,'sets',project.id);
 const space=wikiAdapter.space(wiki,project.id);
 const pages=space?recordsIn(wiki,'summaries',space.id):[];
 const local=recordsIn(references,'local',project.id);
 const collisions=refsAdapter.planPromotion(references,project).collisions.map(({id,from,to})=>({id,label:from,newLabel:to}));
 const counts={...tracker.counts,wikiPages:pages.length,reviewSets:sets.length,localReferences:local.length};
 const dependencies=[
  [project.id,project.key,project.createdAt,project.rev],space?.id??null,
  tracker.digest,
  fingerprint(pages,row=>row.id),sets.map(set=>[set.id,set.rev,set.rounds.map(round=>
   Object.entries(round.feedback??{}).sort(([a],[b])=>a.localeCompare(b)).map(([id,decision])=>[id,decision.rev]))])
   .sort(([a],[b])=>a.localeCompare(b)),fingerprint(local,row=>row.id),collisions,
 ];
 const snapshot=createHash('sha256').update(JSON.stringify(dependencies)).digest('hex');
 return {preview:{id:project.id,rev:project.rev,counts,collisions,snapshot},space};
}

// The core tracker exposes these operations through HTTP and MCP. Each store owns its own
// mutations. This module checks cross-store preconditions and gives them one commit.
export function createProjectLifecycle(hub,tickets){
 const {names}=tickets;
 const tracker=()=>tickets.lifecycle;
 const wiki=()=>hub.state('wiki').wiki.lifecycle;
 const review=()=>hub.state('review').review.lifecycle;
 const refs=()=>hub.state('references').lifecycle;
 async function selectedProject(adapter,id){
  const project=await adapter.store.get('projects',id);
  if(!project)fail('not-found');
  return project;
 }
 function checkSelection(data,selected){
  const project=projectAt(data,selected.id);
  if(project.key!==selected.key||project.createdAt!==selected.createdAt)fail('conflict');
  return project;
 }

 async function save(input,by){
  const a=tracker(),prepared=a.prepareProject(input);
  if(prepared.createWiki&&(prepared.rev!==undefined||prepared.settings.wiki===false))fail('invalid');
  if(!prepared.createWiki&&!(prepared.rev!==undefined&&prepared.name!==undefined))return tickets.saveProject(input,by);
  const w=wiki(),fields=prepared.createWiki?{...input,settings:{...input.settings,wiki:true}}:input;
  return hub.db.changeCollections([
   {store:a.store,selection:{projects:null}},
   {store:w.store,selection:w.select(input.id,prepared.createWiki?'create':'rename')},
  ],([data,wikis])=>{
   const at=new Date().toISOString(),{project,previous,createWiki}=a.save(data,fields,by,at);
   if(createWiki)w.create(wikis,project,by,at);
   else if(previous&&previous.name!==project.name){
    const space=w.space(wikis,project.id);
    if(space)w.rename(wikis,space,previous.name,project.name,by,at);
   }
   return project;
  },{durable:true});
 }

 async function deletion(id,run,{readOnly=false,deleteWiki=false,deleteReviews=false}={}){
  id=names.project(id);
  const a=tracker(),selected=await selectedProject(a,id),w=wiki(),r=review(),f=refs();
  return hub.db.changeCollections([
   {store:a.store,selection:a.selection(selected)},
   {store:w.store,selection:w.select(id,deleteWiki?'delete':'preview')},
   {store:r.store,selection:r.select(id,deleteReviews?'delete':'detach')},
   {store:f.store,selection:f.select(id)},
  ],([trackerData,wikiData,reviewData,refsData])=>{
   const record=checkSelection(trackerData,selected);
   const details=describeDeletion(record,a.footprint(trackerData,id),wikiData,reviewData,refsData,w,f);
   return run(record,details,{a,w,r,f,trackerData,wikiData,reviewData,refsData});
  },readOnly?{readOnly:true}:{durable:true});
 }

 function preview(id,principal){
  requireScope(principal,'tickets:write');
  if(!validId(id))fail('invalid');
  return deletion(id,(_project,details)=>details.preview,{readOnly:true});
 }

 async function remove(input,by,principal){
  requireScope(principal,'tickets:write');
  if(!exactKeys(input,['id','rev','confirmation','snapshot',...deletionFlags])||
   !validId(input.id)||!validRev(input.rev)||typeof input.confirmation!=='string'||input.confirmation.length>80||
   typeof input.snapshot!=='string'||!/^[a-f0-9]{64}$/.test(input.snapshot)||
   !deletionFlags.every(key=>flag(input,key)))fail('invalid');
  if(input.deleteReviews)requireScope(principal,'review:write');
  if(input.promoteReferences)requireScope(principal,'references:write');

  const {result,wikiCleanup,reviewCleanup,trackerCleanup}=await deletion(input.id,(project,details,stores)=>{
   const {preview,space}=details;
   if(input.rev!==project.rev||input.snapshot!==preview.snapshot)fail('conflict');
   if(input.confirmation!==project.key&&input.confirmation!==project.name)fail('invalid');
   if(preview.counts.localReferences&&input.promoteReferences===undefined)fail('invalid');
   const {a,w,r,f,trackerData,wikiData,reviewData,refsData}=stores;
   const at=new Date().toISOString();
   const trackerCleanup=a.remove(trackerData,project,by,at);
   const wikiCleanup=space&&(input.deleteWiki?w.remove(wikiData,space,at):w.detach(wikiData,space,project.name,at));
   w.removeUnlinkedGrants(wikiData,project.id,at);
   const reviewCleanup=r.removeProject(reviewData,project,input.deleteReviews===true,by,at);
   f.removeProject(refsData,project,{promote:input.promoteReferences===true,collisions:preview.collisions,
    ticketIds:trackerCleanup.ticketIds,epicIds:trackerCleanup.epicIds,
    wikiPageKeys:wikiCleanup?.pageKeys,wikiSpaceId:wikiCleanup?.spaceId,by,at});
   const result={id:project.id,deleted:trackerCleanup.counts,counts:preview.counts,renamedReferences:input.promoteReferences?preview.collisions:[]};
   return {result,trackerCleanup,wikiCleanup,reviewCleanup};
  },input);
  tracker().notify();
  refs().notify();
  await Promise.allSettled([trackerCleanup.cleanup(),wiki().notify(wikiCleanup),review().notify(reviewCleanup)]);
  return result;
 }

 async function upgrade(input,by){
  if(!exactKeys(input,['id','rev','type','labels','settings','renameWikiHome','epics'])||
   !validId(input.id)||!validRev(input.rev)||!flag(input,'renameWikiHome'))fail('invalid');
  const a=tracker(),prepared=await a.prepareUpgrade(input),selected=await selectedProject(a,prepared.id);
  const w=wiki();
  const saved=await hub.db.changeCollections([
   {store:a.store,selection:a.selection(selected)},
   {store:w.store,selection:w.select(prepared.id,'upgrade')},
  ],([data,wikis],[count])=>{
   const project=checkSelection(data,selected);
   if(project.rev!==prepared.rev)fail('conflict');
   const at=new Date().toISOString(),space=w.space(wikis,prepared.id);
   if(input.renameWikiHome){
    if(!space)fail('conflict');
    if(!w.renameHome(wikis,space,'Home',project.name+' Home',by,at).renamed)fail('conflict');
   }
   return a.upgrade(data,prepared,by,at,count);
  },{durable:true});
  await a.notify();
  return saved;
 }

 // Changes a project's id, ticket key and linked Wiki id, or shows what that would change (dryRun). Every row that
 // carries one of the names moves in this one transaction, so a process that dies leaves the old project or the
 // renamed one, never a mix. The names given up stay with the project (server/former-names.mjs). Files are stored
 // by their checksum and stay where they are; the hybrid search cache is rebuilt from the tickets.
 const RENAME={newId:PROJECT_ID,newKey:PROJECT_KEY,newWikiId:PROJECT_ID};
 async function rename(input,principal){
  requireScope(principal,'tickets:write');
  if(!exactKeys(input,['id','rev','dryRun',...Object.keys(RENAME)])||!validId(input.id)||!flag(input,'dryRun')||
   (input.rev===undefined?input.dryRun!==true:!validRev(input.rev)))fail('invalid');
  for(const [field,pattern] of Object.entries(RENAME))
   if(input[field]!==undefined&&(typeof input[field]!=='string'||!pattern.test(input[field])))fail('invalid');
  const dryRun=input.dryRun===true,a=tracker(),w=wiki(),r=review(),f=refs();
  const result=await hub.db.changeCollections([
   {store:a.store,selection:{projects:null}},{store:w.store,selection:{wikis:null,grants:null}},
   {store:r.store,selection:{}},{store:f.store,selection:{}},
  ],([trackerData,wikiData,reviewData,refsData],_counts,[inTracker,inWiki,inReview,inRefs])=>{
   const project=projectAt(trackerData,names.project(input.id));
   if(input.rev!==undefined&&input.rev!==project.rev)fail('conflict');
   const space=w.space(wikiData,project.id);
   if(input.newWikiId!==undefined&&!space)fail('invalid');
   const change={id:{from:project.id,to:input.newId??project.id},key:{from:project.key,to:input.newKey??project.key},
    wikiId:space&&{from:space.id,to:input.newWikiId??space.id}};
   const changes=Object.fromEntries(Object.entries(change).filter(([,pair])=>pair&&pair.from!==pair.to));
   const blockers=[
    ['newId',changes.id&&(w.idBlocker(wikiData,space,project,change.id.to)??(trackerData.projects.some(p=>p.id===change.id.to)?'in-use':null))],
    ['newKey',changes.key&&a.keyBlocker(trackerData,project,change.key.to)],
    ['newWikiId',changes.wikiId&&(w.idBlocker(wikiData,space,project,change.wikiId.to,{address:true})??
     (trackerData.projects.some(p=>p!==project&&p.id===change.wikiId.to)?'in-use':null))],
   ].filter(([,reason])=>reason).map(([field,reason])=>({field,reason}));
   const some=Object.keys(changes).length>0;
   if(!dryRun&&!some)fail('invalid');
   if(!dryRun&&blockers.length)fail('name-taken');
   const at=new Date().toISOString(),moved=renaming(change);
   // The same steps count a dry run: in its read-only transaction the rewrites only report how many rows they meet.
   const counts=!some?null:{...a.readdress(trackerData,change,moved,inTracker,at),...w.readdress(wikiData,change,moved,inWiki,at),
    ...r.readdress(reviewData,change,moved,inReview,at),...f.readdress(refsData,change,moved,inRefs)};
   if(dryRun)return {id:project.id,key:project.key,wikiId:space?.id??null,rev:project.rev,dryRun,ready:some&&!blockers.length,changes,counts,blockers};
   return {id:change.id.to,key:change.key.to,wikiId:change.wikiId?.to??null,rev:project.rev+1,dryRun,changes,counts};
  },dryRun?{readOnly:true}:{durable:true});
  if(dryRun)return result;
  tracker().notify();
  refs().notify();
  await wiki().notify();
  return {...result,project:(await tickets.projects()).find(p=>p.id===result.id)};
 }

 return {save,preview,remove,upgrade,rename};
}
