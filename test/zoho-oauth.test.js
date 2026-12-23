'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {zohoConfig,zohoConfigs,SCOPES,authorizationUrl,callbackRegionMatches,exchangeAuthorizationCode,getPrimaryMailbox,selectPrimaryMailbox,getZohoAccessToken,revokeZohoToken}=require('../src/zoho/oauth');
const {STATE_COOKIE,STATE_TTL_MS,FIRST_SYNC_COOKIE,FIRST_SYNC_TTL_MS,createState,validState,sessionBinding,stateCookie,createInitialZohoSync,validInitialZohoSync,firstSyncCookie,consumeInitialZohoSync,saveMailbox,mountZohoConnect}=require('../src/routes/zohoConnect');
const env={ZOHO_MAIL_ENABLED:'true',ZOHO_DC:'IN',ZOHO_CLIENT_ID:'test-id',ZOHO_CLIENT_SECRET:'test-secret',PUBLIC_BASE_URL:'https://workspace.example.test'};
const workspaceId='11111111-1111-1111-1111-111111111111';
const other='22222222-2222-2222-2222-222222222222';
const cfg=zohoConfig(env);
const sign=input=>crypto.createHmac('sha256','test-secret-only').update(input).digest('base64url');
const safeEqual=(a,b)=>a===b;
const mailbox={type:'ZOHO_ACCOUNT',enabled:true,status:true,mailboxStatus:'enabled',incomingBlocked:false,accountId:'2560636000000008002',primaryEmailAddress:'User@company.test',mailboxAddress:'user@company.test',emailAddress:[{isAlias:false,isPrimary:true,isConfirmed:true,mailId:'user@company.test'}]};
const json=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
test('feature config uses fixed DC endpoints with canonical origin and is off unless valid',()=>{
    assert.equal(cfg.accountsBase,'https://accounts.zoho.in');assert.equal(cfg.mailBase,'https://mail.zoho.in');
    assert.equal(zohoConfig({...env,ZOHO_DC:'US'}).mailBase,'https://mail.zoho.com');
    for(const override of [{ZOHO_MAIL_ENABLED:'false'},{ZOHO_DC:'https://attacker.test'},{ZOHO_DC:'EU'},{PUBLIC_BASE_URL:'https://user:pass@workspace.example.test'},{PUBLIC_BASE_URL:'https://workspace.example.test/path'},{ZOHO_CLIENT_SECRET:''}])assert.equal(zohoConfig({...env,...override}),null);
});
test('offline authorization grants only read scopes, fixed callback, no secret in browser URL',()=>{
    const url=new URL(authorizationUrl(cfg,'state-value'));
    assert.equal(url.origin,cfg.accountsBase);
    assert.equal(url.pathname,'/oauth/v2/auth');
    assert.equal(url.searchParams.get('scope'),SCOPES.join(','));
    assert.deepEqual(SCOPES,['ZohoMail.accounts.READ','ZohoMail.folders.READ','ZohoMail.messages.READ']);
    assert.equal(url.searchParams.get('access_type'),'offline');
    assert.equal(url.searchParams.get('redirect_uri'),cfg.redirectUri);
    assert.equal(url.searchParams.has('client_secret'),false);
    assert.equal(url.searchParams.get('state'),'state-value');
});
test('callback rejects mismatch/supplied regional endpoint, no arbitrary network target',()=>{
    assert.equal(callbackRegionMatches({location:'in','accounts-server':'https://accounts.zoho.in'},cfg),true);
    for(const query of [{location:'us'},{'accounts-server':'https://evil.test'},{location:['in']},{'accounts-server':['https://accounts.zoho.in']}])assert.equal(callbackRegionMatches(query,cfg),false);
});
test('state is fresh, workspace/DC/session/expiry/cookie bound, malformed query values fail',()=>{
    const now=Date.now(),binding=sessionBinding({rb_session:'signed-session'});
    const state=createState(cfg,workspaceId,binding,sign,now);
    assert.notEqual(state,createState(cfg,workspaceId,binding,sign,now));
    assert.equal(validState(cfg,workspaceId,binding,state,state,sign,safeEqual,now),true);
    assert.equal(validState(cfg,other,binding,state,state,sign,safeEqual,now),false);
    assert.equal(validState(zohoConfig({...env,ZOHO_DC:'US'}),workspaceId,binding,state,state,sign,safeEqual,now),false);
    assert.equal(validState(cfg,workspaceId,'different',state,state,sign,safeEqual,now),false);
    assert.equal(validState(cfg,workspaceId,binding,state,'different',sign,safeEqual,now),false);
    assert.equal(validState(cfg,workspaceId,binding,[state],state,sign,safeEqual,now),false);
    assert.equal(validState(cfg,workspaceId,binding,state,state,sign,safeEqual,now+STATE_TTL_MS),false);
    assert.match(stateCookie(state,STATE_TTL_MS),/Path=\/oauth2callback\/zoho; HttpOnly; Secure; SameSite=Lax/);
});
test('code exchange submits credentials in POST body to configured account server without redirects',async()=>{
    const calls=[];
    const got=await exchangeAuthorizationCode(cfg,'1000.auth.code',async(url,opts)=>{
        calls.push({url,opts});return json({access_token:'1000.access.token',refresh_token:'1000.refresh.token',api_domain:'https://attacker.test'});
    });
    assert.deepEqual(got,{accessToken:'1000.access.token',refreshToken:'1000.refresh.token'});
    assert.equal(calls[0].url,'https://accounts.zoho.in/oauth/v2/token');
    assert.equal(calls[0].opts.redirect,'error');
    const body=new URLSearchParams(calls[0].opts.body);
    assert.equal(body.get('client_secret'),'test-secret');
    assert.equal(body.get('grant_type'),'authorization_code');
    assert.equal(body.get('redirect_uri'),cfg.redirectUri);
});
test('mailbox chooses exactly one confirmed native primary, not secondary or aliases',async()=>{
    const got=await getPrimaryMailbox(cfg,'1000.access.token',async(url,opts)=>{
        assert.equal(url,'https://mail.zoho.in/api/accounts');
        assert.equal(opts.headers.Authorization,'Zoho-oauthtoken 1000.access.token');
        return json({status:{code:200},data:[{...mailbox,type:'EXTERNAL_ACCOUNT'},mailbox]});
    });
    assert.deepEqual(got,{email:'user@company.test',providerAccountId:'2560636000000008002'});
    for(const rows of [[mailbox,mailbox],[{...mailbox,enabled:false}],[{...mailbox,accountId:2560636000000008002}],[{...mailbox,emailAddress:[{...mailbox.emailAddress[0],isConfirmed:false}]}]])assert.throws(()=>selectPrimaryMailbox(rows),{code:'ZOHO_PRIMARY_MAILBOX_UNAVAILABLE'});
});
test('refresh stays regional and encrypted; only definitive grant failure is reconnect',async()=>{
    const account={provider:'zoho',dc:'IN',refresh_token_enc:'cipher'};
    const opts={env,decryptToken:value=>{assert.equal(value,'cipher');return '1000.refresh.token'},fetchImpl:async(url,o)=>{
        assert.equal(url,cfg.accountsBase+'/oauth/v2/token');
        assert.equal(new URLSearchParams(o.body).get('refresh_token'),'1000.refresh.token');
        return json({access_token:'1000.access.token'});
    }};
    assert.equal(await getZohoAccessToken(account,opts),'1000.access.token');
    await assert.rejects(getZohoAccessToken({...account,dc:'US'},opts),{code:'ZOHO_CONFIG_ERROR'});
    await assert.rejects(getZohoAccessToken(account,{...opts,fetchImpl:async()=>json({error:'invalid_grant'},400)}),{code:'ZOHO_RECONNECT'});
    await assert.rejects(getZohoAccessToken(account,{...opts,fetchImpl:async()=>json({error:'invalid_grant'},503)}),{code:'ZOHO_PROVIDER_ERROR'});
});
test('upsert stores encrypted token with explicit scope, remote account and active lease protection',async()=>{
    let call;const pool={query:async(sql,params)=>{call={sql,params};return {rowCount:1,rows:[{id:1}]}}};
    assert.equal(await saveMailbox(pool,workspaceId,{email:'x@example.test',providerAccountId:'123'},cfg,'sensitive',v=>{assert.equal(v,'sensitive');return 'cipher'}),'1');
    assert.match(call.sql,/ON CONFLICT \(organization_id,provider,email\)/);
    assert.match(call.sql,/email_accounts\.organization_id=\$1/);
    assert.match(call.sql,/sync_lease_until<=clock_timestamp\(\)/);
    assert.deepEqual(call.params,[workspaceId,'x@example.test','cipher','IN','123']);
});
function setup(overrides={}){
    const handlers={},params=[],audit=[],calls=[];
    const session='session-value',binding=sessionBinding({rb_session:session});
    const pool={currentWorkspace:()=>({id:workspaceId,role:'owner'}),query:async(sql,p)=>{params.push({sql,p});return {rowCount:1,rows:[{id:1}]}}};
    const app={post:(path,handler)=>handlers['POST '+path]=handler,get:(path,handler)=>handlers['GET '+path]=handler};
    const auth={sign,safeEqual,parseCookies:req=>req.cookies||{},auditSecurityEvent:async event=>audit.push(event)};
    const fetchImpl=async(url,opts)=>{calls.push({url,opts});return url.endsWith('/oauth/v2/token')?json({access_token:'1000.access.token',refresh_token:'1000.refresh.token'}):json({status:{code:200},data:[mailbox]})};
    mountZohoConnect(app,pool,{env,auth,fetchImpl,encryptToken:()=> 'cipher',...overrides});
    function req(over={}){return {workspace:{id:workspaceId,role:'owner'},cookies:{rb_session:session},query:{},...over}}
    const state=createState(cfg,workspaceId,binding,sign);
    const callback=req({query:{state,code:'1000.code.value',location:'in'},cookies:{rb_session:session,[STATE_COOKIE]:state}});
    return {handlers,params,audit,calls,req,callback,pool,auth};
}
function response(){return {code:200,headers:{},setHeader(k,v){this.headers[k]=v},append(k,v){this.headers[k]=[...(this.headers[k]||[]),v]},sendStatus(n){this.code=n;return this},status(n){this.code=n;return this},type(){return this},send(){return this},redirect(n,url){this.code=n;this.url=url;return this}}}
test('callback is protected by role/workspace and state before token exchange, cookie cleared even on invalid state',async()=>{
    const s=setup();const handler=s.handlers['GET /oauth2callback/zoho'];
    let res=response();await handler({...s.callback,workspace:{id:workspaceId,role:'employee'}},res);assert.equal(res.code,403);
    res=response();await handler({...s.callback,workspace:{id:other,role:'owner'}},res);assert.equal(res.code,403);
    res=response();await handler({...s.callback,query:{...s.callback.query,state:'forged'}},res);assert.equal(res.url,'/connect?zoho=state');assert.match(res.headers['Set-Cookie'].join(';'),/Max-Age=0/);
    assert.equal(s.calls.length,0);assert.equal(s.params.length,0);
});
test('successful callback performs encrypted scoped insert and redirects fixed success; no-reply token saves nothing',async()=>{
    let s=setup(),res=response();await s.handlers['GET /oauth2callback/zoho'](s.callback,res);
    assert.equal(res.url,'/connect?zoho=ok');
    assert.deepEqual(s.params[0].p,[workspaceId,'user@company.test','cipher','IN','2560636000000008002']);
    assert.deepEqual(s.audit,['zoho_connected']);
    s=setup({fetchImpl:async()=>json({access_token:'1000.access.token'})});res=response();
    await s.handlers['GET /oauth2callback/zoho'](s.callback,res);
    assert.equal(res.url,'/connect?zoho=norefresh');assert.equal(s.params.length,0);
});
test('disconnect is tenant/provider scoped and lease-protected before best-effort revoke',async()=>{
    const s=setup();let res=response();
    await s.handlers['POST /connect/zoho/disconnect/:id'](s.req({params:{id:'1'}}),res);
    assert.equal(res.url,'/connect?zoho=removed');
    assert.match(s.params[0].sql,/organization_id=\$1 AND provider='zoho' AND id=\$2/);
    assert.match(s.params[0].sql,/sync_lease_until<=clock_timestamp\(\)/);assert.deepEqual(s.params[0].p,[workspaceId,'1']);
    res=response();await s.handlers['POST /connect/zoho/disconnect/:id'](s.req({params:{id:'1bad'}}),res);assert.equal(res.code,400);
});
test('revocation uses configured regional endpoint and basic credentials in header, provider failure is safe',async()=>{
    const account={provider:'zoho',dc:'IN',refresh_token_enc:'cipher'};
    const got=await revokeZohoToken(account,{env,decryptToken:()=> '1000.refresh.token',fetchImpl:async(url,o)=>{
        assert.equal(url,cfg.accountsBase+'/oauth/v2/revoke/token');assert.equal(o.headers.Authorization,'Basic '+Buffer.from('test-id:test-secret').toString('base64'));
        assert.equal(new URLSearchParams(o.body).get('token_type'),'refresh_token');return json({});
    }});
    assert.equal(got,true);
    assert.equal(await revokeZohoToken({...account,dc:'US'},{env}),false);
});

