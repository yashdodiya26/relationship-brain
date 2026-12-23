'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {regions,CLIENT_ID,REDIRECT_URI,SCOPE,createAuthorizationUrl,exchangeCode,discoverTools}=require('../src/zoho/mcp');

const state='a'.repeat(32),challenge='b'.repeat(43),verifier='c'.repeat(64);
const token='mock.access-token';
const json=data=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
const rpc=(id,result)=>json({jsonrpc:'2.0',id,result});
const init={protocolVersion:'2025-03-26',capabilities:{tools:{}}};

test('public client authorization is regional, exact callback-bound and PKCE-protected',()=>{
    for(const dc of ['IN','US']){
        const result=new URL(createAuthorizationUrl(dc,{state,challenge}));
        assert.equal(result.origin+result.pathname,regions[dc].authorizationEndpoint);
        for(const [key,value] of Object.entries({response_type:'code',client_id:CLIENT_ID,redirect_uri:REDIRECT_URI,
            scope:SCOPE,state,code_challenge:challenge,code_challenge_method:'S256',resource:regions[dc].resource}))
            assert.equal(result.searchParams.get(key),value);
        assert.equal(result.searchParams.has('client_secret'),false);
    }
    assert.throws(()=>createAuthorizationUrl('https://attacker.example',{state,challenge}));
    assert.throws(()=>createAuthorizationUrl('IN',{state:'short',challenge}));
    assert.throws(()=>createAuthorizationUrl('IN',{state,challenge:'short'}));
});

