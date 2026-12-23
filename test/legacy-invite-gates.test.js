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
        handlers['GET /employee/login']({},res);assert.equal(res.code,200);assert.match(res.body,/employee login/);
    });
});
