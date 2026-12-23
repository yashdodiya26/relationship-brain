'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const protocol=require('../src/zoho/mcp');
const routes=require('../src/routes/zoho-mcp');
const {createGrantStore}=require('../src/zoho/mcpGrants');
const cipher=require('../src/security/crypto');
const origin='https://relationship-brain-seven.vercel.app';
const env={PUBLIC_BASE_URL:origin,ZOHO_MCP_PERSISTENCE_ENABLED:'true'};
const workspace={id:'11111111-1111-1111-1111-111111111111',role:'owner'};
const other={id:'22222222-2222-2222-2222-222222222222',role:'owner'};
const session='test-session';
const auth={sign:v=>crypto.createHmac('sha256','test').update(v).digest('base64url'),safeEqual:(a,b)=>a===b,parseCookies:req=>req.cookies||{}};
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
const nonce='a'.repeat(43);
const makeResponse=()=>({code:200,headers:{},setHeader(k,v){this.headers[k]=v},append(k,v){this.headers[k]=[...(this.headers[k]||[]),v]},redirect(code,url){Object.assign(this,{code,url})},sendStatus(code){this.code=code}});
const cookie=(res,name)=>decodeURIComponent((res.headers['Set-Cookie']||[]).filter(v=>v.startsWith(name+'=')).at(-1)?.split(';')[0].slice(name.length+1)||'');
function setup({config=env,grantOverrides={},protocolOverrides={}}={}){
    const handlers={},calls=[];
    const grants={preflight:async()=>calls.push('preflight'),begin:async()=>calls.push('begin'),
        save:async(...args)=>calls.push(['save',...args]),clear:async(...args)=>calls.push(['clear',...args]),...grantOverrides};
    const impl={...protocol,exchangeCode:async(_dc,args)=>{calls.push(['exchange',args.persist]);return {accessToken:'mock.access',refreshToken:'mock.refresh'};},
        refreshAccessToken:async(dc,args)=>{calls.push(['refresh',dc,args.refreshToken]);return {accessToken:'mock.renewed',refreshToken:'mock.rotated'};},
        discoverTools:async(dc,access)=>{calls.push(['discover',dc,access]);return [{name:'metadata_only'}];},...protocolOverrides};
    const pool={currentWorkspace:()=>workspace};
    routes.mountZohoMcp({post:(p,h)=>handlers['POST '+p]=h,get:(p,h)=>handlers['GET '+p]=h},pool,{env:config,auth,grants,protocol:impl});
    const req=(over={})=>({workspace,cookies:{rb_session:session},get:()=>origin,query:{},...over});
    async function begin(over={}){
        const res=makeResponse();await handlers['POST /connect/zoho-mcp/persist'](req({body:{dc:'IN',consent:'yes'},...over}),res);return res;
    }
    async function complete(res){
        const state=new URL(res.url).searchParams.get('state'),result=makeResponse();
        await handlers['GET '+routes.CALLBACK](req({query:{state,code:'mock.code'},cookies:{rb_session:session,[routes.STATE_COOKIE]:cookie(res,routes.STATE_COOKIE)}}),result);return result;
    }
    const read=res=>routes.consumeZohoMcpResult(req({method:'GET',cookies:{rb_session:session,[routes.RESULT_COOKIE]:cookie(res,routes.RESULT_COOKIE)}}),makeResponse(),pool,auth,config);
    return {handlers,req,begin,complete,calls,read};
}
test('persistence is off by default and requires exact affirmative consent, origin and admin',async()=>{
    assert.deepEqual(routes.availableZohoMcpPersistenceRegions({PUBLIC_BASE_URL:origin}),[]);
    assert.deepEqual(routes.availableZohoMcpPersistenceRegions(env),['IN','US']);
    const disabled=setup({config:{PUBLIC_BASE_URL:origin}});
    assert.equal((await disabled.begin()).code,404);assert.deepEqual(disabled.calls,[]);
    const s=setup();
    for(const body of [{dc:'IN'},{dc:'IN',consent:'true'},{dc:'EU',consent:'yes'}])assert.equal((await s.begin({body})).code,400);
    assert.equal((await s.begin({workspace:other})).code,403);
    assert.equal((await s.begin({get:()=> 'https://other.test'})).code,403);
    assert.deepEqual(s.calls,[]);
});
test('signed state cannot be downgraded or upgraded from preview to persist',()=>{
    for(const mode of ['discover','persist']){
        const now=Date.now(),intent=routes.createState(workspace,session,'IN',auth.sign,now,mode);
        const read=value=>routes.readState(workspace,session,intent.state,value,auth.sign,auth.safeEqual,now);
        assert.equal(read(intent.value).mode,mode);
        const fields=intent.value.split('.');
        if(mode==='persist')fields.splice(4,1);else fields.splice(4,0,'persist');
        assert.equal(read(fields.join('.')),null);
    }
});
test('saved grant follows refresh proof and discovery with renewed token, no client secrets',async()=>{
    const s=setup(),res=await s.begin(),result=await s.complete(res);
    assert.equal(s.read(result).status,'saved');
    assert.deepEqual(s.calls.slice(0,5),['preflight','begin',['exchange',true],['refresh','IN','mock.refresh'],['discover','IN','mock.renewed']]);
    assert.equal(s.calls[5][0],'save');assert.equal(s.calls[5][3],'mock.rotated');
    assert.equal(s.calls[5][4],new URL(res.url).searchParams.get('state'));
    assert.doesNotMatch(JSON.stringify(result),/mock\.(access|refresh|renewed|rotated|code)|metadata_only/);
});
test('missing refresh, refresh rejection or storage failure never claims saved',async()=>{
    for(const protocolOverrides of [
        {exchangeCode:async()=>({accessToken:'mock.access'})},
        {refreshAccessToken:async()=>{throw Error('private error');}},
        {discoverTools:async()=>{throw Error('private error');}}
    ]){
        const s=setup({protocolOverrides}),result=await s.complete(await s.begin());
        assert.equal(s.read(result).status,'unavailable');
        assert.ok(!s.calls.some(c=>Array.isArray(c)&&c[0]==='save'));
    }
    const s=setup({grantOverrides:{preflight:async()=>{throw Error('missing table');}}}),res=await s.begin();
    assert.equal(s.read(res).status,'unavailable');
    assert.ok(!s.calls.length);
    const db=setup({grantOverrides:{save:async()=>{throw Error('stale intent');}}});
    assert.equal(db.read(await db.complete(await db.begin())).status,'unavailable');
});
test('disconnect deletes only selected scoped region via explicit POST',async()=>{
    const s=setup(),res=makeResponse();
    await s.handlers['POST /connect/zoho-mcp/disconnect'](s.req({body:{dc:'US'}}),res);
    assert.deepEqual(s.calls,[['clear',workspace,'US']]);assert.equal(res.url,'/connect?zoho_mcp=disconnected');
});
test('durable exchange and refresh use official regional token endpoint, handle rotation, fail closed',async()=>{
    for(const dc of ['IN','US']){
        const tokens=await protocol.exchangeCode(dc,{code:'mock.code',verifier:'v'.repeat(43),persist:true,fetchImpl:async()=>json({access_token:'mock.access',refresh_token:'mock.refresh'})});
        assert.equal(tokens.refreshToken,'mock.refresh');
        for(const rotated of [undefined,'mock.rotated']){
            const renewed=await protocol.refreshAccessToken(dc,{refreshToken:tokens.refreshToken,fetchImpl:async(url,opts)=>{
                assert.equal(url,protocol.regions[dc].tokenEndpoint);assert.equal(opts.redirect,'error');
                assert.equal(opts.body.get('grant_type'),'refresh_token');assert.equal(opts.body.get('resource'),protocol.regions[dc].resource);
                assert.equal(opts.body.get('client_id'),protocol.CLIENT_ID);assert.equal(opts.body.has('client_secret'),false);
                assert.equal(opts.body.get('refresh_token'),'mock.refresh');
                return json({access_token:'mock.new',refresh_token:rotated,token_type:'Bearer'});
            }});
            assert.deepEqual(renewed,{accessToken:'mock.new',refreshToken:rotated||'mock.refresh'});
        }
    }
    await assert.rejects(protocol.exchangeCode('IN',{code:'mock.code',verifier:'v'.repeat(43),persist:true,fetchImpl:async()=>json({access_token:'mock.access'})}),{code:'ZOHO_MCP_REFRESH_UNAVAILABLE'});
    for(const data of [{error:'private token data'},{access_token:'mock.token',refresh_token:'line\nbreak'},{access_token:'invalid token'}]){
        await assert.rejects(protocol.refreshAccessToken('IN',{refreshToken:'mock.refresh',fetchImpl:async()=>json(data)}),err=>!err.message.includes('private'));
    }
});
test('schema metadata opt-in retains only bounded structural JSON schemas, no tool descriptions',async()=>{
    const inputSchema={type:'object',properties:{limit:{type:'integer'}}};
    const metadata=await protocol.discoverTools('IN','mock.token',{includeSchemas:true,fetchImpl:async(_url,opts)=>{
        const body=JSON.parse(opts.body);
        if(body.method==='notifications/initialized')return new Response(null,{status:202});
        const result=body.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}}}:{tools:[{name:'read_mail',inputSchema,description:'ignored',outputSchema:{type:'object'}},{name:'other',inputSchema:{type:'array'}}]};
        return json({jsonrpc:'2.0',id:body.id,result});
    }});
    assert.deepEqual(metadata,[{name:'read_mail',inputSchema,outputSchema:{type:'object'}},{name:'other'}]);
});
test('grant store encrypts tenant/region-bound secret, requires current admin scope, consumes one-time intent',async()=>{
    const old=process.env.TOKEN_ENC_KEY;process.env.TOKEN_ENC_KEY=crypto.randomBytes(32).toString('base64');
    try{
        let encrypted,liveNonce=null,tokenCalls=0;
        const pool={currentWorkspace:()=>workspace,systemQuery:async(sql,params)=>{
            assert.equal(params[0],workspace.id);
            if(sql.startsWith('INSERT')){liveNonce=params[2];assert.notEqual(liveNonce,nonce);return {rowCount:1};}
            if(sql.startsWith('UPDATE')){if(liveNonce!==params[3])return {rowCount:0};encrypted=params[2];liveNonce=null;return {rowCount:1};}
            if(sql.startsWith('DELETE')){encrypted=null;liveNonce=null;return {rowCount:1};}
            return {rows:encrypted?[{region:'IN',refresh_verified_at:'2026-12-23T00:00:00Z',refresh_token_enc:encrypted}]:[]};
        },systemTransaction:async(fn)=>fn({query:async(sql,params)=>{
            assert.equal(params[0],workspace.id);
            if(sql.startsWith('SELECT'))return {rows:[{refresh_token_enc:encrypted}]};
            encrypted=params[2];return {rowCount:1};
        }})};
        const store=createGrantStore(pool);
        await assert.rejects(store.preflight(other));await assert.rejects(store.begin({...workspace,role:'employee'},'IN',nonce));
        await store.preflight(workspace);await store.begin(workspace,'IN',nonce);await store.save(workspace,'IN','mock.refresh',nonce);
        assert.doesNotMatch(encrypted,/mock.refresh/);
        assert.deepEqual(JSON.parse(cipher.decrypt(encrypted)),{version:1,organizationId:workspace.id,region:'IN',refreshToken:'mock.refresh'});
        await assert.rejects(store.save(workspace,'IN','mock.other',nonce));
        const listed=await store.list(workspace);assert.deepEqual(listed,[{region:'IN',status:'authorized',refresh_verified_at:'2026-12-23T00:00:00Z'}]);
        const refresh=region=>store.refresh(workspace,region,{env,fetchImpl:async()=>{tokenCalls++;return json({access_token:'mock.access',refresh_token:'mock.rotated'});}});
        await assert.rejects(refresh('US'));assert.equal(tokenCalls,0);
        assert.equal(await refresh('IN'),'mock.access');assert.equal(JSON.parse(cipher.decrypt(encrypted)).refreshToken,'mock.rotated');
        await store.begin(workspace,'IN',nonce);await store.clear(workspace,'IN');
        await assert.rejects(store.save(workspace,'IN','mock.refresh',nonce));assert.deepEqual(await store.list(workspace),[]);
    }finally{if(old===undefined)delete process.env.TOKEN_ENC_KEY;else process.env.TOKEN_ENC_KEY=old;}
});

