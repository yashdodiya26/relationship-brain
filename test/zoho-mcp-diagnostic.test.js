'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {diagnoseImport,encodeDiagnostic,decodeDiagnostic}=require('../src/zoho/mcpDiagnostic');
const {REQUIRED_TOOLS}=require('../src/zoho/mcpImportContract');
const {createResult,readResult}=require('../src/routes/zoho-mcp');
const owner={id:'11111111-1111-1111-1111-111111111111',role:'owner'};
const session='test-session';
const sign=v=>crypto.createHmac('sha256','test-key').update(v).digest('base64url');
const eq=(a,b)=>a===b;
const mockTools=REQUIRED_TOOLS.map(name=>({name,description:'PRIVATE arbitrary provider text',inputSchema:{type:'object',properties:{field:{type:'string',description:'PRIVATE schema text'}}}}));

test('five arbitrary metadata tools are never treated as documented email read tools',()=>{
 const report=diagnoseImport('IN',Array.from({length:5},(_,i)=>({name:'PRIVATE_TOOL_'+i})));
 assert.deepEqual(report,{state:'MISSING_READ_TOOLS',missing:[...REQUIRED_TOOLS],schemaFingerprints:{}});
 assert.deepEqual(decodeDiagnostic(encodeDiagnostic(report)),report);
 assert.doesNotMatch(encodeDiagnostic(report),/PRIVATE/);
});
test('complete known schema metadata never claims import readiness or exposes provider text',()=>{
 const report=diagnoseImport('IN',mockTools);
 assert.equal(report.state,'REVIEW_REQUIRED');
 assert.deepEqual(report.missing,[]);
 assert.equal(Object.keys(report.schemaFingerprints).length,5);
 const encoded=encodeDiagnostic(report);
 assert.ok(encoded.length<400);
 assert.doesNotMatch(encoded,/PRIVATE|field|schema text|description|properties/);
 assert.deepEqual(decodeDiagnostic(encoded),report);
});
test('malformed diagnostic states, masks, unknown names and hashes fail closed',()=>{
 for(const invalid of [
    null,'REVIEW_REQUIRED~0','MISSING_READ_TOOLS~0','MISSING_READ_TOOLS~32',
    'MISSING_READ_TOOLS~01','UNVERIFIED_SCHEMAS~1','MISSING_READ_TOOLS~1~abc',
    'REVIEW_REQUIRED~0~'+Array(5).fill('a'.repeat(64)).join('~')+'~abc',
    'INVALID_DISCOVERY~30','XSS~1'
 ])assert.equal(decodeDiagnostic(invalid),null,invalid);
 assert.equal(encodeDiagnostic({state:'MISSING_READ_TOOLS',missing:['ARBITRARY'],schemaFingerprints:{}}),null);
});
test('diagnostic result signed with exact workspace session expiry and cannot be altered',()=>{
 const now=Date.now(),report=diagnoseImport('IN',mockTools);
 const proof=createResult(owner,session,'verified','IN',5,sign,now,report);
 assert.ok(proof.length<800);
 const read=(value,ws=owner,binding=session,time=now)=>readResult(ws,binding,value,sign,eq,time);
 assert.deepEqual(read(proof),{status:'verified',dc:'IN',toolCount:5,diagnostic:report});
 assert.equal(read(proof.replace('REVIEW_REQUIRED','CONTRACT_MATCHED')),null);
 assert.equal(read(proof,{...owner,role:'admin'}),null);
 assert.equal(read(proof,{...owner,id:'22222222-2222-2222-2222-222222222222'}),null);
 assert.equal(read(proof,owner,'other'),null);
 assert.equal(read(proof,owner,session,now+120001),null);
 assert.equal(createResult(owner,session,'error','IN',null,sign,now,report),null);
});