function rawCookie(res,name){
    const prefix=name+'=';
    const pair=(res.headers['Set-Cookie']||[]).find(value=>value.startsWith(prefix));
    return pair?decodeURIComponent(pair.slice(prefix.length).split(';')[0]):null;
}
test('signed first-import intent authenticates only bounded account ID, workspace, DC, session, expiry',()=>{
    const now=Date.now(),binding=sessionBinding({rb_session:'signed-session'});
    const intent=createInitialZohoSync(cfg,workspaceId,binding,'123',sign,now);
    assert.notEqual(intent,createInitialZohoSync(cfg,workspaceId,binding,'123',sign,now));
    assert.equal(validInitialZohoSync(cfg,workspaceId,binding,intent,sign,safeEqual,now),'123');
    assert.equal(validInitialZohoSync(cfg,other,binding,intent,sign,safeEqual,now),null);
    assert.equal(validInitialZohoSync(cfg,workspaceId,'different',intent,sign,safeEqual,now),null);
    assert.equal(validInitialZohoSync(zohoConfig({...env,ZOHO_DC:'US'}),workspaceId,binding,intent,sign,safeEqual,now),null);
    assert.equal(validInitialZohoSync(cfg,workspaceId,binding,intent.replace(/^123\./,'124.'),sign,safeEqual,now),null);
    assert.equal(validInitialZohoSync(cfg,workspaceId,binding,intent,sign,safeEqual,now+FIRST_SYNC_TTL_MS),null);
    assert.equal(validInitialZohoSync(cfg,workspaceId,binding,[intent],sign,safeEqual,now),null);
    for(const id of ['0','01','123abc','2147483648','1.2',null])assert.throws(()=>createInitialZohoSync(cfg,workspaceId,binding,id,sign,now),/Invalid first-import intent/);
    assert.match(firstSyncCookie(intent,FIRST_SYNC_TTL_MS),/Path=\/connect; HttpOnly; Secure; SameSite=Lax; Max-Age=120/);
});
test('callback issues intent only after persisted verified mailbox; consume clears HttpOnly cookie and does no GET write',async()=>{
    const s=setup(),res=response();await s.handlers['GET /oauth2callback/zoho'](s.callback,res);
    assert.equal(res.url,'/connect?zoho=ok');
    const intent=rawCookie(res,FIRST_SYNC_COOKIE);assert.ok(intent);
    assert.equal(rawCookie(res,STATE_COOKIE),'');
    const consumeRes=response();
    const req=s.req({method:'GET',query:{zoho:'ok'},cookies:{rb_session:s.callback.cookies.rb_session,[FIRST_SYNC_COOKIE]:intent}});
    assert.equal(consumeInitialZohoSync(req,consumeRes,s.pool,s.auth,env),'1');
    assert.equal(rawCookie(consumeRes,FIRST_SYNC_COOKIE),'');
    assert.match(consumeRes.headers['Set-Cookie'][0],/Max-Age=0/);
    assert.equal(s.params.length,1);
    assert.equal(consumeInitialZohoSync(s.req({method:'GET',query:{zoho:'ok'}}),response(),s.pool,s.auth,env),null);
    assert.equal(s.params.length,1);
});
test('first import GET cannot be activated by success query, disabled feature, different session, role, scope or POST',async()=>{
    const s=setup(),res=response();await s.handlers['GET /oauth2callback/zoho'](s.callback,res);
    const intent=rawCookie(res,FIRST_SYNC_COOKIE);
    const cookies={rb_session:s.callback.cookies.rb_session,[FIRST_SYNC_COOKIE]:intent};
    assert.equal(consumeInitialZohoSync(s.req({method:'GET',query:{zoho:'ok',accountId:'9'}}),response(),s.pool,s.auth,env),null);
    for(const [over,cfgEnv] of [
        [{cookies}, {...env,ZOHO_MAIL_ENABLED:'false'}],
        [{cookies:{...cookies,rb_session:'other-session'}},env],
        [{cookies,workspace:{id:other,role:'owner'}},env],
        [{cookies,workspace:{id:workspaceId,role:'employee'}},env],
        [{cookies,method:'POST'},env]
    ]){
        const r=response();
        assert.equal(consumeInitialZohoSync(s.req(over),r,s.pool,s.auth,cfgEnv),null);
        assert.equal(rawCookie(r,FIRST_SYNC_COOKIE),'');
    }
});
test('denial, invalid state, missing refresh token, failed storage never issue first-import intent',async()=>{
    for(const outcome of ['denied','state','norefresh','storage']){
        const s=setup(outcome==='norefresh'?{fetchImpl:async()=>json({access_token:'1000.access.token'})}:{});
        if(outcome==='storage')s.pool.query=async()=>({rowCount:0,rows:[]});
        const query={...s.callback.query};
        if(outcome==='denied')query.error='access_denied';
        if(outcome==='state')query.state='forged';
        const res=response();await s.handlers['GET /oauth2callback/zoho']({...s.callback,query},res);
        assert.notEqual(res.url,'/connect?zoho=ok');assert.equal(rawCookie(res,FIRST_SYNC_COOKIE),null);
    }
});