test('review saved authorization refreshes only the scoped grant and returns signed metadata-only result',async()=>{
    let refreshed=null,options=null;
    const s=setup({
        grantOverrides:{refresh:async(...args)=>{refreshed=args;return 'mock.saved_access'}},
        protocolOverrides:{discoverProgressiveProducts:async(dc,access,opts)=>{assert.equal(dc,'IN');assert.equal(access,'mock.saved_access');options=opts;return {tools:[{name:'ZohoMCP_listTools',inputSchema:{type:'object',properties:{productName:{type:'string'}}}}],productReview:{state:'schema_unverified',serviceName:null}}}}
    });
    const res=makeResponse();
    await s.handlers['POST /connect/zoho-mcp/review'](s.req({body:{dc:'IN'}}),res);
    assert.equal(res.code,303);assert.equal(res.url,'/connect?zoho_mcp=result');
    assert.deepEqual(refreshed.slice(0,2),[workspace,'IN']);assert.equal(refreshed[2].env,env);
    assert.equal(typeof options.fetchImpl,'function');
    const report=s.read(res);
    assert.equal(report.status,'reviewed');assert.equal(report.toolCount,1);
    assert.equal(report.diagnostic.state,'PROGRESSIVE_REVIEW_REQUIRED');
    assert.doesNotMatch(JSON.stringify(res),/mock\.saved_access/);
    assert.deepEqual(s.calls,[]);
});
test('review rejects disabled, cross-workspace, employee, bad origin, missing session and invalid region before grant refresh',async()=>{
    const gate=setup({config:{PUBLIC_BASE_URL:origin}});
    const res=makeResponse();await gate.handlers['POST /connect/zoho-mcp/review'](gate.req({body:{dc:'IN'}}),res);assert.equal(res.code,404);
    let count=0;const s=setup({grantOverrides:{refresh:async()=>{count++;return 'mock.token';}}});
    for(const [over,expected] of [
        [{workspace:other},403],[{workspace:{...workspace,role:'employee'}},403],[{get:()=> 'https://other.test'},403],
        [{cookies:{}},403],[{body:{dc:'EU'}},400],[{body:{dc:['IN']}},400]
    ]){
        const result=makeResponse();await s.handlers['POST /connect/zoho-mcp/review'](s.req({body:{dc:'IN'},...over}),result);assert.equal(result.code,expected);
    }
    assert.equal(count,0);assert.deepEqual(s.calls,[]);
});
test('review errors are opaque and do not claim grant saved or successful disclosure',async()=>{
    for(const s of [
        setup({grantOverrides:{refresh:async()=>{throw Error('PRIVATE_TOKEN')}}}),
        setup({grantOverrides:{refresh:async()=> 'mock.token'},protocolOverrides:{discoverProgressiveProducts:async()=>{throw Error('PRIVATE_MAIL')}}})
    ]){
        const result=makeResponse();await s.handlers['POST /connect/zoho-mcp/review'](s.req({body:{dc:'IN'}}),result);
        assert.equal(s.read(result).status,'review_error');
        assert.doesNotMatch(JSON.stringify(result),/PRIVATE|mock\.token/);
    }
});

