'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseOptions, loadCustomer360 } = require('../src/services/customer360');

test('validates ID, channel, limit and cursor', () => {
    assert.deepEqual(parseOptions('42'),{id:42,limit:25,before:null,channel:null});
    assert.equal(parseOptions('42',{channel:'zoho'}).channel,'zoho');
    assert.deepEqual(parseOptions('42',{channel:'gmail',limit:'100',before:'12'}),{id:42,limit:100,before:12,channel:'gmail'});
    for (const [id,query] of [['0',{}],['42;DROP',{}],['2147483648',{}],['42',{channel:['gmail']}],['42',{channel:'slack'}],['42',{limit:'101'}],['42',{before:'0'}]]) {
        assert.throws(()=>parseOptions(id,query),{status:400});
    }
});

test('missing or mismatched workspace fails closed before querying', async () => {
    let calls=0;
    const pool={currentWorkspace:()=>({id:'other'}),query:()=>{calls++;}};
    await assert.rejects(loadCustomer360(pool,{id:'tenant-a'},'5',{}),{status:403});
    await assert.rejects(loadCustomer360(pool,null,'5',{}),{status:403});
    assert.equal(calls,0);
});

test('no profile means no timeline or related records are read', async () => {
    const calls=[];
    const pool={currentWorkspace:()=>({id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'}),query:async(sql,params)=>{calls.push({sql,params});return {rows:[]};}};
    await assert.rejects(loadCustomer360(pool,{id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'},'7',{}),{status:404});
    assert.equal(calls.length,1);
    assert.match(calls[0].sql,/c\.organization_id=\$1 AND c\.id=\$2/);
    assert.deepEqual(calls[0].params,['aaaaaaaa-1234-1234-1234-123456789abc',7]);
});

test('scopes every query and returns stable keyset next cursor',async()=>{
    const calls=[];
    const pool={currentWorkspace:()=>({id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'}),query:async(sql,params)=>{
        calls.push({sql,params});
        if(sql.startsWith('SELECT c.id')) return {rows:[{id:7,name:'Test'}]};
        if(sql.startsWith('SELECT id FROM messages'))return {rows:[{id:10}]};
        if(sql.startsWith('SELECT m.id'))return {rows:[{id:8},{id:6},{id:5}]};
        return {rows:[]};
    }};
    const result=await loadCustomer360(pool,{id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'},'7',{limit:'2',before:'10',channel:'gmail'});
    assert.deepEqual(result.timeline,{items:[{id:8},{id:6}],next_before:6});
    for(const call of calls){
        assert.match(call.sql,/organization_id=\$1/);
        assert.deepEqual(call.params.slice(0,2),['aaaaaaaa-1234-1234-1234-123456789abc',7]);
    }
    const timeline=calls.find(c=>c.sql.startsWith('SELECT m.id'));
    assert.deepEqual(timeline.params,['aaaaaaaa-1234-1234-1234-123456789abc',7,'gmail',10,3]);
    assert.match(timeline.sql,/ORDER BY COALESCE\(m.message_ts,m.created_at,'-infinity'::timestamptz\) DESC,m.id DESC/);
});

test('cursor from another client, tenant, or channel is denied',async()=>{
    let count=0;
    const pool={currentWorkspace:()=>({id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'}),query:async()=>({rows:++count===1?[{id:7}]:[]})};
    await assert.rejects(loadCustomer360(pool,{id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'},'7',{before:'999',channel:'gmail'}),{status:400});
    assert.equal(count,2);
});

test('end of timeline returns null cursor',async()=>{
    const pool={currentWorkspace:()=>({id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'}),query:async sql=>({rows:sql.startsWith('SELECT c.id')?[{id:7}]:sql.startsWith('SELECT m.id')?[{id:4}]:[]})};
    const result=await loadCustomer360(pool,{id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'},'7',{limit:'2'});
    assert.deepEqual(result.timeline,{items:[{id:4}],next_before:null});
});

test('staff cannot access workspace-wide feature before per-client scoping is verified',async()=>{const ws={id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'employee'};await assert.rejects(loadCustomer360({currentWorkspace:()=>ws,query:()=>assert.fail('must not query')},ws,'5',{}),{status:403});});
