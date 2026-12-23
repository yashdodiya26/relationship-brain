'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const protocol=require('../src/zoho/mcp');
const {CALLBACK,STATE_COOKIE,RESULT_COOKIE,STATE_TTL_MS,RESULT_TTL_MS,availableZohoMcpRegions,createState,readState,createResult,readResult,consumeZohoMcpResult,mountZohoMcp}=require('../src/routes/zoho-mcp');

const origin='https://relationship-brain-seven.vercel.app';
const env={PUBLIC_BASE_URL:origin};
const sign=input=>crypto.createHmac('sha256','test-sign-key').update(input).digest('base64url');
const safeEqual=(a,b)=>a===b;
const session='authenticated-session';
const workspace={id:'11111111-1111-1111-1111-111111111111',role:'owner'};
const other={id:'22222222-2222-2222-2222-222222222222',role:'owner'};
const auth={sign,safeEqual,parseCookies:req=>req.cookies||{}};

function response(){
    return {code:200,headers:{},setHeader(k,v){this.headers[k]=v;return this},append(k,v){this.headers[k]=[...(this.headers[k]||[]),v];return this},
        redirect(code,url){this.code=code;this.url=url;return this},sendStatus(code){this.code=code;return this}};
}
function readCookie(res,name){
    const value=(res.headers['Set-Cookie']||[]).filter(v=>v.startsWith(name+'=')).at(-1);
    return value?decodeURIComponent(value.split(';')[0].slice(name.length+1)):null;
}
function setup(options={}){
    const handlers={},calls=[];
    const pool={currentWorkspace:()=>workspace};
    const impl={...protocol,exchangeCode:async(dc,args)=>{calls.push(['exchange',dc,args]);return {accessToken:'TOKEN_DO_NOT_EXPOSE',refreshToken:'REFRESH_DO_NOT_EXPOSE'}},
        discoverTools:async(dc,token,opts)=>{calls.push(['discover',dc,token,opts]);return [{name:'TOOL_DO_NOT_EXPOSE',description:'DESCRIPTION_DO_NOT_EXPOSE'}]},...options.protocol};
    const app={post:(p,h)=>handlers['POST '+p]=h,get:(p,h)=>handlers['GET '+p]=h};
    mountZohoMcp(app,pool,{env,auth,protocol:impl,...options,protocol:impl});
    function req(over={}){return {workspace,cookies:{rb_session:session},get:name=>name==='origin'?origin:undefined,query:{},...over};}
    async function start(dc){
        const res=response();await handlers['POST /connect/zoho-mcp'](req({body:{dc}}),res);
        return {res,state:new URL(res.url).searchParams.get('state'),cookie:readCookie(res,STATE_COOKIE)};
    }
    return {handlers,calls,pool,req,start,auth};
}

test('public registration enabled only on exact production origin and explicitly disableable',()=>{
    assert.deepEqual(availableZohoMcpRegions(env),['IN','US']);
    for(const e of [{},{PUBLIC_BASE_URL:'https://preview.example.test'},{PUBLIC_BASE_URL:origin+'/mcp'},{PUBLIC_BASE_URL:origin+'?bad=1'},{PUBLIC_BASE_URL:'http://relationship-brain-seven.vercel.app'},{PUBLIC_BASE_URL:'https://username@relationship-brain-seven.vercel.app'},{...env,ZOHO_MCP_ENABLED:'false'}])
        assert.deepEqual(availableZohoMcpRegions(e),[]);
});

test('state binds expiry, workspace, role, session, region and verifier; challenge is S256',()=>{
    const now=Date.now();
    const state=createState(workspace,'session-binding','IN',sign,now);
    const value=readState(workspace,'session-binding',state.state,state.value,sign,safeEqual,now);
    assert.equal(value.dc,'IN');
    assert.equal(crypto.createHash('sha256').update(value.verifier).digest('base64url'),state.challenge);
    assert.notEqual(value.verifier,state.state);
    for(const [w,b,n,c,t] of [[other,'session-binding',state.state,state.value,now],[{...workspace,role:'admin'},'session-binding',state.state,state.value,now],
        [workspace,'other-session',state.state,state.value,now],[workspace,'session-binding','tampered',state.value,now],
        [workspace,'session-binding',state.state,state.value.replace(/^IN\./,'US.'),now],[workspace,'session-binding',state.state,state.value,now+STATE_TTL_MS]])
        assert.equal(readState(w,b,n,c,sign,safeEqual,t),null);
});

