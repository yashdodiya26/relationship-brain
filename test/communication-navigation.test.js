'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'../src/dashboard/public',file),'utf8');
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attrs={};this.events={};this.value='';this.classList={toggle(){}};}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=items;}
  setAttribute(key,value){this.attrs[key]=value;}
  addEventListener(key,cb){this.events[key]=cb;}
  querySelectorAll(tag){return this.children.filter(e=>e.tag===tag);}
}
function browser(file,href,fetch){
  const elements=new Map(),calls=[];
  const location=new URL(href);
  const document={createElement:tag=>new Element(tag),getElementById:id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);}};
  const history={replaceState(_state,_title,url){location.href=String(url)}};
  const context=vm.createContext({document,location,history,URL,URLSearchParams,Intl,Date,fetch:(url,opts)=>{calls.push([url,opts]);return fetch(url);}});
  vm.runInContext(read(file),context);
  return {document,location,calls,context};
}
const wait=()=>new Promise(resolve=>setImmediate(resolve));
const response=(value,status=200)=>({ok:status===200,status,json:async()=>value});
test('opens older source detail without requiring source to be in first inbox page',async()=>{
  const b=browser('inbox.js','https://app.test/inbox.html?message=41',url=>Promise.resolve(url.startsWith('/api/inbox?')?response({items:[],next_before:null}):response({id:41,channel:'gmail',client_id:2,text:'private evidence'})));
  await wait();
  assert.ok(b.calls.some(([url])=>url==='/api/inbox/41'));
  assert.equal(b.document.getElementById('message-detail').children.at(-1).textContent,'private evidence');
  assert.equal(b.document.getElementById('detail-status').textContent,'');
  assert.equal(b.location.searchParams.get('message'),'41');
});
test('malformed direct link never fetches unrelated message endpoint',async()=>{
  const b=browser('inbox.js','https://app.test/inbox.html?message=1e2',()=>Promise.resolve(response({items:[],next_before:null})));
  await wait();assert.equal(b.calls.length,1);assert.equal(b.location.searchParams.has('message'),false);
});
test('new filter clears stale selected source and count, rejects stale detail',async()=>{
  let release;
  const b=browser('inbox.js','https://app.test/inbox.html?message=41',url=>url==='/api/inbox/41'?new Promise(resolve=>{release=resolve}):Promise.resolve(response({items:[],next_before:null})));
  await wait();b.document.getElementById('channel').events.change();
  release(response({id:41,channel:'gmail',text:'old message'}));await wait();
  assert.equal(b.document.getElementById('message-detail').children.length,0);
  assert.equal(b.document.getElementById('count').textContent,'');
  assert.equal(b.location.searchParams.has('message'),false);
});
test('denied source displays no data',async()=>{
  const b=browser('inbox.js','https://app.test/inbox.html?message=41',url=>Promise.resolve(url.startsWith('/api/inbox?')?response({items:[],next_before:null}):response({},403)));
  await wait();assert.match(b.document.getElementById('detail-status').textContent,/administrator/);assert.equal(b.document.getElementById('message-detail').children.length,0);
});
test('customer timeline gives a validated same-origin source link',()=>{
  const b=browser('customer.js','https://app.test/customer.html',()=>{throw Error('unreachable')});
  const link=vm.runInContext('source(41)',b.context).children[0];
  assert.equal(link.href,'/inbox.html?message=41');
  assert.equal(vm.runInContext("source('41&other=12')",b.context).children.length,0);
});
test('admin navigation starts hidden and only workspace role check reveals it',()=>{
  const html=read('index.html'),js=read('app.js');
  for(const id of ['nav-command-center','nav-inbox','nav-workflows'])assert.match(html,new RegExp('id="'+id+'" class="nav-item hidden"'));
  assert.match(js,/if\(canManageConnections\(\)\)\{[\s\S]*?\['nav-command-center','nav-inbox','nav-workflows'\]/);
});
test('memory link appears only after authorized profile and feature flag both load',async()=>{
  let release;
  const b=browser('customer.js','https://app.test/customer.html?id=41',url=>url==='/api/workspace'?Promise.resolve(response({role:'admin',memoryEnabled:true})):new Promise(resolve=>{release=resolve}));
  await wait();
  const link=b.document.getElementById('memory-link');
  assert.equal(link.hidden,true);
  release(response({profile:{name:'Customer',tags:[],message_count:0,open_tasks:0,upcoming_meetings:0},tasks:[],meetings:[],timeline:{items:[],next_before:null}}));
  await wait();assert.equal(link.hidden,false);assert.equal(link.href,'/memory?customerId=41');
});