test('saved product review calls only documented listProducts with strictly empty argument contract',async()=>{
    const calls=[],tools=[
        {name:'ZohoMCP_listProducts',inputSchema:{type:'object',properties:{},required:[]}},
        {name:'ZohoMCP_executeTools',inputSchema:{type:'object',properties:{tool:{type:'string'}}}}
    ];
    const review=await protocol.discoverProgressiveProducts('IN','mock.token',{fetchImpl:async(url,opts)=>{
        assert.equal(url,protocol.regions.IN.resource);assert.equal(opts.redirect,'error');
        const body=JSON.parse(opts.body);calls.push(body);
        if(body.method==='notifications/initialized')return new Response(null,{status:202});
        const result=body.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}}}:
            body.method==='tools/list'?{tools}:{content:[{type:'text',text:JSON.stringify({products:[{service_name:'ZohoMail',email:'PRIVATE_MAIL'},{service_name:'PRIVATE_OTHER'}]})}]};
        return json({jsonrpc:'2.0',id:body.id,result});
    }});
    assert.deepEqual(calls.map(x=>x.method),['initialize','notifications/initialized','tools/list','tools/call']);
    assert.deepEqual(calls.at(-1).params,{name:'ZohoMCP_listProducts',arguments:{}});
    assert.deepEqual(review.productReview,{state:'mail_found',serviceName:'ZohoMail',mailReview:{stage:'features_unverified',tools:[],schemas:[]}});
    assert.doesNotMatch(JSON.stringify(review),/PRIVATE_MAIL|PRIVATE_OTHER/);
});
test('product discovery refuses nonempty, composed, constrained and malformed live schemas without invoking any wrapper',async()=>{
    for(const schema of [
        {type:'object',properties:{service_name:{type:'string'}}},
        {type:'object',properties:{},required:['foo']},
        {type:'object',properties:{},oneOf:[{required:['foo']}]},
        {type:'object',properties:{},minProperties:1},
        {type:'object',properties:[]},null
    ]){
        const calls=[];
        const review=await protocol.discoverProgressiveProducts('IN','mock.token',{fetchImpl:async(_url,opts)=>{
            const body=JSON.parse(opts.body);calls.push(body);
            if(body.method==='notifications/initialized')return new Response(null,{status:202});
            const result=body.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}}}:{tools:[{name:'ZohoMCP_listProducts',inputSchema:schema}]};
            return json({jsonrpc:'2.0',id:body.id,result});
        }});
        assert.ok(!calls.some(body=>body.method==='tools/call'));assert.equal(review.productReview.state,'schema_unverified');
    }
});

