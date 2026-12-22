'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {allowedWorkspace,extractCandidate,loadActionSignals,visibleText,COMMITMENTS_SQL,FOLLOWUPS_SQL}=require('../src/services/actionSignals');
const {mountActionSignals,renderPage}=require('../src/routes/actionSignals');
const ws={id:'a1a1a1a1-1111-1111-1111-a1a1a1a1a1a1',role:'owner'};
const sent={id:'101',client_id:'8',client_name:'Acme',channel:'gmail',direction:'outbound',subject:'Requested quotation',message_ts:'2026-12-19T08:00:00Z',raw_text:'Hello,\nWe will send your quote by Friday.'};
test('extracts explicit outbound promise, with evidence and original message ID',()=>{
    const result=extractCandidate(sent);
    assert.equal(result.sourceMessageId,'101');
    assert.equal(result.action,'send');
    assert.equal(result.evidence,'We will send your quote by Friday');
    assert.equal(result.status,'unreviewed_candidate');
    assert.equal('dueDate' in result,false);
});
test('handles outbound WhatsApp contractions and legacy outgoing direction',()=>{
    const row={...sent,channel:'whatsapp',direction:'outgoing',raw_text:"I'll follow up tomorrow"};
    assert.equal(extractCandidate(row).action,'follow up');
});
test('does not classify inbound promises, negation or quoted history',()=>{
    for(const row of [
        {...sent,direction:'inbound'},
        {...sent,raw_text:'We will not send a quotation.'},
        {...sent,raw_text:'Thanks for your email.\n> We will send tomorrow.'},
        {...sent,raw_text:'Thanks.\nOn Tue someone wrote:\nWe will send tomorrow.'},
        {...sent,raw_text:'Please send me the details.'},
        {...sent,raw_text:'We sent the quote.'}
    ]) assert.equal(extractCandidate(row),null);
    assert.equal(visibleText('OK\n-----Original Message-----\nWe will send tomorrow.'),'OK');
});
test('scope denies unauthorized roles, missing/invalid IDs and mismatched request context before queries',async()=>{
    assert.equal(allowedWorkspace(ws),true);
    assert.equal(allowedWorkspace({...ws,role:'manager'}),false);
    assert.equal(allowedWorkspace({...ws,id:'bad'}),false);
    let queries=0;
    const pool={currentWorkspace:()=>({...ws,id:'bbbbbbbb-1111-1111-1111-bbbbbbbbbbbb'}),query:async()=>{queries++}};
    await assert.rejects(loadActionSignals(pool,ws),{code:'FORBIDDEN'});
    await assert.rejects(loadActionSignals(pool,{...ws,role:'employee'}),{code:'FORBIDDEN'});
    assert.equal(queries,0);
});
test('bounds queries, supplies tenant ID, excludes unknown followup directions, returns factual source evidence',async()=>{
    const calls=[];
    const latest={id:'99',client_id:'4',client_name:'Other',direction:'inbound',subject:'Request',message_ts:'2026-12-17T00:00:00Z',excerpt:'Can you send a price?'};
    const pool={currentWorkspace:()=>ws,query:async(sql,params)=>{
        calls.push({sql,params});
        return {rows:sql===COMMITMENTS_SQL?[sent]:[latest,{...latest,id:'98',direction:'?'}]};
    }};
    const signals=await loadActionSignals(pool,ws,new Date('2026-12-22T00:00:00Z'));
    assert.equal(calls.length,2);
    assert.ok(calls.every(({sql,params})=>/organization_id=\$1/.test(sql)&&params[0]===ws.id));
    assert.equal(calls[0].params[3],500);
    assert.equal(calls[1].params[4],30);
    assert.ok(FOLLOWUPS_SQL.indexOf('ORDER BY m.gmail_mailbox_key') < FOLLOWUPS_SQL.indexOf('WHERE l.direction'));
    assert.equal(signals.commitments.length,1);
    assert.equal(signals.followups.length,1);
    assert.equal(signals.followups[0].sourceMessageId,'99');
    assert.equal(signals.followups[0].waitingDays,5);
});
test('escapes all HTML in server-rendered message evidence',()=>{
    const hostile={sourceMessageId:'<script>id</script>',clientName:'<img src=x onerror=x>',timestamp:'2026-12-19T00:00:00Z',subject:'<script>x</script>',evidence:'<svg onload=x>',action:'<a>',channel:'<iframe>'};
    const page=renderPage({lookbackDays:90,waitDays:3,outboundScanned:1,maxOutboundScanned:500,maxResultsPerCategory:30,asOf:'2026-12-22T00:00:00Z',commitments:[hostile],followups:[]});
    assert.doesNotMatch(page,/<(?:script|img|svg|iframe)[ >]/i);
    assert.match(page,/&lt;svg/);
});
test('both registered routes refuse roles without workspace-wide authority',async()=>{
    const handlers={};
    const app={get:(path,handler)=>{handlers[path]=handler}};
    const pool={currentWorkspace:()=>{throw new Error('must not query')}};
    mountActionSignals(app,pool);
    for(const path of ['/api/action-signals','/commitments']){
        const res={statusCode:200,status(code){this.statusCode=code;return this},json(body){this.body=body;return this}};
        await handlers[path]({workspace:{...ws,role:'employee'}},res);
        assert.equal(res.statusCode,403);
    }
});