test('consent rejects invalid region, mismatched workspace or session and nonproduction Origin before provider redirect',async()=>{
    const s=setup(),start=s.handlers['POST /connect/zoho-mcp'];
    for(const dc of [null,undefined,'in','EU','https://evil.test',['IN']]){
        const res=response();await start(s.req({body:{dc}}),res);assert.equal(res.code,400);
    }
    for(const over of [{workspace:other},{workspace:{...workspace,role:'employee'}},{cookies:{}},{get:()=>undefined},{get:()=> 'https://preview.example.test'}]){
        const res=response();await start(s.req({body:{dc:'IN'},...over}),res);assert.equal(res.code,403);
    }
    const disabled=setup({env:{...env,ZOHO_MCP_ENABLED:'false'}}),res=response();
    await disabled.handlers['POST /connect/zoho-mcp'](disabled.req({body:{dc:'IN'}}),res);
    assert.equal(res.code,404);
});

test('both consent URLs use official regional PKCE authorization endpoint and callback; state is HttpOnly Secure',async()=>{
    for(const dc of ['IN','US']){
        const s=setup(),{res,state,cookie}=await s.start(dc);
        const url=new URL(res.url),configured=new URL(protocol.regions[dc].authorizationEndpoint);
        assert.equal(url.origin+url.pathname,configured.origin+configured.pathname);
        assert.equal(url.searchParams.get('redirect_uri'),protocol.REDIRECT_URI);
        assert.equal(url.searchParams.get('resource'),protocol.regions[dc].resource);
        assert.equal(url.searchParams.get('code_challenge_method'),'S256');
        assert.equal(url.searchParams.has('code_verifier'),false);
        assert.equal(url.searchParams.has('client_secret'),false);
        const verifier=cookie.split('.')[3];
        assert.equal(url.searchParams.get('state'),state);
        assert.equal(url.searchParams.get('code_challenge'),crypto.createHash('sha256').update(verifier).digest('base64url'));
        assert.match(res.headers['Set-Cookie'].at(-1),/; Path=\/oauth2callback\/zoho-mcp; Secure; HttpOnly; SameSite=Lax; Max-Age=300/);
    }
    const bad=setup({protocol:{createAuthorizationUrl:()=> 'https://evil.test/authorize'}});
    const res=response();await bad.handlers['POST /connect/zoho-mcp'](bad.req({body:{dc:'IN'}}),res);
    assert.equal(res.url,'/connect?zoho_mcp=result');assert.equal(readCookie(res,STATE_COOKIE),'');
});

test('invalid callback state/region/code/cookie never exchanges code or invokes discovery',async()=>{
    const s=setup(),{state,cookie}=await s.start('US');
    const callback=s.handlers['GET '+CALLBACK];
    const cookies={rb_session:session,[STATE_COOKIE]:cookie};
    for(const over of [
        {query:{state:'wrong',code:'valid'}},
        {query:{state,code:'valid',location:'in'}},
        {query:{state,code:'valid','accounts-server':'https://accounts.zoho.in'}},
        {query:{state,code:'valid','accounts-server':'https://evil.test'}},
        {query:{state,code:['valid']}},
        {query:{state,code:'bad code'}},
        {query:{state,code:'valid'},cookies:{rb_session:'different',[STATE_COOKIE]:cookie}},
        {query:{state,code:'valid'},cookies:{rb_session:session}},
    ]){
        const res=response();await callback(s.req({cookies,...over}),res);
        assert.equal(res.url,'/connect?zoho_mcp=result');
        assert.equal(readCookie(res,STATE_COOKIE),'');
        const proof=readCookie(res,RESULT_COOKIE);
        const shown=consumeZohoMcpResult(s.req({cookies:{...(over.cookies||cookies),[RESULT_COOKIE]:proof}}),response(),s.pool,s.auth,env);
        assert.equal(shown.status,'state');
    }
    assert.equal(s.calls.length,0);
});

