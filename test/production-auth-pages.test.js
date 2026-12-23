'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const load=Module._load;
Module._load=function(request,parent,...rest){
 if(request==='../db/pool'&&parent.filename.includes('/security/'))return {};
 return load.call(this,request,parent,...rest);
};
let auth;
try{auth=require('../src/security/auth');}finally{Module._load=load;}
const {renderAuthPage}=require('../src/security/authPages');
function response(){return {code:200,headers:{},type(){return this},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},send(body){this.body=body;return this},sendStatus(n){this.code=n;return this}}}
function routes(){
 const handlers={};const app={get:(p,...h)=>{handlers['GET '+p]??=h.at(-1)},post:(p,...h)=>{handlers['POST '+p]??=h.at(-1)}};
 const express={urlencoded:()=>()=>{},json:()=>()=>{}};
 // The old onboarding module also imports the DB pool; mock module loading.
 Module._load=function(request,parent,...rest){if(request==='../db/pool'&&parent.filename.includes('/security/'))return {};return load.call(this,request,parent,...rest)};
 try{auth.mountAuthRoutes(app,express);}finally{Module._load=load;}
 return handlers;
}
test('default live login offers email/password, registration and legacy access',()=>{
 process.env.EMPLOYEE_AUTH_ENABLED='true';process.env.SUPABASE_URL='https://provider.test';process.env.SUPABASE_PUBLISHABLE_KEY='public';
 const h=routes(),res=response();h['GET /login']({query:{}},res);
 assert.match(res.body,/action="\/employee\/login"/);assert.match(res.body,/href="\/register"/);assert.match(res.body,/href="\/login\?legacy=1"/);assert.match(res.headers['Content-Security-Policy'],/frame-ancestors 'none'/);
 const legacy=response();h['GET /login']({query:{legacy:'1'}},legacy);assert.match(legacy.body,/action="\/login"/);assert.match(legacy.body,/href="\/register"/);
});
test('registration landing opens without submitting credentials while SMTP pending',async()=>{
 const h=routes(),res=response();await h['GET /register']({},res);
 assert.equal(res.code,200);assert.match(res.body,/fieldset disabled/);assert.match(res.body,/email verification is being configured/);assert.doesNotMatch(res.body,/method="post"/);
 const post=response();await h['POST /register']({},post);assert.equal(post.code,503);
});
test('legacy fallback remains accessible when account authentication is disabled',()=>{
 process.env.EMPLOYEE_AUTH_ENABLED='false';const h=routes(),res=response();h['GET /login']({query:{}},res);assert.match(res.body,/action="\/login"/);
});
test('pending page does not expose credentials or a fake submission control',()=>{
 const html=renderAuthPage('registration-pending',{password:'SECRET'});assert.doesNotMatch(html,/SECRET/);assert.match(html,/type="button" disabled/);
});
