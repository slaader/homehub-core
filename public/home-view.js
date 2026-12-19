// Overview: device tiles (picture, state, hardware, live gauges, a small utilisation chart) that are put
// in order by dragging them, and one page per device (telemetry charts and volumes, the runtime stack as a
// position-bound grid, and the local LLM runtimes when a provider reports them).
// Renders /api/home. Devices come from the site configuration, from "Add device" here, or from an agent
// over MCP (device_upsert); an empty hub says so and how to fill it. Live numbers need the telemetry agent
// (home-telemetry.js says what a device shows without it). Deep link: #host-<id>/<stack block>.
// Text-safe DOM only: el() for HTML, svg() for drawings; colours come from the design tokens (home.css).
import {referencesSection} from './references-view.js';
import {el,date,onLeave} from './views.js';
import {SERIES,renderCharts,disposeCharts,loadECharts,level,renderSpark,disposeSparks} from './home-charts.js';
import {onSessionReset,sessionCache,authGuard,pageAllowed} from './session-cache.js';
import {createOrderSaver} from './home-order.js';
import {tileDrag} from './home-drag.js';
import {t,tp,locale,say} from './i18n.js';
import {openAddDevice,openEditDevice,openSiteEdit,openSiteTelemetry,removeDevice} from './home-add-device.js';
import {timeZone} from './site.js';
import {emptyState,pageHeader,toast,icon} from './ui.js';
import {statusPill,hasReadings,tileNotice,telemetryNotice,runtimesSection,nativePanel,sustainedPanel,familyOf,FEED_NAMES} from './home-telemetry.js';
import {agentLine,agentSection} from './home-agent.js';
// Adding, editing and removing devices needs write access (the server checks it again). A device of the site
// configuration is edited (its display metadata, over the site's values) only after a password sign-in: canEditSite.
let canEdit=false,canEditSite=false,canAdmin=false,referencePrincipal=null;
let cache=null,historyCache=new Map(),state={device:null,blk:null,range:'30m'};
// A different account must not be shown the previous one's tiles or history.
onSessionReset(()=>{cache=null;historyCache.clear();});

