import {createHash,randomBytes} from 'node:crypto';
import {closeSync,createReadStream,existsSync,fsyncSync,linkSync,mkdirSync,openSync,readSync,statSync,unlinkSync,writeSync,ftruncateSync} from 'node:fs';
import {open,readdir} from 'node:fs/promises';
import path from 'node:path';
import {ASSET_ID,exactKeys,normalizeDoc,WIKI_LIMITS} from '../public/wiki-doc.js';
import {createFormerNames} from './former-names.mjs';
import {validImportPath} from './git-lfs-git.mjs';
import {validFullName} from './git-lfs-providers.mjs';
import {LIMITS,matchesReviewMedia,SHA} from './review-store.mjs';
import {canUseAsset,checkWikiAttachment,collectionPage,publishWikiAsset,updateAssetReferences,usableAsset,wikiAssetView,wikiCollection,wikiKey} from './wiki-store.mjs';

export {canUseAsset,usableAsset,checkWikiAttachment,publishWikiAsset,updateAssetReferences};
export const CONNECTION_ID=/^c[a-f0-9]{10}$/;
export function isConnectionId(id){return typeof id==='string'&&CONNECTION_ID.test(id);}
export const UPLOAD_ID=/^u[a-f0-9]{32}$/;
export const MCP_CHUNK=32*1024;
export const RAW_CHUNK=LIMITS.chunk;
export const MANIFEST_FILES=50;
export const UPLOAD_TTL=24*60*60*1000;
export const ASSET_GRACE=7*UPLOAD_TTL;
const DEFAULT_BUDGET=20*1024**3;
const MAX_SESSIONS=128,MAX_PER_OWNER=16,MAX_PROJECT_ASSETS=5000;
const FILE_TYPE='application/octet-stream';
const extensions=new Map(Object.entries({
 png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',
 mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',oga:'audio/ogg',flac:'audio/flac',m4a:'audio/mp4',
 glb:'model/gltf-binary',mp4:'video/mp4',webm:'video/webm',
}));
const previewTypes=new Set([...extensions.values(),'audio/webm']);
const id=prefix=>prefix+randomBytes(16).toString('hex');
const fail=code=>{throw new Error(code);};
const stamp=ms=>new Date(ms).toISOString();
function existsSize(file){
 try{return statSync(file).size;}catch(error){if(error.code==='ENOENT')return 0;throw error;}
}
const remove=file=>{try{unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}};
const openPart=file=>openSync(file,existsSync(file)?'r+':'wx+',0o600);
function folder(dir){
 try{mkdirSync(dir,{mode:0o700});}
 catch(error){if(error.code!=='EEXIST'||!statSync(dir).isDirectory())throw error;}
}
function syncFile(file){
 const fd=openSync(file,'r');
 try{fsyncSync(fd);}finally{closeSync(fd);}
}

const UNSAFE_FILENAME=/[\x00-\x1f\x7f/\\]/;
const UNSAFE_FILENAME_GLOBAL=/[\x00-\x1f\x7f/\\]/g;
const matches=(value,pattern)=>typeof value==='string'&&pattern.test(value);
const size=value=>Number.isSafeInteger(value)&&value>=0;
const sourceKinds=['lfs','review','lfs-member'];
const assetKeys=['project','query','type','digest','sourceKind','minSize','maxSize','offset','limit'];

export function wikiFilename(value){
 if(typeof value!=='string'||!value.isWellFormed())fail('invalid');
 const name=value.trim();
 if(!name||name.length>200||UNSAFE_FILENAME.test(name)||name==='.'||name==='..')fail('invalid');
 return name;
}

export function sanitizeWikiFilename(value,fallback){
 if(typeof value==='string'){
  const name=value.toWellFormed().replace(UNSAFE_FILENAME_GLOBAL,'_').trim();
  if(name&&name.length<=200&&name!=='.'&&name!=='..')return name;
 }
 return wikiFilename(fallback);
}

