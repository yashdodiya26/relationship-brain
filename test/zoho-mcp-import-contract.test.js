'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {REQUIRED_TOOLS,inspectImportCapabilities,matchesReviewedContract,getImportContractStatus}=require('../src/zoho/mcpImportContract');

// Explicit synthetic schema fixtures, NOT actual Zoho runtime input or output
// models. They exercise the gate without any mailbox calls.
const fake=()=>REQUIRED_TOOLS.map(name=>({
    name,inputSchema:{type:'object',properties:{mock:{type:'string'}},required:['mock']},
    outputSchema:{type:'object',properties:{mock:{type:'string'}}}
}));

test('five arbitrary discovered names never establish read capabilities',()=>{
    const status=getImportContractStatus('IN',Array.from({length:5},(_,i)=>({name:'unknown_'+i})));
    assert.deepEqual(status,{ready:false,state:'MISSING_READ_TOOLS',missing:[...REQUIRED_TOOLS]});
});
test('catalogue name-only discovery has no verified schemas',()=>{
    assert.deepEqual(getImportContractStatus('US',REQUIRED_TOOLS.map(name=>({name}))),
        {ready:false,state:'UNVERIFIED_SCHEMAS',missing:[]});
});
test('unknown and write tools are ignored; exact names are mandatory',()=>{
    let tools=fake().concat([{name:'sendEmail'},{name:'deleteEmail'},{name:'listEmailsV2'}]);
    let discovery=inspectImportCapabilities('IN',tools);
    assert.equal(discovery.state,'SCHEMAS_DISCOVERED');
    assert.deepEqual(Object.keys(discovery.schemaFingerprints),[...REQUIRED_TOOLS]);
    assert.equal(getImportContractStatus('IN',tools).ready,false);
    tools=tools.filter(t=>t.name!=='listEmails');
    assert.deepEqual(inspectImportCapabilities('IN',tools).missing,['listEmails']);
});
test('invalid region, duplicates, names, null, or oversized list fail closed',()=>{
    for(const [region,tools] of [
        ['EU',fake()],['IN',fake().concat(fake())],['IN',[{name:'<html>'}]],
        ['IN',null],['IN',Array.from({length:251},(_,i)=>({name:'name'+i}))]
    ])assert.equal(getImportContractStatus(region,tools).state,'INVALID_DISCOVERY');
});
test('invalid, oversized, or over-deep schemas do not return provider data',()=>{
    for(const schema of [null,[],{type:'string'},{type:'object',description:'private'.repeat(10000)},
        JSON.parse('{"type":"object","properties":'+ '[ '.repeat(50)+'null'+']'.repeat(50)+'}')]){
        const tools=fake();tools[0].inputSchema=schema;
        assert.deepEqual(getImportContractStatus('IN',tools),{ready:false,state:'UNVERIFIED_SCHEMAS',missing:[]});
    }
});
test('fingerprints stable over object field order; schema and output drift invalidate approval',()=>{
    const tools=fake();
    const found=inspectImportCapabilities('IN',tools);
    const reviewed={version:'synthetic-v1',responseFixtureVersion:'synthetic-result-v1',schemaFingerprints:found.schemaFingerprints};
    assert.equal(matchesReviewedContract(found,reviewed),true);
    tools[0].inputSchema={required:['mock'],properties:{mock:{type:'string'}},type:'object'};
    assert.deepEqual(inspectImportCapabilities('IN',tools),found);
    tools[0].inputSchema.required=[];
    assert.equal(matchesReviewedContract(inspectImportCapabilities('IN',tools),reviewed),false);
    tools[0]=fake()[0];
    tools[0].outputSchema.properties.mock.type='number';
    assert.equal(matchesReviewedContract(inspectImportCapabilities('IN',tools),reviewed),false);
});
test('absent output schema is distinctly fingerprinted and requires review',()=>{
    const tools=fake(),original=inspectImportCapabilities('US',tools);
    delete tools[0].outputSchema;
    const newDiscovery=inspectImportCapabilities('US',tools);
    assert.equal(newDiscovery.state,'SCHEMAS_DISCOVERED');
    assert.notEqual(newDiscovery.schemaFingerprints[REQUIRED_TOOLS[0]],original.schemaFingerprints[REQUIRED_TOOLS[0]]);
    assert.equal(getImportContractStatus('US',tools).state,'REVIEW_REQUIRED');
});
test('missing fixture review and malformed contract never allow a match',()=>{
    const discovery=inspectImportCapabilities('IN',fake());
    for(const contract of [null,{version:'a',schemaFingerprints:discovery.schemaFingerprints},
        {version:'a',responseFixtureVersion:'b',schemaFingerprints:{}},
        {version:'a',responseFixtureVersion:'b',schemaFingerprints:{...discovery.schemaFingerprints,sendEmail:'0'.repeat(64)}}])
        assert.equal(matchesReviewedContract(discovery,contract),false);
});
test('fully shaped metadata remains disabled for both regions until reviewed contract is added in code',()=>{
    for(const region of ['IN','US']){
        assert.deepEqual(getImportContractStatus(region,fake()),{ready:false,state:'REVIEW_REQUIRED',missing:[]});
    }
});
