'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {loadWorkflowPreview,buildWorkflowPreview}=require('../src/services/workflowPreview');
const {mountWorkflowPreview,renderWorkflowPage}=require('../src/routes/workflowPreview');
const {COMMITMENTS_SQL,FOLLOWUPS_SQL}=require('../src/services/actionSignals');
const {OPPORTUNITIES_SQL}=require('../src/services/opportunitySignals');
const ws={id:'a1a1a1a1-1111-1111-1111-a1a1a1a1a1a1',role:'owner'};
const now=new Date('2026-12-22T00:00:00Z');
const row={sourceMessageId:'10',clientId:'4',clientName:'Acme',channel:'gmail',subject:'Pricing',timestamp:'2026-12-18T00:00:00Z',evidence:'Please send a quotation'};
const actions={lookbackDays:90,outboundScanned:1,followups:[row,row],commitments:[{...row,sourceMessageId:'20'}]};
const opportunities={windowDays:30,inboundScanned:1,signals:[row]};
test('groups duplicate source message signals, counts rule matches separately and sorts deterministically',()=>{
    const data=buildWorkflowPreview(actions,opportunities,now);
    assert.equal(data.mode,'read_only_preview');
    assert.equal(data.uniqueSourceMessages,2);
    assert.equal(data.ruleMatches,3);
    assert.deepEqual(data.rules.map(r=>r.previewCount),[1,1,1]);
    assert.equal(data.notifications[0].sourceMessageId,'10');
    assert.deepEqual(data.notifications[0].matches.map(m=>m.ruleId),['followup_review','sales_review']);
    assert.equal(data.notifications[0].state,'review_suggestion');
    assert.equal('approved' in data.notifications[0],false);
});
test('applies per-rule preview cap without claiming total organization coverage',()=>{
    const many=Array.from({length:40},(_,i)=>({...row,sourceMessageId:String(i)}));
    const data=buildWorkflowPreview({...actions,followups:many,commitments:[]},{...opportunities,signals:[]},now);
    assert.equal(data.uniqueSourceMessages,30);
    assert.equal(data.ruleMatches,30);
    assert.match(data.limitations.join(' '),/first 30 surfaced/);
});
test('empty real data renders zero matches rather than fake notifications',()=>{
    const data=buildWorkflowPreview({...actions,followups:[],commitments:[]},{...opportunities,signals:[]},now);
    assert.equal(data.ruleMatches,0);
    assert.equal(data.uniqueSourceMessages,0);
    assert.match(renderWorkflowPage(data),/No matching source messages/);
});
test('derives notifications via three existing tenant-scoped read-only queries',async()=>{
    const calls=[];
    const input={id:'10',client_id:'4',client_name:'Acme',channel:'gmail',direction:'inbound',subject:'Quote',message_ts:'2026-12-18T00:00:00Z',raw_text:'Please send a quotation.',excerpt:'Please send a quotation.'};
    const pool={currentWorkspace:()=>ws,query:async(sql,params)=>{
        calls.push({sql,params});
        if(sql===COMMITMENTS_SQL)return {rows:[]};
        if(sql===FOLLOWUPS_SQL||sql===OPPORTUNITIES_SQL)return {rows:[input]};
        throw Error('Unexpected query');
    }};
    const data=await loadWorkflowPreview(pool,ws,now);
    assert.equal(calls.length,3);
    assert.ok(calls.every(c=>c.params[0]===ws.id&&/organization_id=\$1/.test(c.sql)&&!/(\bINSERT\b|\bDELETE\b|\bUPDATE\b)/.test(c.sql)));
    assert.equal(data.uniqueSourceMessages,1);
    assert.equal(data.ruleMatches,2);
});
test('scope fails closed before any data reads for non-admin or wrong request context',async()=>{
    let queries=0;const pool={currentWorkspace:()=>({id:'wrong'}),query:async()=>queries++};
    await assert.rejects(loadWorkflowPreview(pool,ws,now),{code:'FORBIDDEN'});
    await assert.rejects(loadWorkflowPreview(pool,{...ws,role:'manager'},now),{code:'FORBIDDEN'});
    assert.equal(queries,0);
});
test('preview exposes only GET routes and rejects unauthorized callers',async()=>{
    const handlers={};
    const app={get:(p,h)=>handlers[p]=h,post:()=>{throw Error('Preview must be read only')}};
    mountWorkflowPreview(app,{});
    assert.deepEqual(Object.keys(handlers),['/api/workflow-preview','/workflows']);
    for(const h of Object.values(handlers)){
        const res={status(n){this.code=n;return this},json(){return this}};
        await h({workspace:{...ws,role:'employee'}},res);
        assert.equal(res.code,403);
    }
});
test('page escapes hostile source content, shows honest state, and links to valid encoded customer route',()=>{
    const bad={...row,clientName:'<img src=x onerror=x>',subject:'<script>x</script>',clientId:'4&x=y',evidence:'<svg onload=x>'};
    const data=buildWorkflowPreview({...actions,followups:[bad],commitments:[]},{...opportunities,signals:[]},now);
    const page=renderWorkflowPage(data);
    assert.doesNotMatch(page,/<(?:img|script|svg)[ >]/i);
    assert.match(page,/\/customer.html\?id=4%26x%3Dy/);
    assert.match(page,/no automation is running/i);
    assert.match(page,/Human reviews before any action/);
});
