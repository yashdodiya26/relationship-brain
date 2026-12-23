'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {state,createController}=require('../src/dashboard/public/connector-overview');
function fixture(){
    const elements={};
    const doc={getElementById:id=>elements[id]??(elements[id]={textContent:'',href:'',classes:new Set(['hidden']),classList:{add(c){elements[id].classes.add(c)},remove(c){elements[id].classes.delete(c)},toggle(c,value){if(value)elements[id].classes.add(c);else elements[id].classes.delete(c)}}})};
    return {doc,elements};
}
test('displays connection reality, no quick action when unconfigured or unavailable',()=>{
    assert.equal(state([],false).quick,false);
    assert.equal(state(null).quick,false);
    assert.equal(state([],true).quick,true);
    assert.match(state([{status:'active'}]).text,/first import pending/);
    assert.match(state([{status:'active',last_sync_at:'2026-12-01'}]).text,/1 connected mailbox/);
    assert.match(state([{status:'active',busy:true}]).text,/Syncing/);
    assert.match(state([{status:'active',sync_error:'err'}]).text,/Needs attention/);
    assert.match(state([{status:'needs_reconnect'}]).text,/Needs attention/);
});
test('shows quick connect only from authenticated Zoho configured status, no secret fields',async()=>{
    const {doc,elements}=fixture(),calls=[];
    const control=createController(doc,async p=>{calls.push(p);return {ok:true,json:async()=>p.includes('zoho')?{configured:true,accounts:[]}:[]}});
    await control.refresh('employee');assert.equal(calls.length,0);
    await control.refresh('owner');assert.equal(calls.length,2);
    assert.equal(elements['connector-zoho-quick'].classes.has('hidden'),false);
    assert.equal(elements['connector-zoho-action'].classes.has('hidden'),true);
    assert.equal(elements['connector-gmail-action'].href,'/connect/google');
    control.hide();assert.equal(elements['overview-connectors'].classes.has('hidden'),true);
});
test('unavailable API fails closed and refresh is throttled',async()=>{
    const {doc,elements}=fixture();let count=0,time=0;
    const control=createController(doc,async()=>{count++;return {ok:false};},()=>time);
    await control.refresh('admin');assert.equal(count,2);
    assert.equal(elements['connector-zoho-quick'].classes.has('hidden'),true);
    await control.refresh('admin');assert.equal(count,2);
    time=60001;await control.refresh('admin');assert.equal(count,4);
});

test('shows confirmed sync time and partial first-import status without implying full history',()=>{
    assert.match(state([{status:'active',last_sync_at:'2026-12-21T06:00:00Z'}]).text,/Last sync:.*IST/);
    assert.match(state([{status:'active',last_sync_at:'2026-12-21T06:00:00Z'},{status:'active'}]).text,/1 first import pending/);
    assert.match(state([{status:'active',last_sync_at:'not-a-date'}]).text,/first import pending/);
    const multiple=state([{status:'active',last_sync_at:'2026-12-21T06:00:00Z'},{status:'active',last_sync_at:'2026-12-22T06:00:00Z'}]);
    assert.match(multiple.text,/Oldest last sync:.*21 Dec/);
});


test('two separate regional clients link to settings while shared client and one configured region use quick connect',async()=>{
 for(const [regions,autoConnect,quick] of [[['IN','US'],false,false],[['IN','US'],true,true],[['US'],false,true],[['US','US'],true,false],[['unsafe'],true,false]]){
   const {doc,elements}=fixture();
   const control=createController(doc,async p=>({ok:true,json:async()=>p.includes('zoho')?{configured:true,accounts:[],regions,autoConnect}:[]}));
   await control.refresh('owner');
   assert.equal(elements['connector-zoho-quick'].classes.has('hidden'),!quick);
   assert.equal(elements['connector-zoho-action'].classes.has('hidden'),quick);
   assert.equal(elements['connector-zoho-action'].href,'/connect');
 }
});
test('active account in an unconfigured data center needs attention',async()=>{
 const {doc,elements}=fixture();
 const control=createController(doc,async p=>({ok:true,json:async()=>p.includes('zoho')?{configured:true,accounts:[{status:'active',dc:'US',last_sync_at:'2026-12-22T06:00:00Z'}],regions:['IN'],autoConnect:false}:[]}));
 await control.refresh('owner');
 assert.match(elements['connector-zoho-status'].textContent,/Needs attention/);
 assert.equal(elements['connector-zoho-quick'].classes.has('hidden'),true);
});
