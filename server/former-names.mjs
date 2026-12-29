// The old names of a renamed project (docs/projects-v2.md → Changing the ID, key and Wiki address). A project row
// lists the ids and ticket keys it had (formerIds, formerKeys), its Wiki space the ids the space had (formerIds):
// the record that carries the name now also holds the old ones, so a chain of renames resolves in one step and
// cannot loop. createFormerNames answers for the names stored now; renaming(change) is the mapping of one rename
// while it runs. Both map a reference with reference(kind,id). A name nobody had comes back as it was given.
const ITEM=/^([A-Z][A-Z0-9]{1,9})-(E?[1-9][0-9]{0,5})$/;
const PAGE=/^([a-z][a-z0-9-]{1,39})\/(w[a-z2-7]{11})$/;
const plain=x=>Boolean(x)&&typeof x==='object'&&!Array.isArray(x);
const list=value=>Array.isArray(value)?value:[];

// The mapping of a typed reference, built from the mapping of ids, keys and Wiki spaces.
function mapping({project,key,space}){
 const part=(id,pattern,joint,fn)=>{
  const m=typeof id==='string'?pattern.exec(id):null;
  return m?fn(m[1])+joint+m[2]:id;
 };
 const item=id=>part(id,ITEM,'-',key),page=id=>part(id,PAGE,'/',space);
 const kinds={project,ticket:item,epic:item,wiki:page};
 return {project,key,space,item,page,reference:(kind,id)=>Object.hasOwn(kinds,kind)?kinds[kind](id):id};
}

// One rename: change = {id, key, wikiId}, each {from, to}; wikiId is null for a project without a Wiki.
export function renaming({id,key,wikiId}){
 const swap=pair=>name=>pair&&name===pair.from?pair.to:name;
 const moved=pair=>Boolean(pair)&&pair.from!==pair.to;
 // What the JSON of a document contains when it mentions one of the old names; mention() then decides exactly.
 const traces=[...(moved(id)?[`"${id.from}"`]:[]),...(moved(key)?[`"${key.from}-`]:[]),...(moved(wikiId)?[`"${wikiId.from}/w`]:[])];
 return {...mapping({project:swap(id),key:swap(key),space:swap(wikiId)}),traces};
}

// The former names after a rename: the name just given up joins them, the name taken (back) leaves them.
export const formerAfter=(former,{from,to})=>[...list(former).filter(name=>name!==to&&name!==from),from];

export function createFormerNames(db){
 // Former names are looked up in the rows that carry them, inside a transaction too. There are at most 50 projects.
 const holder=(kind,coll,field,name='d.id')=>db.db.prepare(`SELECT d.id AS id,${name} AS name FROM docs d,json_each(d.doc,'$.${field}') f
  WHERE d.kind='${kind}' AND d.coll='${coll}' AND f.value=?`);
 const projectOf=holder('tickets','projects','formerIds'),keyOf=holder('tickets','projects','formerKeys',"json_extract(d.doc,'$.key')"),spaceOf=holder('wiki','wikis','formerIds');
 const keysQuery=db.db.prepare("SELECT json_extract(doc,'$.formerKeys') AS former FROM docs WHERE kind='tickets' AND coll='projects' AND json_extract(doc,'$.key')=?");
 const idsQuery=db.db.prepare("SELECT json_extract(doc,'$.formerIds') AS former FROM docs WHERE kind=? AND coll=? AND id=?");
 const current=query=>name=>typeof name==='string'?query.get(name)?.name??name:name;
 const parsed=row=>row?.former?JSON.parse(row.former):[];
 const names=mapping({project:current(projectOf),key:current(keyOf),space:current(spaceOf)});
 // Every old form of a current id, for a search through texts that keep the form they were written in.
 function former(kind,id){
  if(kind==='project')return parsed(idsQuery.get('tickets','projects',id));
  const m=typeof id==='string'?(kind==='wiki'?PAGE:kind==='ticket'||kind==='epic'?ITEM:null)?.exec(id):null;
  if(!m)return [];
  return kind==='wiki'?parsed(idsQuery.get('wiki','wikis',m[1])).map(old=>`${old}/${m[2]}`):parsed(keysQuery.get(m[1])).map(old=>`${old}-${m[2]}`);
 }
 return {...names,former,
  // Who holds a name as a former one: {project, space} for an id, a project id for a key; null for nobody.
  idHolder:id=>({project:projectOf.get(id)?.id??null,space:spaceOf.get(id)?.id??null}),
  keyHolder:name=>keyOf.get(name)?.id??null,
  // Old names stay reserved: nobody may create a project or a Wiki space with one.
  reservedId:id=>Boolean(projectOf.get(id)||spaceOf.get(id)),
  reservedKey:name=>Boolean(keyOf.get(name)),
  // A copy of a request body or filter with the named fields under their current names; anything else is untouched,
  // for the caller's own validation to judge. fields: {<field>: <name of a mapping above>}.
  current:(input,fields)=>plain(input)?{...input,...Object.fromEntries(Object.entries(fields).filter(([k])=>typeof input[k]==='string').map(([k,kind])=>[k,names[kind](input[k])]))}:input,
 };
}
