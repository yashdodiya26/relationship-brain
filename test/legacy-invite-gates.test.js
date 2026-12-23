'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');

let transactionCount=0;
const calls=[];
const pool={systemTransaction:async fn=>{
    transactionCount++;
    return fn({query:async(sql,params)=>{
        calls.push({sql,params});
        if(sql.startsWith('SELECT organization_id'))return {rows:[]};
        if(sql.startsWith('INSERT INTO organizations'))return {rows:[{id:'organization-created'}]};
        return {rows:[]};
    }});
}};
const original=Module._load;
Module._load=function(request,parent,...rest){
    if(request==='../db/pool'&&parent.filename.includes('/security/'))return pool;
    return original.call(this,request,parent,...rest);
};
let onboarding,auth;
try{
    onboarding=require('../src/security/onboarding');
    auth=require('../src/security/auth');
}finally{Module._load=original;}

function router(){
    const handlers={};
    const app={get:(p,...h)=>handlers['GET '+p]=h.at(-1),post:(p,...h)=>handlers['POST '+p]=h.at(-1)};
    return {app,handlers,express:{urlencoded:()=>()=>{},json:()=>()=>{}}};
}
function response(){return {code:200,body:null,type(){return this},setHeader(){},status(n){this.code=n;return this},send(body){this.body=body;return this},json(body){this.body=body;return this},sendStatus(n){this.code=n;return this}}}
function env(values,fn){const previous=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));return Promise.resolve().then(async()=>{
    Object.assign(process.env,values);return fn();
}).finally(()=>{for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});}

test('legacy invitation cannot create membership or consume a token, regardless of verified identity',async()=>{
    transactionCount=0;
    assert.deepEqual(await onboarding.enroll({issuer:'issuer',subject:'verified'},'company','a'.repeat(64)),{invalidInvite:true});
    assert.equal(transactionCount,0);
});
test('verified self-service can still create its own owner workspace',async()=>{
    calls.length=0;
    assert.deepEqual(await onboarding.enroll({issuer:'issuer',subject:'verified'},'Company',''),{created:true});
    assert.ok(calls.some(c=>c.sql.startsWith('INSERT INTO organizations')));
    assert.deepEqual(calls.at(-1).params,['organization-created','issuer','verified','owner']);
    assert.equal(calls.some(c=>c.sql.includes('workspace_invitations')),false);
});
test('retired raw-code API returns 410 even when public onboarding is enabled',async()=>{
    await env({WORKSPACE_ONBOARDING_ENABLED:'true'},()=>{
        transactionCount=0;
        const {app,handlers}=router();onboarding.mountInviteRoutes(app);
        const res=response();
        handlers['POST /api/workspace/invitations']({workspace:{id:'x',role:'owner'},body:{role:'employee',email:'employee@example.test'}},res);
        assert.equal(res.code,410);
        assert.equal(transactionCount,0);
    });
});
test('old onboarding form and submitted invitation code do not bypass manual route',async()=>{
    await env({WORKSPACE_ONBOARDING_ENABLED:'true'},async()=>{
        const {app,handlers,express}=router();
        let checks=0;
        onboarding.mountOnboardingRoutes(app,express,{employeeConfig:()=>({}),countAttempt:async()=>{checks++;return 1},loginBucket:()=>''});
        const page=response();handlers['GET /onboard']({},page);
        assert.doesNotMatch(page.body,/name="invite"/);
        const res=response();await handlers['POST /onboard']({body:{email:'employee@example.test',password:'password',invite:'a'.repeat(64)}},res);
        assert.equal(res.code,410);assert.equal(checks,0);
    });
});
test('employee login feature rejects malformed provider origin before exposing a login route',async()=>{
    await env({EMPLOYEE_AUTH_ENABLED:'true',SUPABASE_URL:'https://user:pass@provider.example.test',SUPABASE_PUBLISHABLE_KEY:'public'},()=>{
        const {app,handlers,express}=router();auth.mountAuthRoutes(app,express);
        let res=response();handlers['GET /employee/login']({},res);assert.equal(res.code,404);
        process.env.SUPABASE_URL='https://provider.example.test/path';res=response();
        handlers['GET /employee/login']({},res);assert.equal(res.code,404);
        process.env.SUPABASE_URL='https://provider.example.test';res=response();
        handlers['GET /employee/login']({},res);assert.equal(res.code,200);assert.match(res.body,/action="\/employee\/login"/);
    });
});