export function wikiArchiveMember(input){
 const keys=['connection','repo','commit','archivePath','archiveOid','memberPath','originalDigest'];
 if(!exactKeys(input,keys)||!isConnectionId(input.connection)||!validFullName(input.repo)||
  !matches(input.commit,/^[a-f0-9]{40}([a-f0-9]{24})?$/)||!validImportPath(input.archivePath)||
  !matches(input.archiveOid,SHA)||!validImportPath(input.memberPath)||!matches(input.originalDigest,SHA))fail('invalid-target');
 return {kind:'lfs-member',verification:'author-reported',...Object.fromEntries(keys.map(key=>[key,input[key]]))};
}

export function assetPage(items,input,view){
 if(!exactKeys(input,assetKeys))fail('invalid');
 const {query,type,digest,sourceKind,minSize,maxSize}=input;
 if(query!==undefined&&(typeof query!=='string'||query.length>200)||
  type!==undefined&&!matches(type,/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i)||
  digest!==undefined&&!matches(digest,SHA)||sourceKind!==undefined&&!sourceKinds.includes(sourceKind)||
  minSize!==undefined&&!size(minSize)||maxSize!==undefined&&!size(maxSize)||minSize>maxSize)fail('invalid');
 const needle=query?.trim().toLowerCase();
 const matchesFilter=asset=>(!type||asset.type===type.toLowerCase())&&(!digest||asset.digest===digest)&&
  (!sourceKind||asset.source?.kind===sourceKind)&&(minSize===undefined||asset.size>=minSize)&&(maxSize===undefined||asset.size<=maxSize)&&
  (!needle||[asset.name,asset.id,asset.digest,asset.source?.path,asset.source?.memberPath].some(value=>value?.toLowerCase().includes(needle)));
 const {items:page,...window}=collectionPage(items.filter(matchesFilter),input);
 return {...window,assets:page.map(view)};
}

function uploadInfo(input){
 if(!exactKeys(input,['project','name','size','digest','type','purpose'])||typeof input.digest!=='string'||!SHA.test(input.digest)||
  !Number.isSafeInteger(input.size)||input.size<0)fail('invalid');
 const name=wikiFilename(input.name),suffix=name.split('.').at(-1).toLowerCase();
 if(input.type!==undefined&&(typeof input.type!=='string'||input.type.length>80))fail('invalid');
 const purpose=input.purpose??'asset';
 if(!['asset','document'].includes(purpose))fail('invalid');
 const type=purpose==='document'?FILE_TYPE:previewTypes.has(input.type)?input.type:extensions.get(suffix)??FILE_TYPE;
 // A caller's claimed type must not turn a known active extension into an inline format.
 const activeType=/^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/pdf)$/i.test(input.type??'');
 const safeType=activeType||/\.(?:html?|xhtml|svg|xml|js|mjs|css|pdf)$/i.test(name)?FILE_TYPE:type;
 const max=purpose==='document'?WIKI_LIMITS.docBytes:safeType==='model/gltf-binary'?LIMITS.model:LIMITS.blob;
 if(input.size>max)fail('too-large');
 return {name,type:safeType,purpose,size:input.size,digest:input.digest};
}

async function verifyModel(file,size,head){
 if(head.length<20||head.readUInt32LE(8)!==size||head.readUInt32LE(16)!==0x4e4f534a)fail('invalid-media');
 const length=head.readUInt32LE(12);
 if(!length||length%4||length>RAW_CHUNK||20+length>size)fail('invalid-media');
 const handle=await open(file,'r');
 let json;
 try{
  const bytes=Buffer.alloc(length);
  if((await handle.read(bytes,0,length,20)).bytesRead!==length)fail('invalid-media');
  json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 }catch{fail('invalid-media');}
 finally{await handle.close();}
 if(json?.asset?.version!=='2.0')fail('invalid-media');
 // A published model only reads its own data. External URI resources could reach endpoints with the viewer's session.
 const nodes=[json];
 while(nodes.length){
  const node=nodes.pop();
  for(const [key,value] of Object.entries(node)){
   if(key==='uri'&&(typeof value!=='string'||!/^data:[^,]*;base64,/i.test(value)))fail('invalid-media');
   if(value&&typeof value==='object')nodes.push(value);
  }
 }
}