for (const nested of [false,true]) test('progressive metadata chain permits only service-approved read wrappers and five exact documented mail tool schemas (nested='+nested+')',async()=>{
 const {REQUIRED_TOOLS}=require('../src/zoho/mcpImportContract');
 const service={type:'string',enum:['ZohoMail']},object=(properties,required)=>({type:'object',properties,required});
 const wrap=schema=>nested?object({query_params:schema},['query_params']):schema;
 const args=value=>nested?{query_params:value}:value;
 const tools=[
    {name:'ZohoMCP_listProducts',inputSchema:object({},[])},
    {name:'ZohoMCP_getFeatures',inputSchema:wrap(object({service_name:service},['service_name']))},
    {name:'ZohoMCP_listTools',inputSchema:wrap(object({service_name:service,groups:{type:'array',items:{type:'string'}},page:{type:'integer',minimum:1}},['service_name','page']))},
    {name:'ZohoMCP_getSchema',inputSchema:wrap(object({service_name:service,tool_names:{type:'array',items:{type:'string'},minItems:1,maxItems:5}},['service_name','tool_names']))},
    {name:'ZohoMCP_executeTool',inputSchema:object({},[])}
 ];
 const calls=[],review=await protocol.discoverProgressiveProducts('IN','mock.token',{fetchImpl:async(_url,opts)=>{
    const body=JSON.parse(opts.body);
    if(body.method==='notifications/initialized')return new Response(null,{status:202});
    let result;
    if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}}};
    else if(body.method==='tools/list')result={tools};
    else{
        const {name}=body.params;calls.push(body.params);
        if(name==='ZohoMCP_listProducts')result={structuredContent:{products:[{service_name:'ZohoMail'}]}};
        else if(name==='ZohoMCP_getFeatures')result={structuredContent:{features:[{group:'PRIVATE'}]}};
        else if(name==='ZohoMCP_listTools')result={structuredContent:{tools:[...REQUIRED_TOOLS.map(name=>({tool_name:name})),{tool_name:'sendEmail'}]}};
        else if(name==='ZohoMCP_getSchema')result={structuredContent:{tools:REQUIRED_TOOLS.map(name=>({tool_name:name,input_schema:object({account_id:{type:'string',default:'PRIVATE'}},['account_id'])}))}};
        else throw Error('Unknown tool called');
    }
    return json({jsonrpc:'2.0',id:body.id,result});
 }});
 assert.deepEqual(calls,[
    {name:'ZohoMCP_listProducts',arguments:{}},
    {name:'ZohoMCP_getFeatures',arguments:args({service_name:'ZohoMail'})},
    {name:'ZohoMCP_listTools',arguments:args({service_name:'ZohoMail',page:1})},
    {name:'ZohoMCP_getSchema',arguments:args({service_name:'ZohoMail',tool_names:[...REQUIRED_TOOLS]})}
 ]);
 assert.equal(review.productReview.mailReview.stage,'schemas_discovered');
 assert.deepEqual(review.productReview.mailReview.tools,REQUIRED_TOOLS);
 assert.equal(review.productReview.mailReview.schemas.length,REQUIRED_TOOLS.length);
 assert.doesNotMatch(JSON.stringify(review.productReview),/PRIVATE|sendEmail/);
 const report=require('../src/zoho/mcpDiagnostic').diagnoseImport('IN',review.tools,review.productReview);
 assert.ok(require('../src/zoho/mcpDiagnostic').encodeDiagnostic(report));
});
test('unreviewed metadata constraints and unrecognized names fail closed',()=>{
 const {planMetadataArgs}=require('../src/zoho/mcpProgressiveReview');
 const schema={type:'object',properties:{service_name:{type:'string'},groups:{type:'array',items:{type:'string'}}},required:['service_name','groups']};
 const tools=[{name:'ZohoMCP_listTools',inputSchema:schema}];
 assert.equal(planMetadataArgs(tools,'ZohoMCP_listTools','ZohoMail'),null);
 assert.equal(planMetadataArgs(tools,'ZohoMCP_executeTools','ZohoMail'),null);
 assert.equal(planMetadataArgs(tools,'ZohoMCP_listTools','private@host.test'),null);
 const constrained=[{name:'ZohoMCP_getSchema',inputSchema:{type:'object',properties:{service_name:{type:'string'},tool_name:{type:'string'}},required:['service_name','tool_name']}}];
 assert.equal(planMetadataArgs(constrained,'ZohoMCP_getSchema','ZohoMail',['sendEmail']),null);
 assert.deepEqual(planMetadataArgs(constrained,'ZohoMCP_getSchema','ZohoMail',['getMailAccounts']),{service_name:'ZohoMail',tool_name:'getMailAccounts'});
});

