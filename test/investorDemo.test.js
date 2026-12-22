'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {startDemoServer,makeFixtures,summary,fixturePool,WS}=require('../scripts/investor-demo');
const {searchMemory}=require('../src/services/businessMemory');
const NOW=new Date('2026-12-22T10:00:00Z');
let server,base;
before(async()=>{server=await startDemoServer({port:0,now:NOW});base='http://127.0.0.1:'+server.address().port});
after(()=>new Promise(resolve=>server.close(resolve)));
const read=async pathname=>{const r=await fetch(base+pathname);assert.equal(r.status,200,pathname);return r.json()};
const post=(pathname,value,origin=base)=>fetch(base+pathname,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(value)});
test('every served product page has persistent synthetic label and actual UI scripts',async()=>{
    for(const [page,pattern] of [['/','/command-center.js'],['/customer.html?id=1','/customer.js'],['/memory','/business-memory.js'],['/commitments','Commitments & follow-ups']]){
        const r=await fetch(base+page);assert.equal(r.status,200);const html=await r.text();assert.ok(html.includes('SYNTHETIC INVESTOR DEMO'));assert.ok(html.includes(pattern));
    }
});
test('summary and client counts derived from fixture rows',async()=>{
    const s=await read('/api/summary'),clients=await read('/api/clients'),local=summary(makeFixtures(NOW));
    assert.deepEqual(s,local);assert.equal(s.clients,5);assert.equal(s.totalMessages,14);
    assert.equal(clients.reduce((n,c)=>n+c.message_count,0),s.totalMessages);
    assert.equal(clients.reduce((n,c)=>n+c.open_tasks,0),s.pending);
});
test('existing customer loader uses channel filter and pagination over synthetic corpus',async()=>{
    const first=await read('/api/clients/1/360?limit=2');assert.equal(first.profile.message_count,6);assert.equal(first.timeline.items.length,2);
    const second=await read('/api/clients/1/360?limit=2&before='+first.timeline.next_before);
    assert.ok(!second.timeline.items.some(m=>first.timeline.items.some(n=>n.id===m.id)));
    const whatsapp=await read('/api/clients/1/360?channel=whatsapp');assert.ok(whatsapp.timeline.items.length===3&&whatsapp.timeline.items.every(m=>m.channel==='whatsapp'));
    assert.equal((await fetch(base+'/api/clients/99/360')).status,404);
});
test('existing business memory search returns ranked synthetic citations and real source excerpts',async()=>{
    const r=await post('/api/memory/search',{question:'delivery quotation'});assert.equal(r.status,200);
    const result=await r.json();assert.equal(result.synthetic,true);assert.equal(result.mode,'evidence-only');assert.ok(result.sources.length);
    const source=await read(result.sources[0].sourceUrl);assert.equal(source.citation,result.sources[0].citation);assert.ok(source.text.includes(result.sources[0].excerpt));
    const noMatch=await (await post('/api/memory/search',{question:'unicornstarfield'})).json();assert.equal(noMatch.sources.length,0);
    const date=await (await post('/api/memory/search',{question:'delivery',from:'2020-01-01',to:'2020-01-02'})).json();assert.equal(date.sources.length,0);
});
test('uses actual rule-based action extraction; no followup for answered thread',async()=>{
    const result=await read('/api/action-signals');assert.equal(result.synthetic,true);assert.ok(result.commitments.some(c=>c.sourceMessageId==='102'));assert.ok(result.followups.some(c=>c.sourceMessageId==='202'));assert.ok(!result.followups.some(c=>c.sourceMessageId==='101'));
});
test('rejects nonloopback host, cross-origin POST, unknown routes and live AI',async()=>{
    const hostStatus=await new Promise((resolve,reject)=>{require('node:http').get(base+'/api/summary',{headers:{Host:'malicious.example'}},r=>{r.resume();resolve(r.statusCode)}).on('error',reject)});
    assert.equal(hostStatus,403);
    assert.equal((await post('/api/memory/search',{question:'delivery'},'https://malicious.example')).status,403);
    assert.equal((await post('/api/memory/answer',{consent:true})).status,503);
    assert.equal((await read('/api/memory/capabilities')).privateAnswerConfigured,false);
    assert.equal((await fetch(base+'/connect')).status,404);
    assert.equal((await fetch(base+'/api/gmail/status')).status,404);
});
test('fixture adapter fails closed for wrong workspace and unknown query',async()=>{
    const pool=fixturePool(makeFixtures(NOW));
    await assert.rejects(pool.query('unknown',[WS.id]),/Unexpected fixture query/);
    await assert.rejects(searchMemory(pool,{...WS,id:'00000000-0000-4000-8000-000000000000'},{question:'delivery'}),/Workspace context/);
});

test('integrated demo has working sales and local knowledge pages',async()=>{const sales=await read('/api/opportunity-signals');assert.equal(sales.synthetic,true);assert.ok(sales.inboundScanned>0);assert.equal((await fetch(base+'/opportunities')).status,200);const r=await fetch(base+'/knowledge.html');assert.equal(r.status,200);assert.match(await r.text(),/SYNTHETIC INVESTOR DEMO/);assert.equal((await fetch(base+'/knowledge-search.js')).status,200);});
