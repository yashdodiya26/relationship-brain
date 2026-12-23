'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {buildArguments,readInbox,storeInbox}=require('../src/zoho/mcpRead');
test('build only fixed IDs and limits from provider schema, refuse unknown required fields',()=>{
 const schema={type:'object',properties:{path_params:{type:'object',properties:{accountId:{type:'string'}},required:['accountId']},query_params:{type:'object',properties:{folderId:{type:'string'},limit:{type:'integer',maximum:10},start:{type:'integer'}}}},required:['path_params']};
 assert.deepEqual(buildArguments(schema,{accountId:'1',folderId:'2',limit:5,start:1,send:true}),{path_params:{accountId:'1'},query_params:{folderId:'2',limit:5,start:1}});
 assert.throws(()=>buildArguments(schema,{folderId:'2'}));
 assert.throws(()=>buildArguments(schema,{accountId:'1',limit:100}));
});
test('read import refuses schema drift before invoking any mailbox operation',async()=>{
 let calls=0;
 await assert.rejects(readInbox({schemas:{},wrapper:{},invoke:async()=>{calls++}}),/Zoho read unavailable/);
 assert.equal(calls,0);
});
test('store uses current admin workspace and scoped deterministic dedupe ID',async()=>{
 let calls=[];const ws={id:'w',role:'owner'},m={accountId:'1',messageId:'2',rawText:'a',sender:'from@example.test',subject:'s',messageTs:'2026-12-23T00:00:00Z'};
 const pool={currentWorkspace:()=>ws,query:async(sql,params)=>{calls.push({sql,params});return {rowCount:1}}};
 assert.equal(await storeInbox(pool,ws,'IN',[m]),1);
 assert.match(calls[0].sql,/ON CONFLICT DO NOTHING/);
 assert.equal(calls[0].params[0],'w');
 assert.equal(calls[0].params[2],'a');
 await storeInbox(pool,ws,'IN',[m]);assert.equal(calls[0].params[1],calls[1].params[1]);
 await assert.rejects(storeInbox(pool,{id:'other',role:'owner'},'IN',[m]));
 await assert.rejects(storeInbox(pool,ws,'US',[m]));
});
test('response trace never includes email addresses, subject contents, account ids or body',()=>{
 const trace=require('../src/zoho/mcpRead').responseShape({structuredContent:{data:[{accountId:'1234567890',emailAddress:'private@example.test',subject:'SECRET_SUBJECT',content:'SECRET_BODY'}]}});
 assert.ok(trace.fields.includes('accountId:string'));
 assert.doesNotMatch(JSON.stringify(trace),/1234567890|private@example|SECRET/);
});