test('nested query metadata fails closed for unknown constraints and mutations',()=>{
 const {planMetadataArgs}=require('../src/zoho/mcpProgressiveReview');
 const nested={type:'object',properties:{query_params:{type:'object',properties:{service_name:{type:'string'},tool_name:{type:'string'}},required:['service_name','tool_name']}},required:['query_params']};
 const tools=[{name:'ZohoMCP_getSchema',inputSchema:nested}];
 assert.deepEqual(planMetadataArgs(tools,'ZohoMCP_getSchema','ZohoMail',['getMailAccounts']),{query_params:{service_name:'ZohoMail',tool_name:'getMailAccounts'}});
 assert.equal(planMetadataArgs(tools,'ZohoMCP_getSchema','ZohoMail',['sendEmail']),null);
 const extra=structuredClone(nested);extra.properties.query_params.required.push('unknown');
 assert.equal(planMetadataArgs([{name:'ZohoMCP_getSchema',inputSchema:extra}],'ZohoMCP_getSchema','ZohoMail',['getMailAccounts']),null);
 const composed=structuredClone(nested);composed.properties.query_params.oneOf=[{}];
 assert.equal(planMetadataArgs([{name:'ZohoMCP_getSchema',inputSchema:composed}],'ZohoMCP_getSchema','ZohoMail',['getMailAccounts']),null);
});