test('successful callback performs only code exchange and tool discovery for selected region, leaves no token or provider content',async()=>{
    for(const dc of ['IN','US']){
        const s=setup(),{state,cookie}=await s.start(dc);
        const res=response();
        await s.handlers['GET '+CALLBACK](s.req({cookies:{rb_session:session,[STATE_COOKIE]:cookie},query:{state,code:'valid-code',location:dc.toLowerCase()}}),res);
        assert.deepEqual(s.calls.map(c=>c[0]),['exchange','discover']);
        assert.equal(s.calls[0][1],dc);assert.equal(s.calls[1][1],dc);
        assert.equal(s.calls[0][2].verifier,cookie.split('.')[3]);
        assert.equal(s.calls[1][2],'TOKEN_DO_NOT_EXPOSE');
        assert.equal(res.url,'/connect?zoho_mcp=result');assert.equal(readCookie(res,STATE_COOKIE),'');
        assert.doesNotMatch(JSON.stringify(res),/TOKEN_DO_NOT_EXPOSE|REFRESH_DO_NOT_EXPOSE|TOOL_DO_NOT_EXPOSE|DESCRIPTION_DO_NOT_EXPOSE|valid-code/);
        assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.headers['Referrer-Policy'],'no-referrer');
        const resultCookie=readCookie(res,RESULT_COOKIE),consumeRes=response();
        const result=consumeZohoMcpResult(s.req({method:'GET',cookies:{rb_session:session,[RESULT_COOKIE]:resultCookie}}),consumeRes,s.pool,s.auth,env);
        assert.deepEqual(result,{status:'verified',dc,toolCount:1,diagnostic:{state:'MISSING_READ_TOOLS',missing:[...require('../src/zoho/mcpImportContract').REQUIRED_TOOLS],schemaFingerprints:{}}});
        assert.equal(s.calls[1][3].includeSchemas,true);
        assert.equal(readCookie(consumeRes,RESULT_COOKIE),'');
        assert.equal(consumeZohoMcpResult(s.req({query:{zoho_mcp:'verified'}}),response(),s.pool,s.auth,env),null);
    }
});

test('callback denial and provider error are signed failure statuses, never verified',async()=>{
    const denied=setup(),a=await denied.start('US'),res=response();
    await denied.handlers['GET '+CALLBACK](denied.req({cookies:{rb_session:session,[STATE_COOKIE]:a.cookie},query:{state:a.state,error:'access_denied'}}),res);
    const shown=consumeZohoMcpResult(denied.req({cookies:{rb_session:session,[RESULT_COOKIE]:readCookie(res,RESULT_COOKIE)}}),response(),denied.pool,denied.auth,env);
    assert.deepEqual(shown,{status:'denied',dc:'US',toolCount:null});
    assert.equal(denied.calls.length,0);
    const failed=setup({protocol:{discoverTools:async()=>{throw Error('private provider payload')}}}),b=await failed.start('IN'),failRes=response();
    await failed.handlers['GET '+CALLBACK](failed.req({cookies:{rb_session:session,[STATE_COOKIE]:b.cookie},query:{state:b.state,code:'valid'}}),failRes);
    const failedShown=consumeZohoMcpResult(failed.req({cookies:{rb_session:session,[RESULT_COOKIE]:readCookie(failRes,RESULT_COOKIE)}}),response(),failed.pool,failed.auth,env);
    assert.deepEqual(failedShown,{status:'error',dc:'IN',toolCount:null});
    assert.doesNotMatch(JSON.stringify(failRes),/private provider payload/);
});

test('result cookie is signed, bounded and expiry, workspace, role and session bound',()=>{
    const now=Date.now(),proof=createResult(workspace,'session-binding','verified','IN',3,sign,now);
    assert.deepEqual(readResult(workspace,'session-binding',proof,sign,safeEqual,now),{status:'verified',dc:'IN',toolCount:3});
    for(const [w,b,p,t] of [[other,'session-binding',proof,now],[{...workspace,role:'admin'},'session-binding',proof,now],
        [workspace,'other-session',proof,now],[workspace,'session-binding',proof.replace('.3.','.4.'),now],
        [workspace,'session-binding',proof,now+RESULT_TTL_MS]])
        assert.equal(readResult(w,b,p,sign,safeEqual,t),null);
});
