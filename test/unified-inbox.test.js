'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseQuery,listInbox,readInboxMessage}=require('../src/services/unifiedInbox');
const workspace={id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner',legacy:false};
const fake=(rows)=>{const calls=[];return {calls,currentWorkspace:()=>workspace,query:async(sql,params)=>{calls.push({sql,params});return {rows:rows.shift()||[]};}}};
test('query rejects invalid channel, cursor, search type, control chars or unbounded limit',()=>{
 assert.deepEqual(parseQuery({channel:'whatsapp',q:' quote ',before:'7',limit:'50'}),{channel:'whatsapp',search:'quote',before:7,limit:50});
 assert.equal(parseQuery({channel:'zoho'}).channel,'zoho');
 for(const query of [{channel:'unknown'},{channel:['gmail']},{before:'1 OR 1=1'},{before:'0'},{q:['a']},{q:'\0'},{q:'x'.repeat(161)},{limit:'51'}])assert.throws(()=>parseQuery(query),{status:400});
});
test('owner/admin only and matching tenant context before SQL',async()=>{
 for(const wrong of [{...workspace,role:'employee'},{...workspace,id:'bbbbbbbb-1234-1234-1234-123456789abc'},{...workspace,role:'admin'},null]){
   const p=fake([]);await assert.rejects(listInbox(p,wrong,{}),{status:403});assert.equal(p.calls.length,0);
 }
 const admin={...workspace,role:'admin'};const p=fake([[]]);p.currentWorkspace=()=>admin;
 assert.deepEqual(await listInbox(p,admin,{}),{items:[],next_before:null});
});
test('list uses bound exact substring filter, scoped joins and stable keyset',async()=>{
 const p=fake([[{id:9}],[{id:8},{id:7},{id:5}]]);
 const out=await listInbox(p,workspace,{channel:'gmail',q:"quote' OR 1=1",before:'9',limit:'2'});
 assert.deepEqual(out,{items:[{id:8},{id:7}],next_before:7});
 for(const c of p.calls){assert.match(c.sql,/m\.organization_id=\$1/);assert.match(c.sql,/c\.organization_id=m\.organization_id/);assert.doesNotMatch(c.sql,/quote' OR/);}
 assert.deepEqual(p.calls[1].params,[workspace.id,'gmail',"quote' OR 1=1",9,3]);
 assert.match(p.calls[1].sql,/a\.organization_id=\$1/);
 assert.match(p.calls[1].sql,/DESC,m\.id DESC LIMIT \$5/);
});
test('invalid or cross-filter cursor fails before list query',async()=>{
 const p=fake([[]]);await assert.rejects(listInbox(p,workspace,{before:'88',channel:'whatsapp'}),{status:400});
 assert.equal(p.calls.length,1);
});
test('detail restricts tenant, channel, avoids HTML/secret fields, returns 404 otherwise',async()=>{
 const p=fake([[{id:10,text:'sample'}],[]]);
 assert.deepEqual(await readInboxMessage(p,workspace,'10'),{id:10,text:'sample'});
 assert.deepEqual(p.calls[0].params,[workspace.id,10]);
 assert.match(p.calls[0].sql,/m\.organization_id=\$1 AND m\.id=\$2/);
 assert.match(p.calls[0].sql,/LEFT\(m\.raw_text,20000\)/);
 assert.doesNotMatch(p.calls[0].sql,/html_body|refresh_token|gmail_metadata/);
 await assert.rejects(readInboxMessage(p,workspace,'11'),{status:404});
 await assert.rejects(readInboxMessage(p,workspace,'x'),{status:400});
});
