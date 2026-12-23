'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {extractOpportunity,loadOpportunitySignals,OPPORTUNITIES_SQL}=require('../src/services/opportunitySignals');
const {renderOpportunityPage,mountOpportunitySignals}=require('../src/routes/opportunitySignals');
const ws={id:'a1a1a1a1-1111-1111-1111-a1a1a1a1a1a1',role:'owner'};
const msg={id:'1',client_id:'4',client_name:'Acme',channel:'gmail',direction:'inbound',subject:'Procurement',message_ts:'2026-12-20T00:00:00Z',raw_text:'Please share a quotation for the product.'};
test('detects explicit requests with rule and evidence, not a deal or predicted revenue',()=>{
    const q=extractOpportunity(msg);
    assert.equal(q.category,'quotation');
    assert.equal(q.sourceMessageId,'1');
    assert.equal(q.evidence,msg.raw_text);
    assert.match(q.rule,/quotation/);
    assert.equal('revenue' in q,false);
    assert.equal(extractOpportunity({...msg,raw_text:'We would like to place a purchase order.'}).category,'order');
    assert.equal(extractOpportunity({...msg,channel:'zoho'}).category,'quotation');
    assert.equal(extractOpportunity({...msg,channel:'whatsapp',raw_text:'Could you arrange a demo next week?'}).category,'evaluation');
});
test('excludes arbitrary mentions, negated and quoted text, unlinked and outbound messages',()=>{
    for(const row of [
        {...msg,raw_text:'We already received the quotation.'},
        {...msg,raw_text:'Please do not send another quotation.'},
        {...msg,raw_text:'Thank you.\n> Please share a quote.'},
        {...msg,raw_text:'Thanks.\nOn Monday Alex wrote:\nPlease send a quote.'},
        {...msg,raw_text:'We no longer want to order.'},
        {...msg,direction:'outbound'},{...msg,client_id:null},{...msg,channel:'other'}
    ])assert.equal(extractOpportunity(row),null);
});
test('counts unique matched messages and linked customers, with limited scan and display',async()=>{
    let call;
    const rows=[msg,msg,{...msg,id:'2',raw_text:'Please send a sample.'},{...msg,id:'3',client_id:'5',raw_text:'We intend to buy next month.'},{...msg,id:'4',raw_text:'Thanks'}];
    const pool={currentWorkspace:()=>ws,query:async(sql,params)=>{call={sql,params};return {rows}}};
    const data=await loadOpportunitySignals(pool,ws,new Date('2026-12-22T00:00:00Z'));
    assert.equal(call.sql,OPPORTUNITIES_SQL);
    assert.match(call.sql,/m.organization_id=\$1/);
    assert.match(call.sql,/c.organization_id=m.organization_id/);
    assert.equal(call.params[0],ws.id);
    assert.equal(call.params[1].toISOString(),'2026-11-22T00:00:00.000Z');
    assert.equal(call.params[3],500);
    assert.equal(data.inboundScanned,5);
    assert.equal(data.matchedMessages,3);
    assert.equal(data.distinctCustomers,2);
    assert.deepEqual(data.byCategory.map(c=>c.count),[1,1,1]);
    assert.equal(data.signals.length,3);
});
test('display cap does not undercount total matched messages',async()=>{
    const pool={currentWorkspace:()=>ws,query:async()=>({rows:Array.from({length:35},(_,i)=>({...msg,id:String(i)}))})};
    const data=await loadOpportunitySignals(pool,ws);
    assert.equal(data.matchedMessages,35);
    assert.equal(data.signals.length,30);
});
test('scope fails closed and prevents querying',async()=>{
    let queries=0;
    const pool={currentWorkspace:()=>({...ws,id:'other'}),query:async()=>{queries++}};
    await assert.rejects(loadOpportunitySignals(pool,ws),{code:'FORBIDDEN'});
    await assert.rejects(loadOpportunitySignals(pool,{...ws,role:'employee'}),{code:'FORBIDDEN'});
    assert.equal(queries,0);
});
test('renders safe escaped proof and customer navigation',()=>{
    const signal={...extractOpportunity(msg),clientName:'<img src=x onerror=x>',subject:'<script>alert(1)</script>',evidence:'<svg onload=x>',clientId:'1&x=y'};
    const page=renderOpportunityPage({matchedMessages:1,distinctCustomers:1,inboundScanned:1,byCategory:[{key:'quotation',label:'Quote',count:1}],signals:[signal],limitations:['Evidence only'],asOf:'2026-12-22T00:00:00Z'});
    assert.doesNotMatch(page,/<(?:script|img|svg)[ >]/i);
    assert.match(page,/\/customer.html\?id=1%26x%3Dy/);
    assert.match(page,/Source message #1/);
});
test('both routes require workspace administrator role',async()=>{
    const routes={};
    mountOpportunitySignals({get:(path,handler)=>routes[path]=handler},{});
    for(const path of ['/api/opportunity-signals','/opportunities']){
        const res={status(n){this.code=n;return this},json(){return this}};
        await routes[path]({workspace:{...ws,role:'manager'}},res);
        assert.equal(res.code,403);
    }
});
