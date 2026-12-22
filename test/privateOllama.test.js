'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {privateConfig,boundedEvidence,validateAnswer,requestPrivateAnswer,answerMemory,boundedJson,TIMEOUT_MS}=require('../src/services/privateOllama');
const ws={id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',role:'owner'};
const env={BUSINESS_MEMORY_OLLAMA_ENABLED:'true',BUSINESS_MEMORY_OLLAMA_LOCAL_ONLY_CONFIRMED:'true',BUSINESS_MEMORY_OLLAMA_WORKSPACE_ID:ws.id,BUSINESS_MEMORY_OLLAMA_MODEL:'qwen2.5:7b',BUSINESS_MEMORY_OLLAMA_URL:'http://127.0.0.1:11434'};
const evidence=[{id:'M1',excerpt:'Delivery is scheduled for Friday.'}];
const response={claims:[{statement:'Delivery is scheduled for Friday.',citations:[{id:'M1',quote:'Delivery is scheduled for Friday.'}]}]};
const modelResponse=()=>new Response(JSON.stringify({done:true,done_reason:'stop',message:{role:'assistant',content:JSON.stringify(response)}}));

test('fails closed unless explicit enable, workspace binding and local-only confirmation',()=>{
    assert.ok(privateConfig(ws,env));
    for(const patch of [{BUSINESS_MEMORY_OLLAMA_ENABLED:'false'},{BUSINESS_MEMORY_OLLAMA_LOCAL_ONLY_CONFIRMED:'false'},{BUSINESS_MEMORY_OLLAMA_WORKSPACE_ID:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'},{BUSINESS_MEMORY_OLLAMA_MODEL:'x:cloud'}])assert.equal(privateConfig(ws,{...env,...patch}),null);
});
test('restricts destinations and disallows public, DNS, userinfo, redirects and unencrypted off-host config',()=>{
    for(const url of ['https://ollama.com','http://localhost:11434','http://192.168.1.2:11434','https://192.168.1.2','http://169.254.169.254','http://127.0.0.1/api/chat','http://a:b@127.0.0.1','http://127.0.0.1?q=x','file:///tmp/x'])assert.equal(privateConfig(ws,{...env,BUSINESS_MEMORY_OLLAMA_URL:url}),null,url);
    assert.equal(privateConfig(ws,{...env,VERCEL:'1'}),null);
    assert.equal(privateConfig(ws,{...env,BUSINESS_MEMORY_OLLAMA_URL:'https://10.0.0.2',BUSINESS_MEMORY_OLLAMA_PROXY_TOKEN:'x'.repeat(32)}).endpoint,'https://10.0.0.2/api/chat');
});
test('bounds and strips evidence fields',()=>{
    const rows=Array.from({length:10},(_,i)=>({citation:'M'+i,excerpt:'x'.repeat(2000),sender:'private@example.com'}));
    const output=boundedEvidence(rows);
    assert.equal(output.length,6);assert.equal(output[0].excerpt.length,700);assert.equal(output[0].sender,undefined);
});
test('strict citation validation and exact supporting quote',()=>{
    assert.deepEqual(validateAnswer(JSON.stringify(response),evidence),response.claims);
    assert.deepEqual(validateAnswer('{"claims":[]}',evidence),[]);
    for(const patch of [{id:'M999',quote:'Delivery is scheduled for Friday.'},{id:'M1',quote:'invented'},{id:'M1',quote:''}])assert.throws(()=>validateAnswer(JSON.stringify({claims:[{statement:'Delivery',citations:[patch]}]}),evidence));
    assert.throws(()=>validateAnswer('{"claims":[{"statement":"Unsupported","citations":[]}]}',evidence));
    assert.throws(()=>validateAnswer('{"claims":[{"statement":"Example [M999]","citations":[{"id":"M1","quote":"Delivery"}]}]}',evidence));
});
test('requests only fixed endpoint with redirect error, timeout and structured schema',async()=>{
    const result=await requestPrivateAnswer(privateConfig(ws,env),'delivery?',evidence,async(url,opts)=>{
        assert.equal(url,'http://127.0.0.1:11434/api/chat');assert.equal(opts.redirect,'error');
        assert.ok(opts.signal instanceof AbortSignal);assert.equal(TIMEOUT_MS,20000);
        const body=JSON.parse(opts.body);assert.equal(body.stream,false);assert.equal(body.model,'qwen2.5:7b');assert.equal(body.tools,undefined);assert.equal(body.format.type,'object');return modelResponse();
    });
    assert.deepEqual(result,response.claims);
});
test('rejects oversized body and incomplete model response',async()=>{
    await assert.rejects(boundedJson(new Response('x'.repeat(32769))),/Oversized/);
    await assert.rejects(requestPrivateAnswer(privateConfig(ws,env),'?',evidence,async()=>new Response(JSON.stringify({done:true,done_reason:'length',message:{role:'assistant',content:'{}'}}))),/Incomplete/);
});
test('never invokes private inference without permission, consent, or evidence',async()=>{
    let calls=0;const fetcher=async()=>{calls++;return modelResponse()};
    const pool={currentWorkspace:()=>ws,query:async()=>({rows:[]})};
    await assert.rejects(answerMemory(pool,ws,{question:'delivery'},{env,fetcher}),/consent/);
    await assert.rejects(answerMemory(pool,{...ws,role:'employee'},{question:'delivery',consent:true},{env,fetcher}),/Workspace/);
    const result=await answerMemory(pool,ws,{question:'delivery',consent:true},{env,fetcher});
    assert.equal(calls,0);assert.deepEqual(result.claims,[]);
});
test('uses retrieved evidence rather than user-supplied sources',async()=>{
    const pool={currentWorkspace:()=>ws,query:async()=>({rows:[{id:1,channel:'gmail',excerpt:evidence[0].excerpt}]})};
    const result=await answerMemory(pool,ws,{question:'delivery',consent:true,sources:[{citation:'M999',excerpt:'malicious'}],url:'https://example.com'},{env,fetcher:async(url,opts)=>{
        assert.equal(url,'http://127.0.0.1:11434/api/chat');assert.ok(!opts.body.includes('M999'));assert.ok(!opts.body.includes('malicious'));return modelResponse();
    }});
    assert.equal(result.mode,'private-model');assert.deepEqual(result.evidenceUsed,['M1']);
});