test('live dual schema selectors query exact documented names when listing is incomplete',async()=>{
 const {reviewMailMetadata}=require('../src/zoho/mcpProgressiveReview');
 const {REQUIRED_TOOLS}=require('../src/zoho/mcpImportContract');
 const object=(properties,required)=>({type:'object',properties,required});
 const service={type:'string'};
 const wrap=(properties,required)=>object({query_params:object(properties,required)},['query_params']);
 const tools=[
   {name:'ZohoMCP_getFeatures',inputSchema:wrap({service_name:service},['service_name'])},
   {name:'ZohoMCP_listTools',inputSchema:wrap({service_name:service,groups:{type:'array',items:{type:'string'}}},['service_name'])},
   {name:'ZohoMCP_getSchema',inputSchema:wrap({service_name:service,tool_name:{type:'string'},tool_names:{type:'array',items:{type:'string'}}},['service_name'])}
 ];
 const calls=[];
 const review=await reviewMailMetadata(tools,'ZohoMail',async(name,args)=>{
   calls.push([name,args]);
   if(name==='ZohoMCP_getFeatures')return {structuredContent:{features:[]}};
   if(name==='ZohoMCP_listTools')return {structuredContent:{tools:[]}};
   if(name==='ZohoMCP_getSchema')return {structuredContent:{schemas:Object.fromEntries(REQUIRED_TOOLS.map(n=>[n,object({},[])]))}};
   throw Error('unexpected tool');
 });
 assert.deepEqual(calls.at(-1),['ZohoMCP_getSchema',{query_params:{service_name:'ZohoMail',tool_names:[...REQUIRED_TOOLS]}}]);
 assert.deepEqual(review.tools,REQUIRED_TOOLS);
 assert.equal(review.stage,'schemas_discovered');
 assert.equal(review.schemas.length,5);
});