const dualEnv={...env,ZOHO_CLIENT_ID_IN:'in-id',ZOHO_CLIENT_SECRET_IN:'in-secret',ZOHO_CLIENT_ID_US:'us-id',ZOHO_CLIENT_SECRET_US:'us-secret'};
const sharedEnv={...dualEnv,ZOHO_CLIENT_ID_IN:'shared-id',ZOHO_CLIENT_ID_US:'shared-id'};
test('both configured data centers are independent with no cross-region fallback',()=>{
    const configs=zohoConfigs(dualEnv);
    assert.deepEqual(configs.map(c=>[c.dc,c.clientId,c.clientSecret]),[['IN','in-id','in-secret'],['US','us-id','us-secret']]);
    assert.equal(zohoConfig(dualEnv,'US').accountsBase,'https://accounts.zoho.com');
    assert.equal(zohoConfig(dualEnv,'EU'),null);
    assert.equal(zohoConfig({...dualEnv,ZOHO_CLIENT_SECRET_IN:''},'IN'),null);
    assert.equal(zohoConfig(env,'US'),null);
});
test('single-region quick connect and dual separate-client region selection remain safe',async()=>{
    const single=setup(), handler=single.handlers['POST /connect/zoho'];
    let res=response();await handler(single.req(),res);
    assert.equal(new URL(res.url).origin,'https://accounts.zoho.in');
    const s=setup({env:dualEnv}),start=s.handlers['POST /connect/zoho'];
    res=response();await start(s.req(),res);assert.equal(res.url,'/connect');
    for(const dc of ['in','EU','https://evil.test',['IN'],null]) {
        res=response();await start(s.req({body:{dc}}),res);
        assert.equal(res.code,400);assert.equal(res.headers['Set-Cookie'],undefined);
    }
    for(const [dc,origin,clientId] of [['IN','https://accounts.zoho.in','in-id'],['US','https://accounts.zoho.com','us-id']]){
        res=response();await start(s.req({body:{dc}}),res);
        assert.equal(new URL(res.url).origin,origin);
        assert.equal(new URL(res.url).searchParams.get('client_id'),clientId);
        const state=rawCookie(res,STATE_COOKIE);assert.equal(state,new URL(res.url).searchParams.get('state'));
        assert.equal(validState(zohoConfig(dualEnv,dc),workspaceId,sessionBinding(s.req().cookies),state,state,sign,safeEqual),true);
    }
});
test('US explicit callback rejects India or arbitrary hosts and imports only its signed US mailbox',async()=>{
    const s=setup({env:dualEnv}),start=s.handlers['POST /connect/zoho'],callback=s.handlers['GET /oauth2callback/zoho'];
    let res=response();await start(s.req({body:{dc:'US'}}),res);
    const state=rawCookie(res,STATE_COOKIE),cookies={...s.req().cookies,[STATE_COOKIE]:state};
    const makeReq=query=>s.req({cookies,query:{state,code:'1000.code.value',...query}});
    for(const query of [{location:'in','accounts-server':'https://accounts.zoho.in'},{location:'us','accounts-server':'https://evil.test'}]){
        res=response();await callback(makeReq(query),res);assert.equal(res.url,'/connect?zoho=state');
    }
    assert.equal(s.calls.length,0);
    res=response();await callback(makeReq({location:'us','accounts-server':'https://accounts.zoho.com'}),res);
    assert.equal(res.url,'/connect?zoho=ok');
    assert.deepEqual(s.calls.map(c=>c.url),['https://accounts.zoho.com/oauth/v2/token','https://mail.zoho.com/api/accounts']);
    assert.equal(new URLSearchParams(s.calls[0].opts.body).get('client_id'),'us-id');
    assert.equal(new URLSearchParams(s.calls[0].opts.body).get('client_secret'),'us-secret');
    assert.equal(s.params[0].p[3],'US');
    const intent=rawCookie(res,FIRST_SYNC_COOKIE);
    assert.equal(consumeInitialZohoSync(s.req({cookies:{...s.req().cookies,[FIRST_SYNC_COOKIE]:intent}}),response(),s.pool,s.auth,dualEnv),'1');
    assert.equal(consumeInitialZohoSync(s.req({cookies:{...s.req().cookies,[FIRST_SYNC_COOKIE]:intent}}),response(),s.pool,s.auth,env),null);
});
test('shared-client Multi-DC quick connect requires signed multi intent and exact regional callback hints',async()=>{
    for(const [dc,origin,mailOrigin,secret] of [
        ['IN','https://accounts.zoho.in','https://mail.zoho.in','in-secret'],
        ['US','https://accounts.zoho.com','https://mail.zoho.com','us-secret']
    ]){
        const s=setup({env:sharedEnv}),start=s.handlers['POST /connect/zoho'],callback=s.handlers['GET /oauth2callback/zoho'];
        let res=response();await start(s.req(),res);
        assert.equal(new URL(res.url).origin,'https://accounts.zoho.com');
        assert.equal(new URL(res.url).searchParams.get('client_id'),'shared-id');
        const state=rawCookie(res,STATE_COOKIE),cookies={...s.req().cookies,[STATE_COOKIE]:state};
        assert.equal(validState(zohoConfig(sharedEnv,dc),workspaceId,sessionBinding(cookies),state,state,sign,safeEqual),false);
        const makeReq=query=>s.req({cookies,query:{state,code:'1000.code.value',...query}});
        for(const query of [{},{location:dc},{location:dc,'accounts-server':'https://evil.test'},{location:'eu','accounts-server':origin},{location:[dc],'accounts-server':origin}]){
            res=response();await callback(makeReq(query),res);assert.equal(res.url,'/connect?zoho=state');
        }
        assert.equal(s.calls.length,0);
        res=response();await callback(makeReq({location:dc.toLowerCase(),'accounts-server':origin}),res);
        assert.equal(res.url,'/connect?zoho=ok');
        assert.deepEqual(s.calls.map(c=>c.url),[origin+'/oauth/v2/token',mailOrigin+'/api/accounts']);
        assert.equal(new URLSearchParams(s.calls[0].opts.body).get('client_secret'),secret);
        assert.equal(s.params[0].p[3],dc);
    }
});
test('regional refresh and revoke use the stored mailbox DC with dual credentials',async()=>{
    const calls=[];
    for(const [dc,base,id,secret] of [['IN','https://accounts.zoho.in','in-id','in-secret'],['US','https://accounts.zoho.com','us-id','us-secret']]){
        const account={provider:'zoho',dc,refresh_token_enc:'cipher'};
        const opts={env:dualEnv,decryptToken:()=> '1000.refresh.token',fetchImpl:async(url,o)=>{calls.push({url,o});return json({access_token:'1000.access.token'})}};
        assert.equal(await getZohoAccessToken(account,opts),'1000.access.token');
        const refresh=calls.at(-1);
        assert.equal(refresh.url,base+'/oauth/v2/token');
        assert.equal(new URLSearchParams(refresh.o.body).get('client_id'),id);
        assert.equal(new URLSearchParams(refresh.o.body).get('client_secret'),secret);
        assert.equal(await revokeZohoToken(account,opts),true);
        const revoke=calls.at(-1);
        assert.equal(revoke.url,base+'/oauth/v2/revoke/token');
        assert.equal(revoke.o.headers.Authorization,'Basic '+Buffer.from(id+':'+secret).toString('base64'));
    }
});