test('regional code exchange uses exact public PKCE form, never redirects or returns refresh token',async()=>{
    for(const dc of ['IN','US']){
        const result=await exchangeCode(dc,{code:'mock.code',verifier,fetchImpl:async(url,opts)=>{
            assert.equal(url,regions[dc].tokenEndpoint);
            assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
            assert.equal(opts.body.get('grant_type'),'authorization_code');
            assert.equal(opts.body.get('client_id'),CLIENT_ID);
            assert.equal(opts.body.get('redirect_uri'),REDIRECT_URI);
            assert.equal(opts.body.get('resource'),regions[dc].resource);
            assert.equal(opts.body.get('code_verifier'),verifier);
            assert.equal(opts.body.has('client_secret'),false);
            assert.ok(opts.signal);
            return json({access_token:token,refresh_token:'private-refresh-token',token_type:'Bearer'});
        }});
        assert.deepEqual(result,{accessToken:token});
    }
});
test('exchange rejects invalid input and upstream failures without exposing provider response',async()=>{
    await assert.rejects(exchangeCode('IN',{code:'bad\ncode',verifier,fetchImpl:()=>assert.fail()}));
    await assert.rejects(exchangeCode('IN',{code:'code',verifier:'bad',fetchImpl:()=>assert.fail()}));
    for(const fetchImpl of [
        async()=>new Response('PRIVATE PROVIDER ERROR',{status:302}),
        async()=>json({error:'PRIVATE PROVIDER ERROR'}),
        async()=>new Response('PRIVATE PROVIDER ERROR',{status:200}),
        async()=>{throw Error('PRIVATE PROVIDER ERROR');}
    ]){
        await assert.rejects(exchangeCode('IN',{code:'ok',verifier,fetchImpl}),e=>!e.message.includes('PRIVATE'));
    }
});
test('discovery handles initialization, session and protocol headers, no tool execution, safe names only',async()=>{
    const calls=[];
    const tools=await discoverTools('US',token,{fetchImpl:async(url,opts)=>{
        assert.equal(url,regions.US.resource);
        assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
        assert.equal(opts.headers.Authorization,'Bearer '+token);
        assert.ok(opts.signal);
        const message=JSON.parse(opts.body);
        calls.push(message.method);
        if(message.method==='initialize'){
            assert.deepEqual(message.params.capabilities,{});
            return new Response(JSON.stringify({jsonrpc:'2.0',id:1,result:init}),{
                headers:{'Content-Type':'application/json','Mcp-Session-Id':'server-session'}
            });
        }
        assert.equal(opts.headers['Mcp-Session-Id'],'server-session');
        assert.equal(opts.headers['MCP-Protocol-Version'],init.protocolVersion);
        if(message.method==='notifications/initialized')return new Response(null,{status:202});
        assert.equal(message.method,'tools/list');
        return rpc(message.id,{tools:[{name:'zoho_mail_get_mail',description:'PRIVATE DATA',inputSchema:{secret:'PRIVATE'}}]});
    }});
    assert.deepEqual(calls,['initialize','notifications/initialized','tools/list']);
    assert.deepEqual(tools,[{name:'zoho_mail_get_mail'}]);
});
test('discovery consumes SSE response incrementally and stops without waiting for closed stream',async()=>{
    let cancelled=false;
    const out=await discoverTools('IN',token,{fetchImpl:async(url,opts)=>{
        const body=JSON.parse(opts.body);
        if(body.method==='initialize')return rpc(body.id,init);
        if(body.method==='notifications/initialized')return new Response(null,{status:202});
        const encoder=new TextEncoder();
        const stream=new ReadableStream({
            start(controller){
                controller.enqueue(encoder.encode(': heartbeat\r\n\r\ndata: '+JSON.stringify({jsonrpc:'2.0',method:'notifications/message'})+'\r\n\r\n'));
                controller.enqueue(encoder.encode('event: message\r\ndata: '+JSON.stringify({jsonrpc:'2.0',id:body.id,result:{tools:[{name:'read_mail'}]}})+'\r\n'));
                controller.enqueue(encoder.encode('\r\n'));
            },
            cancel(){cancelled=true;}
        });
        return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
    }});
    assert.deepEqual(out,[{name:'read_mail'}]);assert.equal(cancelled,true);
});
test('pagination follows only bounded opaque cursors and deduplicates names',async()=>{
    let pages=0;
    const out=await discoverTools('IN',token,{fetchImpl:async(_url,opts)=>{
        const body=JSON.parse(opts.body);
        if(body.method==='initialize')return rpc(body.id,init);
        if(body.method==='notifications/initialized')return new Response(null,{status:202});
        pages++;
        if(pages===1)return rpc(body.id,{tools:[{name:'read_mail'}],nextCursor:'provider-cursor'});
        assert.deepEqual(body.params,{cursor:'provider-cursor'});
        return rpc(body.id,{tools:[{name:'read_mail'},{name:'list_folders'}]});
    }});
    assert.deepEqual(out,[{name:'read_mail'},{name:'list_folders'}]);assert.equal(pages,2);
});
test('discovery rejects response limits, invalid names, looping cursors and invalid token',async()=>{
    await assert.rejects(discoverTools('IN','bad\nheader',{fetchImpl:()=>assert.fail()}));
    for(const response of [
        body=>rpc(body.id,{tools:[{name:'<script>'}]}),
        body=>rpc(body.id,{tools:[],nextCursor:'same'}),
        body=>new Response(JSON.stringify({jsonrpc:'2.0',id:body.id,result:{tools:[]}}),{
            headers:{'Content-Type':'application/json','Content-Length':'2000000'}
        })
    ]){
        await assert.rejects(discoverTools('US',token,{fetchImpl:async(_url,opts)=>{
            const body=JSON.parse(opts.body);
            if(body.method==='initialize')return rpc(body.id,init);
            if(body.method==='notifications/initialized')return new Response(null,{status:202});
            return response(body);
        }}));
    }
});
test('discovery stops at five pages instead of claiming full access',async()=>{
    let pages=0;
    await assert.rejects(discoverTools('IN',token,{fetchImpl:async(_url,opts)=>{
        const body=JSON.parse(opts.body);
        if(body.method==='initialize')return rpc(body.id,init);
        if(body.method==='notifications/initialized')return new Response(null,{status:202});
        pages++;
        return rpc(body.id,{tools:[],nextCursor:'cursor'+pages});
    }}),{code:'ZOHO_MCP_RESPONSE_LIMIT'});
    assert.equal(pages,5);
});