test('public signup and verification callback remain disabled until explicit sender-ready registration flag',async()=>{
 await env({WORKSPACE_ONBOARDING_ENABLED:'true',WORKSPACE_REGISTRATION_ENABLED:'false',PUBLIC_BASE_URL:'https://app.example.test'},async()=>{
  const {app,handlers,express}=router();
  onboarding.mountOnboardingRoutes(app,express,{employeeConfig:()=>({base:'https://auth.example.test',key:'pub',issuer:'issuer'}),countAttempt:async()=>1,loginBucket:()=>''});
  for(const route of ['GET /register','POST /register','GET /onboard/confirm','POST /onboard/confirm']){
   const res=response();await handlers[route]({},res);assert.equal(res.code,404,route);
  }
  const setup=response();handlers['GET /onboard']({},setup);assert.equal(setup.code,200);assert.doesNotMatch(setup.body,/href="\/register"/);
 });
});
test('signup submits well-formed company metadata and callback but never issues a workspace session',async()=>{
 await env({WORKSPACE_ONBOARDING_ENABLED:'true',WORKSPACE_REGISTRATION_ENABLED:'true',WORKSPACE_REGISTRATION_MODE:'public',PUBLIC_BASE_URL:'https://app.example.test'},async()=>{
  const {app,handlers,express}=router();
  onboarding.mountOnboardingRoutes(app,express,{employeeConfig:()=>({base:'https://auth.example.test',key:'pub',issuer:'issuer'}),countAttempt:async()=>1,loginBucket:()=>''});
  const before=global.fetch;
  try{
   const events=[];
   global.fetch=async(url,options)=>{events.push({url:String(url),body:JSON.parse(options.body)});return {ok:true,json:async()=>({id:'user'})}};
   transactionCount=0;
   const req={ip:'test',body:{email:' Person@Example.test ',company:'Example Ltd',password:'sufficiently-long-password'}};
   const res=response();await handlers['POST /register'](req,res);
   assert.equal(res.code,200);assert.equal(transactionCount,0);
   assert.equal(new URL(events[0].url).searchParams.get('redirect_to'),'https://app.example.test/onboard/confirm');
   assert.deepEqual(events[0].body.data,{rb_company_name:'Example Ltd'});
   assert.equal(events[0].body.email,'person@example.test');
   assert.doesNotMatch(res.body,/sufficiently-long-password|href="\/register"/);
   global.fetch=async()=>({ok:true,json:async()=>({access_token:'unexpected'})});
   const automatic=response();await handlers['POST /register'](req,automatic);assert.equal(automatic.code,503);assert.equal(transactionCount,0);
  }finally{global.fetch=before;}
 });
});
test('verification activates only a provider-confirmed identity with company metadata',async()=>{
 await env({WORKSPACE_ONBOARDING_ENABLED:'true',WORKSPACE_REGISTRATION_ENABLED:'true',WORKSPACE_REGISTRATION_MODE:'public',PUBLIC_BASE_URL:'https://app.example.test'},async()=>{
  const {app,handlers,express}=router();
  onboarding.mountOnboardingRoutes(app,express,{employeeConfig:()=>({base:'https://auth.example.test',key:'pub',issuer:'issuer'}),countAttempt:async()=>1,loginBucket:()=>''});
  transactionCount=0;
  const req={get:()=> 'Bearer valid.token',ip:'test'};
  const before=global.fetch;
  try{
   global.fetch=async()=>({ok:true,json:async()=>({id:'user',email:'person@example.test',user_metadata:{rb_company_name:'Example Ltd'}})});
   const res=response();await handlers['POST /onboard/confirm'](req,res);assert.equal(res.code,403);assert.equal(transactionCount,0);
   global.fetch=async(url,options)=>{assert.equal(url,'https://auth.example.test/auth/v1/user');assert.equal(options.headers.Authorization,'Bearer valid.token');return {ok:true,json:async()=>({id:'user',email:'person@example.test',email_confirmed_at:'2026-01-01',user_metadata:{rb_company_name:'Example Ltd'}})}};
   const ok=response();await handlers['POST /onboard/confirm'](req,ok);assert.equal(ok.code,200);assert.deepEqual(ok.body,{ok:true});assert.equal(transactionCount,1);
   assert.deepEqual(calls.at(-1).params,['organization-created','issuer','user','owner']);
  }finally{global.fetch=before;}
 });
});

test('test signup refuses unapproved recipient before provider or database access',async()=>{
 await env({WORKSPACE_ONBOARDING_ENABLED:'true',WORKSPACE_REGISTRATION_ENABLED:'true',WORKSPACE_REGISTRATION_MODE:'test',WORKSPACE_REGISTRATION_TEST_EMAIL:'Owner@example.test',PUBLIC_BASE_URL:'https://app.example.test'},async()=>{
  const {app,handlers,express}=router();
  onboarding.mountOnboardingRoutes(app,express,{employeeConfig:()=>({base:'https://auth.example.test',key:'pub',issuer:'issuer'}),countAttempt:async()=>1,loginBucket:()=>''});
  const before=global.fetch;let calls=0;
  try{
   global.fetch=async()=>{calls++;return {ok:true,json:async()=>({id:'user'})}};
   const page=response();handlers['GET /register']({},page);assert.equal(page.code,200);assert.match(page.body,/Testing mode/);assert.doesNotMatch(page.body,/Owner@example/);
   const req={ip:'test',body:{email:'other@example.test',company:'Example Ltd',password:'sufficiently-long-password'}};
   const denied=response();await handlers['POST /register'](req,denied);assert.equal(denied.code,403);assert.equal(calls,0);
   const allowed=response();req.body.email='OWNER@example.test';await handlers['POST /register'](req,allowed);assert.equal(allowed.code,200);assert.equal(calls,1);
   global.fetch=async()=>({ok:true,json:async()=>({id:'user',email:'other@example.test',email_confirmed_at:'2026-01-01',user_metadata:{rb_company_name:'Example Ltd'}})});
   transactionCount=0;const confirm=response();await handlers['POST /onboard/confirm']({get:()=> 'Bearer valid.token',ip:'test'},confirm);assert.equal(confirm.code,403);assert.equal(transactionCount,0);
   process.env.WORKSPACE_REGISTRATION_TEST_EMAIL='';assert.equal(onboarding.registrationEnabled(),false);
   process.env.WORKSPACE_REGISTRATION_MODE='misconfigured';assert.equal(onboarding.registrationEnabled(),false);
  }finally{global.fetch=before;}
 });
});