// Tile order, per signed-in account on the server (GET/POST /api/profile/home-order, password sign-in
// only). Cached per principal like other account data; when it cannot be read, tiles keep the default
// order and cannot be moved.
const orderCache=sessionCache(43200000);// as long as a sign-in lives (12 h)
// sortable: this account can save an order and there is more than one tile. dragger: home-drag.js on the grid.
let sortable=false,dragger=null;
async function loadOrder(){
 const hit=orderCache.get();if(hit)return hit;
 const store=orderCache.begin(),lost=authGuard();
 try{const r=await fetch('/api/profile/home-order');if(r.ok){const b=await r.json();return store('',{order:Array.isArray(b.order)?b.order:null,available:true});}
  lost(r);return r.status===403?store('',{order:null,available:false}):{order:null,available:false};}
 catch{return {order:null,available:false};}
}
export function orderedDevices(devices,order){
 if(!Array.isArray(order))return devices;const rank=id=>{const i=order.indexOf(id);return i<0?order.length:i;};
 return devices.map((m,i)=>({m,i})).sort((a,b)=>rank(a.m.id)-rank(b.m.id)||a.i-b.i).map(x=>x.m);
}
// Move `id` to position `to` (0-based) in the list of ids.
export function moveId(ids,id,to){const out=ids.filter(x=>x!==id);out.splice(Math.max(0,Math.min(out.length,to)),0,id);return out;}
// A 401 signs out only the account that made the move: Alice's late 401 must not end Bob's sign-in
// (the saver's 'stale' outcome arrives after this, too late to stop it).
export async function sendOrder(order){
 const lost=authGuard();
 const r=await fetch('/api/profile/home-order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({order})});
 if(!r.ok){lost(r);throw new Error('order');}
 const b=await r.json();return {order:b.order,available:true};
}
// One save at a time, newest move wins, bound to the sign-in that made it (home-order.js).
const orderSaver=createOrderSaver({cache:orderCache,send:sendOrder});

const SVG_NS='http://www.w3.org/2000/svg';
function svg(tag,attrs={},...children){const n=document.createElementNS(SVG_NS,tag);for(const [k,v] of Object.entries(attrs))if(v!==undefined&&v!==null)n.setAttribute(k,v);n.append(...children.flat().filter(Boolean));return n;}
async function load(){const lost=authGuard(),r=await fetch('/api/home');if(!r.ok){lost(r);throw new Error('home');}cache=await r.json();return cache;}
async function loadHistory(device,range,fresh=false){
 const key=`${device}:${range}`;const hit=historyCache.get(key);if(!fresh&&hit&&Date.now()-hit.at<30000)return hit.value;
 const lost=authGuard(),r=await fetch(`/api/home/history?device=${device}&range=${range}`);if(!r.ok){lost(r);throw new Error('history');}
 const value=await r.json();historyCache.set(key,{at:Date.now(),value});return value;
}
const GiB=1073741824;
const size=b=>b==null?null:b>=1e12?`${Math.round(b/1e11)/10} TB`:`${Math.round(b/1e9)} GB`;
// Memory pressure from Thermo (build 97): 0 normal · 1 warning · 2 critical.
export const pressureName=v=>v==null?null:v>=2?t('kritický'):v>=1?t('zvýšený'):t('normální');
const pressureLevel=v=>v==null?'':v>=2?'crit':v>=1?'hot':'';
// The picture of a device: its own (uploaded, or the site's), else the built-in one for what it is.
// The next candidate is tried when one fails to load.
const GENERIC={computer:'desktop',nas:'nas',router:'router'};
export function pictureChain(m){
 const own=m.image===undefined&&!m.added?`/images/home/${m.id}.jpg`:m.image;
 return [...new Set([own,m.picture,`/images/generic/${GENERIC[m.role]||GENERIC[m.kind==='thermo'?'computer':m.kind]||'generic'}.svg`].filter(Boolean))];
}
function art(m,cls='hv-art'){
 const chain=pictureChain(m);let i=0;
 const img=el('img',{src:chain[0],alt:'',loading:'lazy',decoding:'async',draggable:'false',onerror:()=>{i++;if(i<chain.length)img.src=chain[i];else img.remove();}});
 return el('div',{class:cls},img);
}

// Ring gauge: coloured arcs on a dim track, the value in the middle. Arc colours are classes (home.css).
function ring({segments,center,unit,label,sub,tone=''}){
 const r=26,c=2*Math.PI*r;let offset=0;
 const arcs=segments.filter(x=>x.pct>0).map(x=>{const len=Math.min(100,x.pct)/100*c;
  const arc=svg('circle',{class:`arc ${x.cls}`,r,cx:32,cy:32,'stroke-dasharray':`${len.toFixed(2)} ${(c-len).toFixed(2)}`,'stroke-dashoffset':(-offset).toFixed(2),transform:'rotate(-90 32 32)'});offset+=len;return arc;});
 return el('div',{class:`hv-gauge ${tone}`,role:'img','aria-label':`${label}: ${center??'–'} ${unit||''}${sub?.title?'. '+sub.title:''}`},
  el('span',{class:'hv-k'},label),
  el('div',{class:'hv-dial'},svg('svg',{viewBox:'0 0 64 64','aria-hidden':'true'},svg('circle',{class:'track',r,cx:32,cy:32}),arcs),
   el('div',{class:'hv-dial-v'},el('b',{},center??'–'),unit?el('small',{},unit):null)),
  el('span',{class:'hv-gauge-sub',title:sub?.title||null},sub?.text||' '));
}
const loadClass=v=>v>=75?'bad':v>=50?'warn':'good';
function macGauges(m){
 const q=m.quad||{};
 const cpu=q.cpu!=null?Math.round(q.cpu):null,gpu=q.gpu!=null?Math.round(q.gpu):null;
 // GPU holds = Metal allocations (model weights stay here while loaded); in-use = active working set.
 const total=q.memTotal||null,used=q.memUsed??null,gmem=q.gpuMemAlloc??q.gpuMem??null,gactive=q.gpuMemAlloc!=null?q.gpuMem:null;
 const usedPct=total&&used!=null?used/total*100:null,gpuPct=total&&gmem!=null?Math.min(usedPct??100,gmem/total*100):0;
 const memTone=pressureLevel(q.memPressure)||(usedPct!=null&&usedPct>=90?'hot':'');
 const memSub={text:gmem!=null?`GPU ${Math.round(gmem/GiB)} GB`:total?t('z {gb} GB',{gb:Math.round(total/GiB)}):'',
  title:gmem!=null?t('GPU drží {gb} GB (alokováno, např. načtený model){active}. Celkem RAM {total} GB.',{gb:Math.round(gmem/GiB),active:gactive!=null?t(', z toho právě aktivně {gb} GB',{gb:Math.round(gactive/GiB)}):'',total:total?Math.round(total/GiB):'?'})
   :familyOf(m)==='windows'?t('Operační paměť Windows. Paměť GPU (VRAM) je zvlášť, na stránce zařízení.'):familyOf(m)==='linux'?t('Operační paměť Linuxu (bez MemAvailable; mezipaměť ZFS ARC se počítá jako použitá).'):t('Thermo na tomto Macu zatím neposílá paměť GPU (build < 97).')};
 const temp=q.temp!=null?Math.round(q.temp):null;
 const stat=(label,value,tone='')=>el('span',{class:tone},el('span',{class:'hv-k'},label),el('b',{},value));
 return el('div',{class:`hv-metrics${m.telemetry?.state==='stale'?' stale':''}`},
  el('div',{class:'hv-gauges'},
   ring({segments:[{pct:cpu??0,cls:loadClass(cpu??0)}],center:cpu,unit:'%',label:'CPU',tone:level('cpu',cpu)}),
   ring({segments:[{pct:gpu??0,cls:loadClass(gpu??0)}],center:gpu,unit:'%',label:'GPU',tone:level('gpu',gpu)}),
   ring({segments:[{pct:gpuPct,cls:'gpu'},{pct:Math.max(0,(usedPct??0)-gpuPct),cls:'mem'}],center:used!=null?Math.round(used/GiB):null,unit:'GB',label:t('Paměť'),sub:memSub,tone:memTone})),
  el('div',{class:'hv-stats'},
   stat(t('Příkon'),q.power!=null?`${Math.round(q.power)} W`:'–'),
   stat(t('Tepl.'),temp!=null?`${temp} °C`:'–',level('temp',temp)),
   stat(t('Tlak'),pressureName(q.memPressure)??'–',pressureLevel(q.memPressure))));
}
const cells=pairs=>el('div',{class:'hv-cells'},pairs.map(([k,v])=>el('div',{class:'hv-cell'},el('span',{class:'hv-k'},k),el('b',{},v==null?'–':String(v)))));
// What a tile shows under its hardware: live gauges, another feed's counts, or why there are no live numbers.
function liveBlock(m){
 const meta=cache?.telemetry;
 // Stale readings keep their last numbers (dimmed); with none left to show, the tile says since when.
 if(m.kind==='thermo')return hasReadings(m)&&(m.quad||m.telemetry?.state!=='stale')?macGauges(m):tileNotice(m,meta);
 if(m.kind==='router'){
  const q=m.quad;if(!q&&cache?.router?.status==='not-configured')return el('div',{class:'hv-tile-note dim'},el('b',{},t('Router není nastavený. Otevři dlaždici a uvidíš, co doplnit.')));
  if(!q)return el('div',{class:'hv-tile-note dim'},el('b',{},t('Router zatím nic nehlásí')),el('span',{},t('Počty klientů dodává adaptér routeru.')));
  return cells([[t('Klienti'),q.clients],['Wi-Fi',q.wifi]]);
 }
 if(m.kind==='nas'&&(m.services?.length||m.online!=='unknown'))return cells([[t('Služby'),m.services?.length||0],[t('Dostupné'),(m.services||[]).filter(s=>s.status==='reachable').length]]);
 return tileNotice(m,meta);
}
function propsLine(m){
 const p=m.props||{};
 const items=[['CPU',p.cpu],['GPU',p.gpu&&p.gpu!=='—'?p.gpu:null],['RAM',p.ramGb!=null?`${p.ramGb} GB`:null],[p.pools?t('Pooly'):'Disk',size(p.diskTotalBytes)]].filter(([,v])=>v);
 return items.length?el('dl',{class:'hv-props'},items.flatMap(([k,v])=>[el('dt',{},k),el('dd',{title:String(v)},String(v))])):null;
}
const hostLine=m=>[m.hostname,m.ip&&m.ip!==m.hostname?m.ip:null].filter(Boolean).join(' · ');
// What decides a tile's structure; while it stays the same a refresh only swaps the numbers.
const tileShape=m=>[m.kind,hasReadings(m),m.name,hostLine(m),m.image||m.picture||'',JSON.stringify(m.props||{}),m.spark?.series||'',sortable,Boolean(m.agent),Boolean(editorOf(m))].join('|');
// Who edits what: an added device opens its own dialog, a device of the site configuration the site editor (its display
// metadata over the site's values, and its telemetry where the site allows it). null = this account may not.
let reloadHome=null;
function editorOf(m){
 const onSaved=()=>reloadHome?.();
 if(m.added&&canEdit)return ()=>openEditDevice({device:m,meta:cache?.telemetry,onSaved});
 if(m.source==='site'&&canEditSite)return ()=>openSiteEdit({device:m,meta:cache?.telemetry,onSaved});
 return null;
}
// A tile is two siblings in one card: the link to the device's page (all of the tile's content, so the whole card opens
// it, by click or Enter) and, for someone who may edit it, an Edit button laid over its corner. A button is never put
// inside the link. The card (class hv-tile, data-id) is what home-drag.js moves; the link holds the focus.
function tile(m){
 const prefetch=()=>{if(hasReadings(m))void loadHistory(m.id,state.range).catch(()=>{});void loadECharts().catch(()=>{});};
 // draggable=false: the browser's own drag of a link would take the pointer away from ours (home-drag.js).
 const link=el('a',{class:'hv-tile-link',href:`#host-${m.id}`,draggable:'false','aria-describedby':sortable?'hv-order-hint':null,onmouseenter:prefetch,onfocus:prefetch},
  art(m),
  el('div',{class:'hv-tile-body'},
   el('div',{class:'hv-tile-head'},el('h3',{},m.name),statusPill(m)),
   el('p',{class:'hv-host'},hostLine(m)||' '),
   propsLine(m),
   // The push agent, for a device that holds a key (home-agent.js); its online state does not follow it.
   agentLine(m,{refused:agentRefused()}),
   el('div',{class:'hv-live'},liveBlock(m)),
   tileSpark(m)));
 const open=editorOf(m);
 const edit=open?el('button',{type:'button',class:'hv-tile-edit','aria-label':t('Upravit {name}',{name:m.name}),title:t('Upravit {name}',{name:m.name}),
  onclick:e=>{e.preventDefault();e.stopPropagation();open();}},icon('pencil'),el('span',{},t('Upravit'))):null;
 const node=el('div',{class:'hv-tile','data-id':m.id},link,edit);
 node.dataset.shape=tileShape(m);return node;
}
// In-place refresh of one tile: state, gauges and the small chart; the picture and layout stay put.
function updateTile(node,m){
 if(node.dataset.shape!==tileShape(m)){node.replaceWith(tile(m));return;}
 node.querySelector('.hv-status')?.replaceWith(statusPill(m));
 const agent=node.querySelector('.hv-agent'),line=agentLine(m,{refused:agentRefused()});if(agent&&line)agent.replaceWith(line);
 node.querySelector('.hv-live')?.replaceChildren(...[liveBlock(m)].filter(Boolean));
 const trend=node.querySelector('.hv-trend');
 if(trend&&m.spark){const label=sparkLabel(m.spark);trend.setAttribute('aria-label',label);trend.setAttribute('title',label);void renderSpark(trend.firstChild,m.spark).catch(()=>{});}
}
// The small chart at the foot of a tile with readings: one utilisation series over the hub's live window
// (m.spark: the server picks CPU or GPU and buckets it; home-charts.js draws it, bare). It has no caption:
// what it shows, and the newest value, are in its label and tooltip.
export function sparkLabel(spark){
 const name=spark.series==='gpu'?'GPU':'CPU',min=Math.round(spark.windowSeconds/60),last=spark.values.at(-1);
 return last==null?t('{name} za posledních {min} min',{name,min}):t('{name} za posledních {min} min, teď {v} %',{name,min,v:Math.round(last)});
}
function tileSpark(m){
 if(!hasReadings(m)||!m.spark)return null;
 const label=sparkLabel(m.spark),chart=el('div',{class:'hv-spark'});
 void renderSpark(chart,m.spark).catch(()=>{});
 return el('div',{class:'hv-trend',role:'img','aria-label':label,title:label},chart);
}

// --- device page: runtime stack ---------------------------------------------------------------
function overlap(a,b){return !(a.col1<b.col0||b.col1<a.col0);}
// Layers of a published stack carry keys (translated here); a site's own stack names its layers itself.
const LAYER_LABEL={input:'VSTUP',tool:'NÁSTROJ',runtime:'RUNTIME',engine:'ENGINE',hardware:'HARDWARE'};
const layerName=(stack,i)=>stack.layerKeys?.[i]?t(LAYER_LABEL[stack.layerKeys[i]]):t(stack.layers[i]||'');
// Engine families with a colour of their own (home.css); any other column key uses the accent.
const ENGINES=['gguf','mlx','torch','mix','edge','media','cloud','dev','share','net'];
const engineClass=key=>ENGINES.includes(key)?` eng-${key}`:'';
// An inference engine block (llama.cpp, MLX, …): marked engine, or standing in the layer named ENGINE. Some
// stacks also mark a router with engine: <family>, but a block that names a live service is a server.
export const isEngine=(stack,b)=>!b.service&&!b.hw&&(b.engine===true||(stack.layerKeys?.[b.layer]??String(stack.layers?.[b.layer]||'').toLowerCase())==='engine');
// The runtime blocks an engine carries: those that hold models in the nearest layer above it that has any
// block over it. Not further up: a router there lists the same models again under its own names.
export function runtimesOn(stack,blk){
 for(let L=blk.layer-1;L>=0;L--){const over=stack.blocks.filter(b=>b.layer===L&&overlap(b,blk));if(over.length)return over.filter(b=>b.models?.length);}
 return [];
}
// What is in memory on the hardware: the runtimes of the engines standing on it, each block once.
export function residentOn(stack,blk){
 const engines=stack.blocks.filter(b=>b.layer===blk.layer-1&&overlap(b,blk)&&isEngine(stack,b));
 const blocks=engines.length?[...new Map(engines.flatMap(e=>runtimesOn(stack,e)).map(b=>[b.id,b])).values()]:runtimesOn(stack,blk);
 const held=blocks.flatMap(b=>b.models.filter(m=>m.state==='loaded'));
 return {count:held.length,gb:Math.round(held.reduce((a,m)=>a+(m.sizeGb||0),0)*10)/10,sized:held.some(m=>m.sizeGb)};
}
const modelItem=m=>el('li',{class:m.state==='loaded'?'loaded':m.state==='loading'?'loading':''},
 el('div',{},m.id,m.sizeGb?` · ${m.sizeGb} GB`:'',m.ttlRemainingSeconds?` · TTL ${Math.round(m.ttlRemainingSeconds/60)} min`:''),m.path?el('small',{},m.path):null);
// An engine's models, grouped by the runtime that serves them: "oMLX · 6 models, 1 loaded", loaded ones listed, the rest folded.
function engineModels(stack,blk,sec){
 const groups=runtimesOn(stack,blk);
 if(!groups.length)return sec(t('Modely'),el('span',{class:'hv-none'},t('žádný runtime nad ním nehlásí modely')));
 return sec(t('Modely podle runtimu'),...groups.map(b=>{
  const held=b.models.filter(m=>m.state==='loaded'||m.state==='loading'),rest=b.models.filter(m=>!held.includes(m));
  const loadedCount=b.models.filter(m=>m.state==='loaded').length;
  return el('div',{class:'hv-model-group'},
   el('b',{},`${t(b.title)} · ${tp(b.models.length,'{n} model|{n} modely|{n} modelů')}, ${tp(loadedCount,'{n} načtený|{n} načtené|{n} načtených')}`),
   held.length?el('ul',{class:'hv-models'},held.map(modelItem)):null,
   rest.length?el('details',{},el('summary',{},held.length?tp(rest.length,'{n} další model|{n} další modely|{n} dalších modelů'):tp(rest.length,'{n} model|{n} modely|{n} modelů')),el('ul',{class:'hv-models'},rest.map(modelItem))):null);}));
}
// Detail panel beside the grid: empty hint until a block is picked, then the block's story.
let animatePanel=false;
export function stackPanel(device,blk){
 const still=animatePanel?'':' still';
 if(!blk)return el('aside',{class:'hv-panel empty'+still},
  el('div',{class:'hv-panel-icon','aria-hidden':'true'},el('i'),el('i'),el('i')),
  el('b',{},t('Vyber blok v diagramu')),
  el('span',{},t('Ukáže se, na čem stojí, co je nad ním, port, stav a modely.')));
 const stack=device.stack;
 const below=stack.blocks.filter(b=>b.layer===blk.layer+1&&overlap(b,blk));
 const above=stack.blocks.filter(b=>b.layer===blk.layer-1&&overlap(b,blk));
 const models=blk.models||[];
 const chip=b=>el('button',{type:'button',class:`hv-chip ${b.state==='off'?'off':''}`,onclick:()=>selectBlock(device,b.id)},t(b.title));
 const sec=(label,...body)=>el('div',{class:'hv-panel-sec'},el('span',{class:'hv-k'},label),...body);
 const resident=blk.hw?residentOn(stack,blk):null;
 return el('aside',{class:`hv-panel${still}${blk.engine||blk.hw?'':engineClass(stack.cols[blk.col0])}`},
  el('div',{class:'hv-panel-head'},
   el('div',{},el('span',{class:'hv-k'},layerName(stack,blk.layer)),el('h3',{},t(blk.title))),
   el('button',{type:'button',class:'hv-close','aria-label':t('Zavřít detail'),onclick:()=>selectBlock(device,blk.id)},'×')),
  el('div',{class:'hv-badges'},
   blk.hw||blk.engine||isEngine(stack,blk)?null:el('span',{class:`hv-status ${blk.state==='off'?'dim':'ok'}`},el('i',{'aria-hidden':'true'}),blk.state==='off'?t('vypnuto'):t('běží')),
   blk.port?el('span',{class:'hv-badge'},say(blk.port,blk.portT)):null,
   stack.engines?.[stack.cols[blk.col0]]&&!blk.hw?el('span',{class:'hv-badge'},t(stack.engines[stack.cols[blk.col0]])):null),
  blk.desc?el('p',{class:'hv-panel-desc'},say(blk.desc,blk.descT)):null,
  sec(t('Stojí na'),el('div',{class:'hv-chips'},below.length?below.map(chip):el('span',{class:'hv-none'},t('— nejspodnější vrstva')))),
  sec(t('Nad ním'),el('div',{class:'hv-chips'},above.length?above.map(chip):el('span',{class:'hv-none'},t('— nic')))),
  blk.stats&&blk.stats.requests!=null?sec(t('Provoz'),el('span',{class:'hv-v'},`${tp(blk.stats.requests,'{n} request|{n} requesty|{n} requestů')} · uptime ${Math.round((blk.stats.uptimeSeconds||0)/3600)} h`)):null,
  blk.pool?sec(t('Rozpočet paměti'),el('span',{class:'hv-v'},`${blk.pool.allocatedGb} / ${blk.pool.capacityGb} GB`)):null,
  // An engine has no models of its own: it shows those of the runtimes it carries. The hardware, what they hold in memory.
  blk.hw?sec(t('V paměti'),el('span',{class:'hv-v'},resident.count?`${tp(resident.count,'{n} načtený model|{n} načtené modely|{n} načtených modelů')}${resident.sized?` · ${resident.gb} GB`:''}`:t('žádný model není načtený')))
  :isEngine(stack,blk)?engineModels(stack,blk,sec)
  :sec(t('Modely · {n}',{n:models.length}),models.length?el('ul',{class:'hv-models'},models.map(modelItem)):el('span',{class:'hv-none'},t('žádné'))));
}
function stackGrid(device){
 const stack=device.stack,cols=stack.cols.length;
 const grid=el('div',{class:'hv-stack'});grid.style.gridTemplateColumns=`64px repeat(${cols},minmax(84px,1fr))`;
 const layerCount=Math.max(...stack.blocks.map(b=>b.layer))+1,chosen=stack.blocks.find(x=>x.id===state.blk)||null;
 for(let L=0;L<layerCount;L++){
  grid.append(el('div',{class:'hv-layer'},layerName(stack,L)));
  const placed=stack.blocks.filter(b=>b.layer===L);
  for(let c=0;c<cols;c++){
   const b=placed.find(b=>c>=b.col0&&c<=b.col1);
   // A column with nothing on this row is a dashed gap: "nothing in between" is information too.
   if(!b){const gap=el('div',{class:'hv-gap'},t('NIC'));gap.style.gridColumnStart=String(c+2);grid.append(gap);continue;}
   if(b.col0!==c)continue;
   const sel=state.blk===b.id?' sel':'',rel=chosen&&chosen.id!==b.id&&overlap(chosen,b)?' rel':'';
   const btn=el('button',{type:'button',class:`hv-blk${b.engine?' engine':''}${b.hw?' hw':''}${b.state==='off'?' off':''}${sel}${rel}${b.engine||b.hw?'':engineClass(stack.cols[b.col0])}`,'aria-pressed':String(state.blk===b.id),onclick:()=>selectBlock(device,b.id)},
    el('b',{},t(b.title)),el('small',{},say(b.port||'',b.portT)),b.state!=='off'&&!b.hw&&!b.engine?el('i',{class:'dot','aria-hidden':'true'}):null);
   btn.style.gridColumnStart=String(c+2);btn.style.gridColumnEnd=String(b.col1+3);grid.append(btn);
  }
 }
 return el('div',{class:'hv-stack-layout',id:'hv-stack-slot'},el('div',{class:'hv-stack-main'},el('div',{class:'hv-stack-wrap'},grid),
  el('div',{class:'hv-legend'},
   ...Object.entries(stack.engines||{}).map(([k,v])=>el('span',{class:engineClass(k).trim()},el('i',{'aria-hidden':'true'}),t(v))),
   el('span',{},el('i',{class:'gap','aria-hidden':'true'}),t('nic mezi tím')),
   el('span',{},el('i',{class:'gap off','aria-hidden':'true'}),t('vypnuto (schopnost bez bloku)')))),
  stackPanel(device,chosen));
}
function selectBlock(device,id){
 state.blk=state.blk===id?null:id;
 history.replaceState(null,'',`#host-${device.id}${state.blk?'/'+state.blk:''}`);
 const old=document.querySelector('#hv-stack-slot');
 animatePanel=true;const fresh=stackGrid(device);animatePanel=false;
 if(old)old.replaceWith(fresh);
}
addEventListener('keydown',e=>{if(e.key==='Escape'&&state.blk&&document.querySelector('#hv-stack-slot')){const m=cache?.devices.find(x=>location.hash.startsWith(`#host-${x.id}`));if(m)selectBlock(m,state.blk);}});
const stamp=iso=>{const ms=Date.parse(iso);return Number.isFinite(ms)?new Intl.DateTimeFormat(locale(),{day:'numeric',month:'numeric',hour:'2-digit',minute:'2-digit',timeZone:timeZone()}).format(new Date(ms)):'';};
// Where the drawn stack comes from: published by an agent, collected on the device, or the site configuration.
function stackSource(m){
 const s=m.stack;if(!s)return null;
 if(s.source==='published')return t('zveřejnil {who} · {when}',{who:s.publishedBy||'API',when:stamp(s.publishedAt)});
 if(s.source==='collected')return t('sebráno ze zařízení · {when}',{when:stamp(m.collectedAt)});
 return t('z konfigurace webu');
}
function stackSection(m){
 if(m.stack)return section(t('Runtime stack'),stackSource(m),stackGrid(m));
 return section(t('Runtime stack'),null,emptyState({icon:'▤',title:t('Runtime stack zatím není'),
  body:t('Vrstvený diagram toho, co na zařízení běží: od API, které volají klienti, přes routery a servery modelů až po čip. Zveřejní ho agent, který zařízení zná.'),
  agentPrompt:t('Popiš runtime stack zařízení „{id}“ v Home Hubu. Připoj se přes MCP klíčem servisního účtu se scopes read a home:write. Zjisti, co na zařízení běží (brány a API, llama-swap, Ollama, LM Studio, llama.cpp, vLLM a podobně, na jakých portech, s jakými modely) a zveřejni to nástrojem runtime_publish: vrstvy input, tool, runtime, engine, hardware, jeden sloupec na rodinu enginu. Nezapisuj žádná hesla, tokeny ani klíče. Nakonec výsledek ověř nástrojem device_list s runtime: true.',{id:m.id})}));
}

// --- device page ------------------------------------------------------------------------------
const RANGES={'30m':'30 min','7d':'7 dní','30d':'30 dní','6m':'6 měsíců'};
const ROLES={computer:'počítač',nas:'NAS',router:'router',other:'jiné zařízení'};
const PLATFORM_NAMES={macos:'macOS',windows:'Windows',linux:'Linux',other:'jiný systém'};
// Windows reports no power or temperature: those charts would stay empty, so its page leaves them out, and
// its memory is the system RAM alone (the GPU's own memory is in the Windows panel).
// Linux: no GPU and no power (those sources do not measure them); temperature only when the device reports any.
const ramOnly=d=>d.key==='mem'?{...d,title:'Paměť · RAM',extra:undefined,liveGpu:undefined}:d;
const seriesFor=m=>familyOf(m)==='windows'?SERIES.filter(d=>d.key!=='power'&&d.key!=='temp').map(ramOnly)
 :familyOf(m)==='linux'?SERIES.filter(d=>d.key!=='power'&&d.key!=='gpu'&&(d.key!=='temp'||m.native?.temps?.length)).map(ramOnly):SERIES;
const section=(title,sub,...body)=>el('section',{class:'hv-sec'},el('div',{class:'hv-sec-head'},el('h2',{},title),sub?el('p',{},sub):null),...body.flat().filter(Boolean));
function sourceBadge(m){
 const changed=Boolean(m.siteOverride?.fields?.length||m.siteOverride?.image);
 if(m.source==='site')return el('span',{class:'hv-badge',title:changed?t('Zařízení je zapsané v local/site.json. Název, adresu, hardware nebo obrázek tu upravil vlastník; id, role, systém a napojení zůstávají podle konfigurace webu.')
  :t('Zařízení je zapsané v local/site.json. Název, adresu, hardware a obrázek jde upravit tady (Upravit zařízení); id, role, systém a napojení zůstávají podle konfigurace webu.')},
  changed?t('z konfigurace webu · upraveno'):t('z konfigurace webu'));
 const when=m.createdAt?stamp(m.createdAt):'';
 return el('span',{class:'hv-badge',title:when||null},m.source==='agent'?t('přidal agent {name}',{name:m.createdBy||'API'}):t('přidáno v přehledu'));
}
// Device header: picture and name left, hardware right — small labels, highlighted values.
function hostProps(m){
 const p=m.props||{};
 const items=[['CPU',p.cpu],['GPU',p.gpu&&p.gpu!=='—'?p.gpu:null],['RAM',p.ramGb!=null?`${p.ramGb} GB`:null],[p.pools?t('Pooly'):'Disk',size(p.diskTotalBytes)],['IP',m.ip]].filter(([,v])=>v);
 return items.length?el('dl',{class:'hv-host-props'},items.map(([k,v])=>el('div',{},el('dt',{},k),el('dd',{},String(v))))):null;
}
function volumes(m){
 if(!m.volumes?.length)return null;
 return el('div',{class:'hv-volumes'},el('span',{class:'hv-k'},t('Disky')),m.volumes.map(v=>{
  const pct=v.sizeBytes&&v.usedBytes!=null?Math.min(100,Math.round(v.usedBytes/v.sizeBytes*100)):null;
  const bar=el('div',{class:`hv-bar${pct!=null&&pct>=90?' hot':''}`,role:'img','aria-label':pct!=null?t('{name}: obsazeno {pct} %',{name:v.name||v.mount,pct}):v.name||v.mount},el('i'));
  bar.firstChild.style.width=`${pct??0}%`;
  return el('div',{class:'hv-volume'},el('div',{},el('b',{},v.name||v.mount),el('span',{},`${size(v.usedBytes)??'–'} / ${size(v.sizeBytes)??'–'}${pct!=null?` · ${pct} %`:''}`)),bar);}));
}
// A NAS's probed services stay on its page whether or not its telemetry is connected.
function services(m){
 if((m.kind!=='nas'&&m.role!=='nas')||!m.services?.length)return null;
 return el('div',{class:'hv-services'},el('span',{class:'hv-k'},t('Služby')),el('div',{class:'hv-chips'},m.services.map(s=>el('span',{class:`hv-status ${s.status==='reachable'?'ok':'dim'}`},el('i',{'aria-hidden':'true'}),s.name||s.id))));
}
// What must be drawn again when it changes; anything else is refreshed in place.
const hostShape=m=>[m.name,hostLine(m),m.telemetry?.state,m.telemetry?.reason,m.telemetry?.provider||'',m.telemetry?.detail||'',m.platform||'',m.hash||'',m.image||m.picture||'',Boolean(m.stack),m.stack?.source,m.stack?.hash||'',Boolean(m.runtimes),canEdit,canEditSite,m.telemetryBinding?.provider||'',m.telemetryEditable===true,m.siteOverride?.hash||'',JSON.stringify(m.props||{}),Boolean(m.agent)].join('|');
function renderChild(slot,device,{repaint:again,focus}={}){
 disposeCharts();childCards=null;
 const meta=cache?.telemetry;
 const reload=()=>{historyCache.clear();return load().then(()=>{built=false;again?.();}).catch(()=>{});};
 const edit=part=>openEditDevice({device,meta,focus:part,onSaved:reload});
 // A device of the site configuration: Edit device changes its display metadata over the site's values (never
 // site.json; it cannot be removed here), and its telemetry connection where the site allows one (no thermoId, not the
 // router: the server says so, telemetryEditable). Both open the same site editor.
 const siteEdit=device.source==='site'&&canEditSite?()=>openSiteEdit({device,meta,onSaved:reload}):null;
 const siteTelemetry=device.source==='site'&&device.telemetryEditable===true&&canEditSite?()=>openSiteTelemetry({device,meta,onSaved:reload}):null;
 const actions=device.added&&canEdit?el('div',{class:'ui-head-actions'},
  el('button',{type:'button',class:'ui-button','data-action':'edit',onclick:()=>edit()},icon('pencil'),t('Upravit zařízení')),
  el('button',{type:'button',class:'ui-button hv-danger',onclick:async e=>{const b=e.currentTarget;b.disabled=true;
    try{if(await removeDevice(device)){cache=null;historyCache.clear();location.hash='#overview';}else b.disabled=false;}catch{b.disabled=false;}}},t('Odebrat zařízení')))
  :siteEdit?el('div',{class:'ui-head-actions'},el('button',{type:'button',class:'ui-button','data-action':'edit',onclick:siteEdit},icon('pencil'),t('Upravit zařízení')),
   siteTelemetry?el('button',{type:'button',class:'ui-button','data-action':'site-telemetry',onclick:siteTelemetry},device.telemetryBinding?t('Nastavení telemetrie'):t('Připojit telemetrii')):null):null;
 const head=el('header',{class:'hv-host-head'},
  el('a',{href:'#overview',class:'hv-back'},t('← přehled')),
  el('div',{class:'hv-host-main'},art(device,'hv-host-art'),
   el('div',{class:'hv-host-title'},el('h1',{},device.name),el('p',{class:'hv-host'},hostLine(device)||' '),
    el('div',{class:'hv-badges'},statusPill(device),el('span',{class:'hv-badge'},t(ROLES[device.role]||ROLES.other)),device.platform?el('span',{class:'hv-badge'},t(PLATFORM_NAMES[device.platform]||device.platform)):null,sourceBadge(device),
     device.collectedAt?el('span',{class:'hv-badge'},t('sebráno {when}',{when:date(device.collectedAt)})):null,
     // What is set up for this device across the hub (telemetry, backups, versions, …): Integrations → Devices.
     canAdmin?el('a',{class:'hv-badge hv-badge-link',href:`#integrations/device/${encodeURIComponent(device.id)}`},t('Integrace zařízení →')):null)),
   actions),
  hostProps(device));
 const notice=telemetryNotice(device,meta,{onConnect:device.added&&canEdit?()=>edit('telemetry'):siteTelemetry});
 const telemetry=[notice];
 if(hasReadings(device)){
  const bar=el('div',{class:'hv-ranges',role:'group','aria-label':t('Období grafů')},...Object.entries(RANGES).map(([r,label])=>el('button',{type:'button',class:state.range===r?'on':'','aria-pressed':String(state.range===r),
   onclick:()=>{state.range=r;renderChild(slot,latest(device.id)||device,{repaint:again});},onmouseenter:()=>void loadHistory(device.id,r).catch(()=>{})},t(label))));
  const source=el('span',{class:'hv-source'});
  const cards=seriesFor(device).map(def=>{const value=el('div',{class:'hv-val'},'–'),sub=el('div',{class:'hv-chart-sub'}),node=el('div',{class:'hv-chart'});
   // Two lines in one chart (memory and what the GPU holds of it) need a legend; one line is named by the title.
   const legend=def.extra?el('div',{class:'hv-chart-legend'},el('span',{class:`key-${def.key}`},el('i',{'aria-hidden':'true'}),t(def.title).split(' ·')[0]),el('span',{class:'key-gpu'},el('i',{'aria-hidden':'true'}),t(def.extra.name))):null;
   return {def,value,sub,node,card:el('article',{class:`hv-card key-${def.key}`},el('h3',{},el('i',{'aria-hidden':'true'}),t(def.title)),value,sub,legend,node)};});
  childCards=cards;
  // Just below the charts: the processes that held memory and the CPU over the last minute (hidden while none is known).
  telemetry.push(el('div',{class:'hv-chartbar'},bar,source),el('div',{class:'hv-charts'},cards.map(c=>c.card)),sustainedPanel(device,meta),volumes(device),nativePanel(device),services(device));
  const gen=++viewGen;
  loadHistory(device.id,state.range).then(h=>{if(gen!==viewGen)return;
   source.textContent=historyCaption(h);return renderCharts(cards,h,state.range,{...device.quad,telemetryProvider:familyOf(device)==='windows'?'windows':device.telemetry?.provider});})
   .catch(()=>{source.textContent=t('Historie nedostupná.');});
 }else if(device.kind==='router'){
  const q=device.quad;
  telemetry.push(el('p',{class:'hv-note'},t('Router nemá telemetrického agenta: počty klientů dodává adaptér routeru.')),q?cells([[t('Klienti'),q.clients],['Wi-Fi',q.wifi]]):null);
 }else telemetry.push(services(device));
 slot.replaceChildren(...[head,disabledBar(),
  section(t('Telemetrie'),hasReadings(device)?device.telemetry?.provider==='windows'?t('Živá čísla a historie z Windows přes SSH: čítače výkonu, bez agenta, jedno čtení za interval.'):familyOf(device)?t('Živá čísla a historie z {name}, bez agenta, jedno čtení za interval.',{name:FEED_NAMES[device.telemetry.provider]}):t('Živá čísla a historie z agenta {name}.',{name:meta?.agent||'Thermo'}):null,telemetry),
  // The push agent, for a device that holds a key (home-agent.js).
  agentSection(device,{admin:canAdmin,refused:agentRefused()}),
  stackSection(device),
  referencesSection('machine',device.id,referencePrincipal),
  // Only where a provider reports on this device; a device nobody reports on has no such section.
  device.runtimes?section(t('Lokální LLM runtimy'),null,runtimesSection(device,meta)):null].filter(Boolean));
 slot.dataset.shape=hostShape(device);
 // The router's device page ends with the adapter's census and health (router-view.js, module "router").
 if(device.kind==='router')import('./router-view.js').then(v=>{if(slot.isConnected)slot.append(v.routerPanel());}).catch(()=>{});
 if(focus)slot.querySelector('h1')?.focus?.();
}
// The chart bar's caption: the history's source, and since when it has data. Set on every refresh as well, so a
// device switched to another provider never keeps the old provider's name from a cached history.
const historyCaption=h=>{const since=h.coverageSeconds?new Date(Date.now()-h.coverageSeconds*1000):null;
 return `${t(h.source||'')}${h.complete===false&&since?t(' · data teprve od {when}',{when:stamp(since.toISOString())}):''}`;};
let childCards=null,viewGen=0,built=false;
const latest=id=>cache?.devices.find(x=>x.id===id);
// Device page refresh: new numbers into the existing chart instances (no rebuild, no jump).
function refreshChild(slot,device,again){
 if(slot.dataset.shape!==hostShape(device)){renderChild(slot,device,{repaint:again});return;}
 slot.querySelector('.hv-host-head .hv-status')?.replaceWith(statusPill(device));
 const agent=slot.querySelector('.hv-agent-sec'),agentNow=agentSection(device,{admin:canAdmin,refused:agentRefused()});if(agent&&agentNow)agent.replaceWith(agentNow);
 const native=slot.querySelector('.hv-native'),updatedNative=nativePanel(device);
 if(native&&updatedNative)native.replaceWith(updatedNative);
 slot.querySelector('.hv-sustained')?.replaceWith(sustainedPanel(device,cache?.telemetry));
 if(childCards){const gen=viewGen,cards=childCards,range=state.range;
  loadHistory(device.id,range,true).then(h=>{if(gen!==viewGen)return;const caption=slot.querySelector('.hv-source');if(caption)caption.textContent=historyCaption(h);return renderCharts(cards,h,range,{...device.quad,telemetryProvider:familyOf(device)==='windows'?'windows':device.telemetry?.provider},{keep:true});}).catch(()=>{});}
 // Services/models change while the page is open: rebuild the stack from the latest data
 // (selection kept, no panel animation).
 const old=document.querySelector('#hv-stack-slot');if(old&&device.stack)old.replaceWith(stackGrid(device));
 // The runtimes too: what is loaded and the counters change; an opened model list stays open.
 const cards=slot.querySelector('.hv-runtimes');
 if(cards&&device.runtimes)cards.replaceWith(runtimesSection(device,cache?.telemetry,{open:[...cards.querySelectorAll('details[open]')].map(d=>d.dataset.id)}));
}

// --- overview ----------------------------------------------------------------------------------
// A hub without devices: what belongs here and the two ways to fill it (by hand, or through an agent).
// Integrations an administrator turned off (Administration → Integrations): one line saying their data
// is missing on purpose, with a link for those who may change it.
// The hub refuses push agent reports while the integration agent.reports is turned off (home-agent.js says so).
const agentRefused=()=>(cache?.integrations?.disabled||[]).some(i=>i?.id==='agent.reports');
function disabledBar(){
 const off=cache?.integrations?.disabled||[];if(!off.length)return null;
 const names=off.map(i=>i.titleKey?t(i.titleKey):t(i.title)).join(', ');
 return el('p',{class:'ig-disabled-note',role:'status'},icon('plug'),el('span',{},t('Vypnuté integrace: {names}. Jejich data se tu neukazují.',{names}),
  ...(pageAllowed('integrations')?[' ',el('a',{href:'#integrations'},t('Spravovat integrace'))]:[])));
}
function emptyOverview(add){
 const name=cache?.telemetry?.agent||'Thermo';
 return emptyState({icon:'◇',title:t('Vítej v Home Hubu. Přehled je zatím prázdný'),
  body:t('Přehled ukazuje zařízení tvé sítě jako dlaždice: stav, parametry a s telemetrickým agentem i živé CPU, GPU, paměť, příkon a teploty. Každé zařízení má stránku s grafy a runtime stackem. Naplnit ho jde dvěma způsoby.'),
  steps:[canEdit?t('Ručně: tlačítkem Přidat zařízení zadej název, adresu a vyber obrázek. Živá čísla připojíš kdykoli později.'):t('Ručně: zařízení přidává účet s právem zápisu tlačítkem Přidat zařízení.'),
   t('Přes agenta: v Uživatelé a API založ servisní účet se scopes read a home:write, připoj kódovacího agenta přes MCP (níže) a dej mu zadání.'),
   t('Živé metriky jsou volitelné: dodává je agent {name}, který běží na každém zařízení. Dlaždice bez něj řekne, jak ho nainstalovat.',{name})],
  agentPrompt:t('Naplň přehled tohoto Home Hubu. Připoj se přes MCP klíčem servisního účtu se scopes read a home:write. Nejdřív zavolej device_list: uvidíš, co v přehledu je, jaké obrázky a role jsou k dispozici a do jakých sítí musí IP adresy patřit. Zeptej se mě, jaká zařízení mám (název, hostname, IP, role: computer, nas, router nebo other, CPU, GPU, RAM), a každé založ nástrojem device_upsert s vhodným obrázkem. K zařízení, na kterém běží lokální AI, zveřejni runtime stack nástrojem runtime_publish (vrstvy input, tool, runtime, engine, hardware). Do žádného pole nepiš hesla, tokeny ani klíče. Nakonec zavolej device_list a shrň, co jsi přidal.'),
  mcpSnippet:true,
  actions:[canEdit?{label:t('⊕ Přidat zařízení'),onclick:add,primary:true}:null,canAdmin?{label:t('Uživatelé a API'),href:'#access'}:null]});
}
const summary=list=>{const counted=list.filter(m=>m.telemetry?.state!=='not-applicable'),ok=counted.filter(m=>m.telemetry?.state==='ok').length;
 return `${tp(list.length,'{n} zařízení|{n} zařízení|{n} zařízení')} · ${t('telemetrie běží na {ok} z {all}',{ok,all:counted.length})}`;};
export function homeView(deviceId,me){
 referencePrincipal=me;
 canEdit=me?.canWrite===true;canEditSite=canEdit&&me?.authKind==='session';canAdmin=me?.canAdmin===true;
 viewGen++;disposeCharts();disposeSparks();dragger?.destroy();dragger=null;childCards=null;built=false;
 onLeave(()=>{dragger?.destroy();dragger=null;disposeSparks();});
 const slot=el('div',{id:'home-slot',class:'hv-page'});
 const loading=text=>el('p',{class:'hv-loading',role:'status'},text);
 const reload=()=>load().then(()=>{built=false;paint();}).catch(()=>{});
 reloadHome=()=>{historyCache.clear();return reload();};
 const add=()=>openAddDevice({meta:cache?.telemetry,onSaved:reload});
 const headActions=()=>el('div',{class:'ui-head-actions'},canEdit?el('button',{type:'button',class:'ui-button primary',onclick:add},t('⊕ Přidat zařízení')):null);
 const paint=()=>{
  notifyShell();
  if(!cache){slot.replaceChildren(loading(t('Načítám data domovské stránky…')));return;}
  if(!deviceId){
   if(dragger?.busy())return;// a tile is in the hand: this refresh waits for the drop
   const saved=orderCache.get(),list=orderedDevices(cache.devices,saved?.order);
   // A hub without devices yet: say what belongs here and how to add it.
   if(!list.length){const head=pageHeader({eyebrow:t('Domov'),title:t('Přehled'),lead:t('Zařízení, jejich stav a živé metriky na jednom místě.')});head.append(headActions());
    slot.replaceChildren(...[head,disabledBar(),emptyOverview(add)].filter(Boolean));built=false;return;}
   const movable=saved?.available===true&&list.length>1,ids=list.map(m=>m.id);
   const grid=slot.querySelector('.hv-tiles'),shown=grid?[...grid.children].map(n=>n.dataset.id):[];
   if(built&&grid&&movable===sortable&&shown.length===ids.length&&ids.every(id=>shown.includes(id))){
    // The same tiles: put them in order (a move keeps every tile, its picture and its chart), then the numbers.
    if(shown.join()!==ids.join())for(const id of ids)grid.append(grid.querySelector(`[data-id="${id}"]`));
    const lead=slot.querySelector('.ui-lead');if(lead)lead.textContent=summary(list);
    for(const m of list){const n=grid.querySelector(`[data-id="${m.id}"]`);if(n)updateTile(n,m);}
    return;}
   sortable=movable;disposeSparks();dragger?.destroy();
   const g=el('div',{class:`hv-tiles${sortable?' sortable':''}`},list.map(tile));
   dragger=tileDrag({grid:g,enabled:()=>sortable,onDrop:commit,onEnd:()=>paint()});
   const head=pageHeader({eyebrow:t('Domov'),title:t('Přehled'),lead:summary(list)});head.append(headActions());
   // What a screen reader hears on a tile: how it moves. Nothing on the page has to be switched on first.
   const hint=sortable?el('p',{id:'hv-order-hint',class:'ui-sr'},t('Pořadí změníš přetažením dlaždice, na dotykové obrazovce po jejím podržení, nebo šipkami na vybrané dlaždici.')):null;
   slot.replaceChildren(...[head,disabledBar(),hint,g].filter(Boolean));built=true;return;
  }
  const device=cache.devices.find(m=>m.id===deviceId);
  if(!device){slot.replaceChildren(emptyState({icon:'◌',title:t('Neznámé zařízení.'),body:t('Zařízení s tímhle id v přehledu není. Mohlo být odebráno.'),actions:[{label:t('← přehled'),href:'#overview',primary:true}]}));return;}
  if(built&&slot.querySelector('.hv-host-head')){refreshChild(slot,device,paint);return;}
  const hash=(location.hash.split('/')[1]||'').replace(/[^a-z0-9_-]/g,'');
  state.blk=hash||null;
  renderChild(slot,device,{repaint:paint});built=true;
 };
 repaint=paint;
 // A tile was dropped somewhere else, or moved with the arrow keys (home-drag.js): the new order shows at
 // once and is saved for this account, one save at a time, newest wins; a failed save goes back to the last
 // saved order (home-order.js). The confirmation carries an undo, so a slip costs one click.
 let said=null;
 async function commit(order,id){
  const gen=viewGen,before=orderCache.get()?.order??null,saving=orderSaver.save(order);
  const active=document.activeElement,held=active?.classList?.contains('hv-tile-link')?active.parentNode?.dataset?.id:active?.classList?.contains('hv-tile')?active.dataset.id:null;
  paint();
  if(held){const card=slot.querySelector(`.hv-tile[data-id="${held}"]`);(card?.querySelector('.hv-tile-link')||card)?.focus();}// moving a node drops its focus
  const outcome=await saving;
  // A newer move or another account owns the screen now. A page opened since then only repaints a rollback.
  if(outcome==='stale'||outcome==='superseded')return;
  if(gen!==viewGen||!slot.isConnected){if(outcome==='failed')repaint?.();return;}
  said?.close();
  if(outcome==='failed'){paint();said=toast.bad(t('Pořadí se neuložilo, dlaždice jsou zpátky.'));return;}
  const name=cache?.devices.find(m=>m.id===id)?.name||id,pos=(orderCache.get()?.order||[]).indexOf(id)+1;
  said=toast.good(pos?t('{name} je {pos}. v pořadí. Uloženo pro tvůj účet.',{name,pos}):t('Pořadí uloženo pro tvůj účet.'),{timeout:8000,action:{label:t('Vrátit zpět'),onclick:()=>commit(before||[],id)}});
 }
 const orderReady=deviceId||orderCache.get()?null:loadOrder();
 const failed=()=>slot.replaceChildren(emptyState({icon:'⚠',title:t('Data nejsou dostupná.'),body:t('Home Hub teď přehled nevrátil. Zkus to znovu.'),actions:[{label:t('Zkusit znovu'),onclick:()=>{slot.replaceChildren(loading(t('Načítám data domovské stránky…')));load().then(paint).catch(failed);},primary:true}]}));
 if(cache&&!orderReady)paint();else{slot.replaceChildren(loading(t('Načítám data domovské stránky…')));Promise.all([cache||load(),orderReady]).then(()=>{paint();arm();}).catch(failed);}
 // Browser refresh follows the hub's Thermo pull interval (15/30/60 s).
 // Fetch right after the hub's next Thermo pull (lastPollAt + interval + 1.5 s), so data shown is
 // at most ~interval old instead of up to two intervals when the two clocks drift apart.
 let timer=null;
 const arm=()=>{
  clearTimeout(timer);
  const iv=(cache?.poll?.intervalSeconds||15)*1000,last=cache?.poll?.lastPollAt;
  const skew=cache?.generatedAt?Date.parse(cache.generatedAt)-Date.now():0;
  let wait=last?last+iv+1500-(Date.now()+skew):iv;if(!(wait>=1000))wait=iv;if(wait>iv+2000)wait=iv;
  timer=setTimeout(()=>{if(!slot.isConnected)return;load().then(paint).catch(()=>{}).finally(arm);},wait);
 };arm();
 return slot;
}
// The shell (top bar) shows freshness + interval switch; it listens for this event.
function notifyShell(){dispatchEvent(new CustomEvent('homedata',{detail:cache}));}
export async function setPollInterval(seconds){
 const r=await fetch('/api/home/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({intervalSeconds:seconds})});
 if(!r.ok)throw new Error('settings');cache=await r.json();notifyShell();return cache;
}
// Refresh button in the shell: asks the server to pull Thermo now, then repaints.
let repaint=null;
export async function refreshHome(){
 const lost=authGuard(),r=await fetch('/api/home/refresh',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 if(!r.ok){lost(r);throw new Error('refresh');}cache=await r.json();historyCache.clear();repaint?.();return cache;
}
// Page entry for the shell (app.js): every page module exports (context) => Node, and the server's UI
// manifest names it. context = {me, page, sub, device, site}.
export const homePage=({device,me})=>homeView(device||undefined,me);