async function verify(file,upload){
 const {digest,size,type,purpose}=upload;
 const hash=createHash('sha256'),head=Buffer.alloc(20);
 let seen=0;
 if(size){
  for await(const chunk of createReadStream(file)){
   if(seen<head.length)chunk.copy(head,seen,0,head.length-seen);
   seen+=chunk.length;
   if(seen>size)fail('too-large');
   hash.update(chunk);
  }
 }
 if(seen!==size)fail('upload-offset');
 if(hash.digest('hex')!==digest)fail('digest-mismatch');
 if(previewTypes.has(type)){
  const prefix=head.subarray(0,Math.min(size,head.length));
  if(!matchesReviewMedia(type,prefix))fail('invalid-media');
  if(type==='model/gltf-binary')await verifyModel(file,size,prefix);
 }
 if(purpose==='document')await readDoc(file,size);
}

async function readDoc(file,size){
 if(size===0)fail('invalid');
 const handle=await open(file,'r');
 let parsed;
 try{
  const bytes=Buffer.alloc(size);
  if((await handle.read(bytes,0,size,0)).bytesRead!==size)fail('invalid');
  parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 }catch{fail('invalid');}
 finally{await handle.close();}
 return normalizeDoc(parsed);
}

function uploadView(upload,nextOffset){
 const {id:uploadId,project,expiresAt,size,assetId,purpose,finished}=upload;
 return {uploadId,project,expiresAt:stamp(expiresAt),size,nextOffset,chunkSize:MCP_CHUNK,rawChunkSize:RAW_CHUNK,
  ...(assetId?{assetId}:{}),...(purpose==='document'&&finished?{documentUploadId:uploadId}:{})};
}

function reservationError(bytes,reserved,owned,size,maxBytes){
 if(bytes+size>maxBytes)return 'disk-limit';
 if(reserved>=MAX_SESSIONS||owned>=MAX_PER_OWNER)return 'upload-limit';
}

const sameFile=(a,b)=>a.digest===b.digest&&a.size===b.size&&a.type===b.type;
const sameSource=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

function checkUpload(upload,actor,now){
 if(!upload||upload.expiresAt<=now)fail('upload-expired');
 if(upload.owner!==actor)fail('denied');
 return upload;
}

function writeChunk(file,offset,bytes,size,offsetError){
 const have=existsSize(file);
 const end=offset+bytes.length;
 if(end>size)fail('too-large');
 if(offset>have||offset<have&&end>have)throw offsetError(have);
 const fd=openPart(file);
 try{
  if(offset<have){
   const old=Buffer.alloc(bytes.length);
   let count=0;
   while(count<old.length){
    const next=readSync(fd,old,count,old.length-count,offset+count);
    if(!next)fail('upload-offset');
    count+=next;
   }
   if(!old.equals(bytes))throw offsetError(have);
   fsyncSync(fd);
   return have;
  }
  try{
   let written=0;
   while(written<bytes.length)written+=writeSync(fd,bytes,written,bytes.length-written,offset+written);
   fsyncSync(fd);
  }catch(error){ftruncateSync(fd,have);throw error;}
  return end;
 }finally{closeSync(fd);}
}

export function decodeWikiChunk(data){
 if(typeof data!=='string')fail('invalid');
 if(data.length>4*Math.ceil(MCP_CHUNK/3))fail('too-large');
 if(!data.length||data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))fail('invalid');
 const bytes=Buffer.from(data,'base64');
 if(bytes.length>MCP_CHUNK)fail('too-large');
 if(bytes.toString('base64')!==data)fail('invalid');
 return bytes;
}

