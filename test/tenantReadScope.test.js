'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {hasTenantReadScope}=require('../src/services/tenantReadScope');
const {listInbox}=require('../src/services/unifiedInbox');
const {loadCustomer360}=require('../src/services/customer360');
const {loadActionSignals}=require('../src/services/actionSignals');
const {loadOpportunitySignals}=require('../src/services/opportunitySignals');
const {loadWorkflowPreview}=require('../src/services/workflowPreview');
const ws={id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner',legacy:false};
test('read scope accepts matching authorized identity and denies invalid or mismatched context',()=>{
    assert.equal(hasTenantReadScope({currentWorkspace:()=>ws},ws),true);
    assert.equal(hasTenantReadScope({currentWorkspace:()=>({...ws,legacy:undefined})},ws),true);
    const legacy={...ws,legacy:true};
    assert.equal(hasTenantReadScope({currentWorkspace:()=>legacy},legacy),true);
    for(const current of [undefined,null,{...ws,role:'admin'},{...ws,legacy:true},{...ws,role:'manager'},{...ws,id:'bbbbbbbb-1234-1234-1234-123456789abc'},{...ws,id:'invalid'}]){
        assert.equal(hasTenantReadScope({currentWorkspace:()=>current},ws),false);
    }
    const invalid={...ws,legacy:true,role:'admin'};
    assert.equal(hasTenantReadScope({currentWorkspace:()=>invalid},invalid),false);
    assert.equal(hasTenantReadScope({},ws),false);
});
test('all five readers fail closed before SQL under mismatched role, workspace or legacy context', async()=>{
    const readers=[
        p=>listInbox(p,ws,{}),
        p=>loadCustomer360(p,ws,'1',{}),
        p=>loadActionSignals(p,ws),
        p=>loadOpportunitySignals(p,ws),
        p=>loadWorkflowPreview(p,ws)
    ];
    for(const current of [null,{...ws,role:'admin'},{...ws,legacy:true},{...ws,id:'bbbbbbbb-1234-1234-1234-123456789abc'}]){
        for(const read of readers){
            await assert.rejects(read({currentWorkspace:()=>current,query:()=>assert.fail('must not query')}),e=>e.status===403||e.code==='FORBIDDEN');
        }
    }
});
