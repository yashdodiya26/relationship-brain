'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateSearch,searchMemory,canRead,MemoryInputError,SEARCH_SQL,SOURCE_SQL}=require('../src/services/businessMemory');
const {mountBusinessMemory}=require('../src/routes/businessMemory');
const ws={id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',role:'owner'};
test('arbitrary date range and ranked keyword extraction',()=>{
    assert.deepEqual(validateSearch({question:'Show delivery quotation delivery',from:'2020-01-01',to:'2020-02-29'}).terms,['delivery','quotation']);
    assert.equal(validateSearch({question:'show all',customerId:'7'}).customerId,7);
    assert.equal(validateSearch({question:'delivery',channel:'gmail'}).channel,'gmail');
    assert.equal(validateSearch({question:'delivery',channel:''}).channel,null);
    assert.equal(validateSearch({question:'delivery',channel:'zoho'}).channel,'zoho');
});
test('rejects invalid dates, invalid IDs and vacuous search',()=>{
    for(const body of [{question:'abc',from:'2021-02-29'},{question:'abc',from:'2024-01-02',to:'2024-01-01'},{question:'abc',customerId:'oops'},{question:'abc',customerId:'1.0'},{question:'abc',channel:'sms'},{question:'show all'},{question:'x'.repeat(501)}])assert.throws(()=>validateSearch(body),MemoryInputError);
});
test('requires matching workspace and owner/admin',()=>{
    assert.equal(canRead(ws,ws),true);
    assert.equal(canRead(ws,null),false);
    assert.equal(canRead(ws,{...ws,id:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'}),false);
    assert.equal(canRead({...ws,role:'employee'},{...ws,role:'employee'}),false);
});
test('retrieves only in tenant context, parameterizes query, returns stored citation',async()=>{
    let call;
    const pool={currentWorkspace:()=>ws,query:async(sql,params)=>{call={sql,params};return {rows:[{id:42,score:1,channel:'gmail',excerpt:'Delivery next week'}]}}};
    const result=await searchMemory(pool,ws,{question:"delivery ' OR 1=1 --",channel:'gmail',customerId:7});
    assert.equal(call.params[0],ws.id);
    assert.deepEqual(call.params.slice(4),[7,'gmail']);
    assert.ok(SEARCH_SQL.includes('m.channel=$6'));
    assert.equal(call.sql,SEARCH_SQL);
    assert.ok(!call.sql.includes("delivery ' OR"));
    assert.equal(result.mode,'evidence-only');
    assert.equal(result.sources[0].citation,'M42');
    assert.equal(result.sources[0].excerpt,'Delivery next week');
    assert.ok(SEARCH_SQL.includes('m.organization_id=$1::uuid'));
    assert.ok(SOURCE_SQL.includes('m.organization_id=$1::uuid'));
});
test('tenant context absent never queries pool',async()=>{
    let queried=false;
    await assert.rejects(searchMemory({currentWorkspace:()=>null,query:()=>{queried=true}},ws,{question:'delivery'}),/Workspace context/);
    assert.equal(queried,false);
});
test('feature gate denies disabled and employee access before queries',()=>{
    const settings=process.env.BUSINESS_MEMORY_ENABLED;
    const routes={};
    const app={get:(path,...handlers)=>routes[path]=handlers,post:(path,...handlers)=>routes[path]=handlers};
    mountBusinessMemory(app,{currentWorkspace:()=>ws});
    const gate=routes['/api/memory/search'][0];let code;
    const res={status:v=>{code=v;return res},json:()=>{}};
    try{
        delete process.env.BUSINESS_MEMORY_ENABLED;
        gate({workspace:ws},res,()=>assert.fail());assert.equal(code,404);
        process.env.BUSINESS_MEMORY_ENABLED='true';
        gate({workspace:{...ws,role:'employee'}},res,()=>assert.fail());assert.equal(code,403);
    }finally{if(settings===undefined)delete process.env.BUSINESS_MEMORY_ENABLED;else process.env.BUSINESS_MEMORY_ENABLED=settings}
});