test('progressive wrappers are recognized without invoking or exposing private provider values',()=>{
 const {WRAPPERS}=require('../src/zoho/mcpProgressiveReview');
 const tools=WRAPPERS.slice(0,5).map(name=>({name,description:'PRIVATE_SECRET',inputSchema:{type:'object',properties:{
   productName:{type:'string',description:'PRIVATE_MAILBOX',default:'PRIVATE_TOKEN',enum:['PRIVATE_VALUE']},
   toolName:{type:'string'},'private-secret@example.com':{type:'string'}
 },required:['productName']}}));
 const report=diagnoseImport('IN',tools);
 assert.equal(report.state,'PROGRESSIVE_REVIEW_REQUIRED');
 assert.equal(report.wrappers.length,5);
 assert.deepEqual(report.wrappers[0].slice(2),[[['productName','string',1],['toolName','string',0]],1]);
 const encoded=encodeDiagnostic(report);
 assert.equal(typeof encoded,'string');
 assert.doesNotMatch(JSON.stringify(report),/PRIVATE|example.com/);
 assert.deepEqual(decodeDiagnostic(encoded),report);
 const now=Date.now(),proof=createResult(owner,session,'verified','IN',5,sign,now,report);
 assert.ok(proof.length<3200);
 assert.deepEqual(readResult(owner,session,proof,sign,eq,now).diagnostic,report);
 assert.equal(readResult(owner,'other',proof,sign,eq,now),null);
 assert.equal(readResult(owner,session,proof+'a',sign,eq,now),null);
 const invalid={...report,wrappers:[[WRAPPERS[0],'a'.repeat(64),[['PRIVATE_FIELD','string',1]],0]]};
 assert.equal(encodeDiagnostic(invalid),null);
});
test('progressive metadata still needs exact read-tool schemas: singular alias recognized without invented fields',()=>{
 const report=diagnoseImport('US',[{name:'ZohoMCP_executeTool'}, {name:'PRIVATE_TOOL'}]);
 assert.deepEqual(report,{state:'PROGRESSIVE_REVIEW_REQUIRED',wrappers:[['ZohoMCP_executeTool','',[],0]]});
 assert.equal(decodeDiagnostic('P~'+Buffer.from(JSON.stringify([['PRIVATE_TOOL','',[],0]])).toString('base64url')),null);
});

test('product review recognizes only exact approved service_name metadata and refuses ambiguous or arbitrary results',()=>{
 const {readProductReview}=require('../src/zoho/mcpProgressiveReview');
 const approved={state:'mail_found',serviceName:'mail'};
 assert.deepEqual(readProductReview({structuredContent:{products:[{service_name:'mail'}]}}),approved);
 for(const input of [{structuredContent:{service_name:'user@private.test'}},{structuredContent:{service_name:'evil-mail'}},
   {content:[{type:'text',text:'mail: private data'}]},{structuredContent:{email:'mail'}},
   {structuredContent:{products:[{service_name:'mail'},{service_name:'ZohoMail'}]}}]){
    const result=readProductReview(input);assert.equal(result.state,'not_confirmed');assert.equal(result.serviceName,null);
 }
 const review=diagnoseImport('IN',[{name:'ZohoMCP_listProducts',inputSchema:{type:'object',properties:{}}}],approved);
 assert.deepEqual(decodeDiagnostic(encodeDiagnostic(review)),review);
 assert.equal(encodeDiagnostic({...review,productReview:{state:'mail_found',serviceName:'private@home.test'}}),null);
 assert.equal(encodeDiagnostic({...review,productReview:{state:'mail_found',serviceName:'mail',secret:'SECRET'}}),null);
});

test('review reports allowlisted nested query field shapes without exposing provider strings',()=>{
 const report=diagnoseImport('IN',[{name:'ZohoMCP_getFeatures',inputSchema:{
   type:'object',properties:{query_params:{type:'object',properties:{
     service_name:{type:'string',enum:['PRIVATE_VALUE']},'private@example.test':{type:'string'}
   },required:['service_name']}},required:['query_params']
 }}]);
 assert.deepEqual(report.wrappers[0].slice(2),[[['query_params','object',1],['query_params.service_name','string',1]],1]);
 assert.doesNotMatch(JSON.stringify(report),/PRIVATE_VALUE|example.test/);
 assert.deepEqual(decodeDiagnostic(encodeDiagnostic(report)),report);
});
