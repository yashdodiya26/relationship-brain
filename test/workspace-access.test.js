'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {canUseTenantRole,requireTenantRole,selectTenantMembership}=require('../src/security/workspaceAccess');
const id='ab123456-1234-1234-1234-123456789abc';
test('preserves owner and admin while preserving local legacy owner',()=>{
 for(const workspace of [{id,role:'owner'},{id,role:'admin',legacy:false},{id,role:'owner',legacy:true}]) {
   assert.equal(canUseTenantRole(workspace),true);
   assert.equal(requireTenantRole(workspace),workspace);
 }
});
test('denies manager, employee, missing role and unknown roles before tenant access',()=>{
 for(const role of ['manager','employee','staff','superuser','OWNER','',undefined]){
   assert.equal(canUseTenantRole({id,role}),false);
   assert.throws(()=>requireTenantRole({id,role}),{code:'WORKSPACE_ACCESS_DENIED'});
 }
});
test('fails closed for malformed organization, spoofed legacy admin or staff',()=>{
 for(const workspace of [null,{role:'owner'},{id:'injected',role:'owner'},{id,role:'admin',legacy:true},{id,role:'employee',legacy:true}]){
   assert.equal(canUseTenantRole(workspace),false);
 }
});
test('selects exactly one verified owner or admin membership only',()=>{
 assert.deepEqual(selectTenantMembership([{id,role:'admin',name:'Demo'}]),{id,role:'admin',name:'Demo',legacy:false});
 assert.equal(selectTenantMembership([{id,role:'employee'}]),null);
 assert.equal(selectTenantMembership([{id,role:'manager'}]),null);
 assert.equal(selectTenantMembership([]),null);
 assert.equal(selectTenantMembership([{id,role:'owner'},{id,role:'admin'}]),null);
});