export async function readWikiChunk(stream,max=RAW_CHUNK){
 const chunks=[];
 let length=0;
 for await(const buffer of stream){
  length+=buffer.length;
  if(length>max)fail('too-large');
  chunks.push(buffer);
 }
 return Buffer.concat(chunks,length);
}

export function createWikiAssets(db,root,wiki,{now=Date.now,maxBytes=Number(process.env.WIKI_MAX_BYTES||process.env.REVIEW_MAX_BYTES)||DEFAULT_BUDGET,
 syncDirectory=syncFile}={}){
 const store=wikiCollection(db),names=createFormerNames(db),parts=path.join(root,'uploads'),payloads=path.join(root,'blobs');
 const part=id=>path.join(parts,id);
 const payload=digest=>path.join(payloads,digest);
 // The state directory is provisioned by the database. Flush each entry below it even on retry:
 // a failed sync can leave an entry visible in memory without making it durable.
 function syncPublication(dir){
  syncDirectory(dir);
  syncDirectory(root);
  syncDirectory(path.dirname(root));
 }

 async function beginUpload(input,actor,{importing=false}={}){
  const info=uploadInfo(input),{id:project}=await wiki.spaceOf(input.project);
  const upload={...info,id:id('u'),project,owner:actor,expiresAt:now()+UPLOAD_TTL,...(importing?{importing}:{})};
  const accept=()=>store.change({wikis:[project],uploads:null,blobs:null},data=>{
   if(!data.wikis.length)fail('not-found');
   const reserved=data.uploads.filter(session=>!session.assetId);
   const bytes=data.blobs.reduce((total,blob)=>total+blob.size,0)+reserved.reduce((total,session)=>total+session.size,0);
   const problem=reservationError(bytes,reserved.length,reserved.filter(session=>session.owner===actor).length,upload.size,maxBytes);
   if(problem)fail(problem);
   data.uploads.push(upload);
   return uploadView(upload,0);
  },{durable:true});
  try{return await accept();}
  catch(error){
   if(!['disk-limit','upload-limit'].includes(error.message))throw error;
   await sweep();
   return accept();
  }
 }

 const begin=(input,actor)=>beginUpload(input,actor);

 async function manifest(input,actor){
  if(!exactKeys(input,['project','files'])||!Array.isArray(input.files)||!input.files.length||input.files.length>MANIFEST_FILES)fail('invalid');
  const files=input.files.map(file=>{
   if(!exactKeys(file,['name','size','digest','type','archiveMember']))fail('invalid');
   const {archiveMember,...fields}=file;
   return {...uploadInfo(fields),...(archiveMember===undefined?{}:{source:wikiArchiveMember(archiveMember)})};
  });
  const {id:project}=await wiki.spaceOf(input.project);
  const time=now();
  if((await store.list('uploads')).some(session=>!session.assetId&&session.expiresAt<=time))await sweep();
  return store.change({wikis:[project],assets:project+'/',uploads:null,blobs:null},data=>{
   if(!data.wikis.length)fail('not-found');
   const reserved=data.uploads.filter(session=>!session.assetId);
   let bytes=data.blobs.reduce((total,blob)=>total+blob.size,0)+reserved.reduce((total,session)=>total+session.size,0);
   let slots=reserved.length,owned=reserved.filter(session=>session.owner===actor).length;
   const projectSessions=reserved.filter(session=>session.project===project&&session.purpose==='asset'&&session.expiresAt>time);
   let projectSlots=data.assets.length+projectSessions.length;
   const sessions=projectSessions.filter(session=>session.owner===actor&&!session.importing);
   const reusable=data.assets.filter(asset=>canUseAsset(asset,actor))
    .sort((a,b)=>Number(b.owner===actor)-Number(a.owner===actor));
   const results=files.map(info=>{
    const result={name:info.name,digest:info.digest};
    // Keep returning a live session even if another writer publishes the same file meanwhile.
    // The caller may already be transferring bytes or relying on that reservation after a lost response.
    const existing=sessions.find(session=>sameFile(session,info)&&sameSource(session.source,info.source));
    if(existing){
     const nextOffset=existsSize(part(existing.id));
     if(nextOffset)syncPublication(parts);
     return {...result,state:'resumable',...uploadView(existing,nextOffset)};
    }
    const asset=reusable.find(a=>sameFile(a,info)&&(!info.source||sameSource(a.source,info.source))&&
     existsSync(payload(a.digest))&&existsSize(payload(a.digest))===a.size);
    if(asset)return {...result,state:'uploaded',assetId:asset.id};
    const reason=projectSlots>=MAX_PROJECT_ASSETS?'asset-limit':reservationError(bytes,slots,owned,info.size,maxBytes);
    if(reason)return {...result,state:'deferred',reason};
    const session={...info,id:id('u'),project,owner:actor,expiresAt:time+UPLOAD_TTL};
    data.uploads.push(session);
    sessions.push(session);
    slots++;
    owned++;
    projectSlots++;
    bytes+=info.size;
    return {...result,state:'new',...uploadView(session,0)};
   });
   return {project,files:results,transport:{
    http:{method:'PUT',path:'/api/wiki/uploads/<uploadId>?offset=<nextOffset>',contentType:FILE_TYPE,maxBytes:RAW_CHUNK},
    mcp:{tool:'wiki_upload_chunk',maxBytes:MCP_CHUNK},
   }};
  },{durable:true});
 }

 async function getUpload(id,actor){
  if(typeof id!=='string'||!UPLOAD_ID.test(id))fail('invalid');
  return checkUpload(await store.get('uploads',id),actor,now());
 }

 function offsetError(have){
  if(have)syncPublication(parts);
  return Object.assign(new Error('upload-offset'),{nextOffset:have});
 }

 async function status(id,actor){
  const upload=await getUpload(id,actor);
  if(upload.finished)return uploadView(upload,upload.size);
  const nextOffset=existsSize(part(id));
  if(nextOffset)syncPublication(parts);
  return uploadView(upload,nextOffset);
 }

 async function chunk(id,offset,bytes,actor){
  if(typeof id!=='string'||!UPLOAD_ID.test(id)||!Number.isSafeInteger(offset)||offset<0||!Buffer.isBuffer(bytes)||!bytes.length)fail('invalid');
  if(bytes.length>RAW_CHUNK)fail('too-large');
  return store.change({uploads:[id]},data=>{
   const upload=checkUpload(data.uploads[0],actor,now());
   if(upload.assetId){
    // A sender may retry its final chunk after finish removed the staging link.
    const blob=payload(upload.digest);
    if(!existsSync(blob)||offset+bytes.length>upload.size)fail('upload-offset');
    const fd=openSync(blob,'r');
    try{
     const old=Buffer.alloc(bytes.length);
     if(readSync(fd,old,0,old.length,offset)!==old.length||!old.equals(bytes))
      throw Object.assign(new Error('upload-offset'),{nextOffset:upload.size});
    }finally{closeSync(fd);}
    return uploadView(upload,upload.size);
   }
   folder(root);
   folder(parts);
   const nextOffset=writeChunk(part(id),offset,bytes,upload.size,offsetError);
   syncPublication(parts);
   return uploadView(upload,nextOffset);
  });
 }

 async function finish(id,actor,{source,grant,checkGrant}={}){
  const upload=await getUpload(id,actor);
  const assetKey=()=>wikiKey(upload.project,upload.assetId);
  if(upload.assetId){
   const asset=await store.get('assets',assetKey());
   if(!asset)fail('upload-expired');
   return {...uploadView(upload,upload.size),asset:wikiAssetView(asset)};
  }
  if(upload.finished)return uploadView(upload,upload.size);
  const file=part(id),have=existsSize(file);
  if(have!==upload.size)throw offsetError(have);
  try{await verify(file,upload);}
  catch(error){
   const current=await getUpload(id,actor);
   if(current.assetId||current.finished)return finish(id,actor,{source,grant,checkGrant});
   if(['digest-mismatch','invalid-media','invalid','limit'].includes(error.message))await abandon(id,actor);
   throw error;
  }
  // Checking a large file takes time; the wiki may have been renamed meanwhile.
  const space=names.space(upload.project);
  const result=await store.change({wikis:[space],uploads:[id],assets:space+'/',blobs:[upload.digest],grants:grant?[grant.key]:[]},data=>{
   const current=checkUpload(data.uploads[0],actor,now());
   if(!data.wikis.length)fail('not-found');
   if(current.assetId){
    const asset=data.assets.find(asset=>asset.id===current.assetId);
    if(!asset)fail('upload-expired');
    return {...uploadView(current,current.size),asset:wikiAssetView(asset)};
   }
   if(current.finished)return uploadView(current,current.size);
   if(grant&&!(checkGrant?checkGrant(data.grants[0],grant):false))fail('denied');
   current.finished=true;
   if(current.purpose==='document'){
    syncFile(file);
    syncPublication(parts);
    return uploadView(current,current.size);
   }
   if(data.assets.length>=MAX_PROJECT_ASSETS)fail('asset-limit');
   const blob=data.blobs[0]??{digest:current.digest,size:current.size,references:0};
   if(blob.size!==current.size)fail('digest-mismatch');
   const target=payload(current.digest);
   folder(root);
   folder(payloads);
   if(!existsSync(target)){
    if(!current.size){
     folder(parts);
     closeSync(openPart(file));
    }
    syncFile(file);
    linkSync(file,target);
   }
   syncPublication(payloads);
   blob.references++;
   if(!data.blobs.length)data.blobs.push(blob);
   const {project,name,type,size,digest,owner}=current;
   const provenance=source??current.source;
   const asset={id:(current.assetId=makeAssetId(data.assets)),project,name,type,size,digest,owner,references:0,published:false,orphanedAt:now(),
    ...(provenance?{source:provenance}:{})};
   data.assets.push(asset);
   return {...uploadView(current,size),asset:wikiAssetView(asset)};
  },{durable:true});
  if(result.assetId)remove(file);
  return result;
 }

 function makeAssetId(assets){
  let next;
  do{next=id('a');}while(assets.some(asset=>asset.id===next));
  return next;
 }

 async function document(id,project,actor){
  const upload=await getUpload(id,actor);
  if(upload.project!==project||upload.purpose!=='document'||!upload.finished)fail('invalid-target');
  return readDoc(part(id),upload.size);
 }

 async function abandon(id,actor){
  const abandoned=await store.change({uploads:[id]},data=>{
   const upload=data.uploads[0];
   if(upload?.owner!==actor||upload.finished)return false;
   data.uploads.pop();
   return true;
  },{durable:true});
  if(abandoned)remove(part(id));
 }

 async function ingest(project,{name,type,size,digest,body,source},actor,grant,checkGrant){
  const {uploadId}=await beginUpload({project,name,type,size,digest},actor,{importing:true});
  let offset=0,buffered=0,pending=[];
  async function flush(){
   const block=Buffer.concat(pending,buffered);
   const result=await chunk(uploadId,offset,block,actor);
   offset=result.nextOffset;
   pending=[];
   buffered=0;
  }
  try{
   for await(const buffer of await body()){
    const bytes=Buffer.from(buffer);
    if(offset+buffered+bytes.length>size)fail('too-large');
    for(let i=0;i<bytes.length;){
     const length=Math.min(RAW_CHUNK-buffered,bytes.length-i);
     pending.push(bytes.subarray(i,i+length));
     i+=length;
     buffered+=length;
     if(buffered===RAW_CHUNK)await flush();
    }
   }
   if(buffered)await flush();
   return await finish(uploadId,actor,{source,grant,checkGrant});
  }catch(error){await abandon(uploadId,actor);throw error;}
 }

 async function list(project,actor){
  const {id:space}=await (wiki.spaceOrProjectOf?wiki.spaceOrProjectOf(project):wiki.projectOf(project));
  return (await store.list('assets',space+'/')).filter(asset=>canUseAsset(asset,actor)).map(wikiAssetView);
 }
 async function find(input,actor){
  const {id:project}=await (wiki.spaceOrProjectOf?wiki.spaceOrProjectOf(input.project):wiki.projectOf(input.project));
  const items=(await store.list('assets',project+'/')).filter(asset=>canUseAsset(asset,actor));
  return {project,...assetPage(items,input,wikiAssetView)};
 }
 async function media(project,id,actor){
  if(typeof id!=='string'||!ASSET_ID.test(id))fail('not-found');
  const asset=await store.get('assets',wikiKey(names.space(project),id));
  if(!canUseAsset(asset,actor))fail('not-found');
  const file=payload(asset.digest);
  if(!existsSync(file)||statSync(file).size!==asset.size)fail('not-found');
  return {file,...wikiAssetView(asset),draft:asset.references===0};
 }

 async function cleanupOrphans({orphanedDigests=[],removedUploads=[]}={}){
  const obsolete=[...new Set(orphanedDigests.filter(digest=>SHA.test(digest)))];
  const unused=[...new Set(removedUploads.filter(uploadId=>UPLOAD_ID.test(uploadId)))];
  if(!obsolete.length&&!unused.length)return;
  db.flushWal();
  await store.change({blobs:obsolete,uploads:unused},data=>{
   const pinned=new Set(data.blobs.map(blob=>blob.digest));
   for(const digest of obsolete)if(!pinned.has(digest))remove(payload(digest));
   const active=new Set(data.uploads.filter(upload=>!upload.assetId).map(upload=>upload.id));
   for(const name of unused)if(!active.has(name))remove(part(name));
  });
 }

 async function sweep(){
  const time=now();
  const candidates=(await store.list('assets')).filter(asset=>asset.references===0&&time-asset.orphanedAt>=ASSET_GRACE);
  const expired=(await store.list('uploads')).filter(upload=>upload.expiresAt<=time);
  const emptyBlobs=(await store.list('blobs')).filter(blob=>!blob.references);
  await store.change({uploads:expired.map(upload=>upload.id),assets:candidates.map(asset=>wikiKey(asset.project,asset.id)),
   blobs:[...candidates.map(asset=>asset.digest),...emptyBlobs.map(blob=>blob.digest)]},data=>{
   data.uploads=data.uploads.filter(upload=>upload.expiresAt>time);
   const blobs=new Map(data.blobs.map(blob=>[blob.digest,blob]));
   data.assets=data.assets.filter(asset=>{
    if(asset.references||time-asset.orphanedAt<ASSET_GRACE)return true;
    const blob=blobs.get(asset.digest);
    if(blob)blob.references--;
    return false;
   });
   data.blobs=data.blobs.filter(blob=>blob.references);
  },{durable:true});
  // A checkpoint also flushes earlier NORMAL commits when a previous sweep stopped before unlinking.
  db.flushWal();
  const listing=dir=>readdir(dir).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  const [names,staged]=await Promise.all([listing(payloads),listing(parts)]);
  const obsolete=names.filter(name=>SHA.test(name)),unused=staged.filter(name=>UPLOAD_ID.test(name));
  if(obsolete.length||unused.length)await store.change({blobs:obsolete,uploads:unused},data=>{
   // Publication and cleanup take the same writer lock. Recheck each name after acquiring it.
   const pinned=new Set(data.blobs.map(blob=>blob.digest));
   for(const digest of obsolete)if(!pinned.has(digest))remove(payload(digest));
   const active=new Set(data.uploads.filter(upload=>!upload.assetId).map(upload=>upload.id));
   for(const name of unused)if(!active.has(name))remove(part(name));
  });
 }

 return {begin,manifest,status,chunk,finish,document,ingest,list,find,media,cleanupOrphans,sweep};
}