test('live wrappers use validated pagination and singular fallback without any execution',async()=>{
 const {REQUIRED_TOOLS}=require('../src/zoho/mcpImportContract');
 const object=(properties,required)=>({type:'object',properties,required});
 const service={type:'string'};
 const wrap=(properties,required)=>object({query_params:object(properties,required)},['query_params']);
 const tools=[
   {name:'ZohoMCP_listProducts',inputSchema:object({},[])},
   {name:'ZohoMCP_getFeatures',inputSchema:wrap({service_name:service},['service_name'])},
   {name:'ZohoMCP_listTools',inputSchema:wrap({service_name:service,page:{type:'integer',minimum:1},page_size:{type:'integer',minimum:1,maximum:50}},['service_name'])},
   {name:'ZohoMCP_getSchema',inputSchema:wrap({service_name:service,tool_name:{type:'string'},tool_names:{type:'array',items:{type:'string'}}},['service_name'])},
   {name:'ZohoMCP_executeTool',inputSchema:object({},[])}
 ];
 const calls=[],review=await protocol.discoverProgressiveProducts('IN','mock.token',{fetchImpl:async(_url,opts)=>{
    const body=JSON.parse(opts.body);
    if(body.method==='notifications/initialized')return new Response(null,{status:202});
    let result;
    if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}}};
    else if(body.method==='tools/list')result={tools};
    else{
        const {name,arguments:args}=body.params;calls.push(body.params);
        if(name==='ZohoMCP_listProducts')result={structuredContent:{products:[{service_name:'ZohoMail'}]}};
        else if(name==='ZohoMCP_getFeatures')result={structuredContent:{features:[]}};
        else if(name==='ZohoMCP_listTools'){
            assert.equal(args.query_params.page_size,50);
            const names=args.query_params.page===1?[REQUIRED_TOOLS[0]]:REQUIRED_TOOLS.slice(1);
            result={structuredContent:{data:JSON.stringify({items:names.map(name=>({name}))})}};
        }else if(name==='ZohoMCP_getSchema'){
            if(args.query_params.tool_names)result={isError:true,content:[]};
            else if(args.query_params.tool_name===REQUIRED_TOOLS[0])result={structuredContent:{tool_name:REQUIRED_TOOLS[0],schema:object({},[])}};
            else throw Error('Unexpected tool name');
        }else throw Error('Unknown tool called');
    }
    return json({jsonrpc:'2.0',id:body.id,result});
 }});
 assert.deepEqual(calls.map(c=>c.name),['ZohoMCP_listProducts','ZohoMCP_getFeatures','ZohoMCP_listTools','ZohoMCP_listTools','ZohoMCP_getSchema','ZohoMCP_getSchema']);
 assert.deepEqual(review.productReview.mailReview.tools,REQUIRED_TOOLS);
 assert.equal(review.productReview.mailReview.stage,'schemas_unverified');
 assert.equal(review.productReview.mailReview.schemas.length,1);
});

test('metadata trace limits provider output to non-mail structural keys and operation-like names',()=>{
 const {metadataTrace}=require('../src/zoho/mcpProgressiveReview');
 const trace=metadataTrace({structuredContent:{tools:[{name:'getMailAccounts',description:'PRIVATE_TOKEN'}],groups:['Mail Accounts'],privateValue:'SECRET',message:'invalid secret@example.com',account_id:'1000.private.account'}});
 assert.deepEqual(trace.readNames,['getMailAccounts']);
 assert.deepEqual(trace.groups,['Mail Accounts']);
 assert.deepEqual(trace.errors,['invalid']);
 assert.doesNotMatch(JSON.stringify(trace),/PRIVATE_TOKEN|SECRET|example.com|1000.private/);
});

test('actual Zoho progressive service names and read groups permit only exact prefixed read schemas',async()=>{
 const {REQUIRED_TOOLS}=require('../src/zoho/mcpImportContract');
 const {planMetadataArgs}=require('../src/zoho/mcpProgressiveReview');
 const names=['ZohoMail_list_accounts','ZohoMail_get_account','ZohoMail_list_folders','ZohoMail_list_mails','ZohoMail_get_mail_plain_content'];
 const object=(properties,required)=>({type:'object',properties,required});
 const wrap=(properties,required)=>object({query_params:object(properties,required)},['query_params']);
 const service={type:'string'};
 const tools=[
  {name:'ZohoMCP_listProducts',inputSchema:object({},[])},
  {name:'ZohoMCP_getFeatures',inputSchema:wrap({service_name:service},['service_name'])},
  {name:'ZohoMCP_listTools',inputSchema:wrap({service_name:service,groups:{type:'array',items:{type:'string'},maxItems:5},page:{type:'integer'},page_size:{type:'integer'}},['service_name'])},
  {name:'ZohoMCP_getSchema',inputSchema:wrap({service_name:service,tool_name:{type:'string'},tool_names:{type:'array',items:{type:'string'}}},['service_name'])},
  {name:'ZohoMCP_executeTool',inputSchema:object({},[])}
 ];
 const calls=[],review=await protocol.discoverProgressiveProducts('IN','mock.token',{fetchImpl:async(_url,opts)=>{
   const body=JSON.parse(opts.body);
   if(body.method==='notifications/initialized')return new Response(null,{status:202});
   let result;
   if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}}};
   else if(body.method==='tools/list')result={tools};
   else{
      const {name,arguments:args}=body.params;calls.push(body.params);
      if(name==='ZohoMCP_listProducts')result={structuredContent:{data:{products:[{service_name:'ZohoMail'}]}}};
      else if(name==='ZohoMCP_getFeatures')result={structuredContent:{data:{groups:[{name:'Accounts'},{name:'Folders'},{name:'Messages'},{name:'Message Actions'}]}}};
      else if(name==='ZohoMCP_listTools'){
        assert.deepEqual(args.query_params.groups,['Accounts','Folders','Messages']);
        result={structuredContent:{data:{tools:[...names.map(name=>({name})),{name:'ZohoMail_sendEmail'}]}}};
      }else if(name==='ZohoMCP_getSchema'){
        assert.deepEqual(args.query_params.tool_names,names);
        result={structuredContent:{data:{tools:names.map(name=>({name,input_schema:object({},[])}))}}};
      }else throw Error('unknown wrapper');
   }
   return json({jsonrpc:'2.0',id:body.id,result});
 }});
 assert.equal(review.productReview.mailReview.stage,'schemas_discovered');
 assert.deepEqual(review.productReview.mailReview.tools,REQUIRED_TOOLS);
 assert.equal(planMetadataArgs(tools,'ZohoMCP_getSchema','ZohoMail',['ZohoMail_send_mail']),null);
 assert.equal(planMetadataArgs(tools,'ZohoMCP_listTools','ZohoMail',[],{groups:['Message Actions']}),null);
});

test('initial read import rejects unauthorized workspace, origin, region and missing session before refreshing',async()=>{
 const s=setup({grantOverrides:{refresh:async()=>{throw Error('must not refresh');}}});
 for(const [over,status] of [[{workspace:other},403],[{get:()=> 'https://other.test'},403],[{cookies:{}},403],[{body:{dc:'US'}},400]]){
  const res=makeResponse();await s.handlers['POST /connect/zoho-mcp/import'](s.req({body:{dc:'IN'},...over}),res);
  assert.equal(res.code,status);
 }
});
