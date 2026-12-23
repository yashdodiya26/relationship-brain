'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const signup=require('../src/security/publicRegistration');
const env={EMPLOYEE_AUTH_ENABLED:'true',WORKSPACE_ONBOARDING_ENABLED:'true',NEW_COMPANY_SIGNUP_ENABLED:'true',REGISTRATION_SMTP_VERIFIED:'true',MULTI_TENANT_RELEASE_VERIFIED:'true',PUBLIC_BASE_URL:'https://app.example/',SESSION_SECRET:'s'.repeat(32)};
const cfg={base:'https://provider.example',key:'public',issuer:'https://provider.example/auth/v1'};
const identity={email:'owner@example.com',issuer:cfg.issuer,subject:'11111111-2222-4333-8444-555555555555'};
const settings={disable_signup:false,external:{email:true},mailer_autoconfirm:false};
const pool={systemQuery:async()=>({rows:[{ready:true}]})};
const reply=body=>({ok:true,json:async()=>body});
test('all explicit release flags and canonical HTTPS base required',()=>{
 assert.equal(signup.registrationConfigured(env),true);
 for(const k of ['EMPLOYEE_AUTH_ENABLED','WORKSPACE_ONBOARDING_ENABLED','NEW_COMPANY_SIGNUP_ENABLED','REGISTRATION_SMTP_VERIFIED','MULTI_TENANT_RELEASE_VERIFIED']){
  assert.equal(signup.registrationConfigured({...env,[k]:'false'}),false);
 }
 assert.equal(signup.registrationConfigured({...env,PUBLIC_BASE_URL:'https://app.example/path'}),false);
 assert.equal(signup.registrationConfigured({...env,PUBLIC_BASE_URL:'https://user@site.example'}),false);
});
test('single-workspace DB blocks signup before provider call',async()=>{
 let calls=0;
 assert.equal(await signup.ready(cfg,{systemQuery:async()=>({rows:[{ready:false}]})},env,async()=>{calls++;return reply(settings)}),false);
 assert.equal(calls,0);
 assert.match(signup.PREFLIGHT_SQL,/organizations_single_workspace_guard/);
 assert.match(signup.PREFLIGHT_SQL,/clients_email_key/);
 assert.match(signup.PREFLIGHT_SQL,/relrowsecurity/);
});
test('signup preflight rejects disabled signup, autoconfirm, incomplete settings and unavailable checks',async()=>{
 for(const result of [{...settings,disable_signup:true},{...settings,mailer_autoconfirm:true},{...settings,mailer_autoconfirm:undefined},{...settings,external:{email:false}}]){
  assert.equal(await signup.ready(cfg,pool,env,async()=>reply(result)),false);
 }
 assert.equal(await signup.ready(cfg,{systemQuery:async()=>{throw Error('db')}},env),false);
 assert.equal(await signup.ready(cfg,pool,env,async()=>{throw Error('provider')}),false);
 assert.equal(await signup.ready(cfg,pool,env,async()=>reply(settings)),true);
});
test('intent metadata is signed and bound to verified email, issuer and expiry',()=>{
 const now=Date.now();const intent=signup.createIntent(identity.email,'ABC Company',identity.issuer,env.SESSION_SECRET,now);
 assert.equal(signup.readIntent(intent,identity,env.SESSION_SECRET,now),'ABC Company');
 assert.equal(signup.readIntent(intent,{...identity,email:'other@example.com'},env.SESSION_SECRET,now),null);
 assert.equal(signup.readIntent(intent,{...identity,issuer:'https://other.test'},env.SESSION_SECRET,now),null);
 assert.equal(signup.readIntent(intent,identity,env.SESSION_SECRET,now+8*86400000),null);
 assert.equal(signup.readIntent(intent.slice(0,-1)+(intent.endsWith('x')?'y':'x'),identity,env.SESSION_SECRET,now),null);
 assert.equal(signup.readIntent(intent,identity,'z'.repeat(32),now),null);
});
function provider(user){return async url=>reply(url.endsWith('/settings')?settings:user)}
test('confirmed email without signed registration intent cannot provision a workspace',async()=>{
 let writes=0;const enroll=async()=>{writes++;return {created:true}};
 const user={id:identity.subject,email:identity.email,email_confirmed_at:'2026-01-01',user_metadata:{rb_registration_intent:'fake'}};
 assert.deepEqual(await signup.finishRegistration(cfg,'test.token',pool,enroll,env,provider(user)),{status:403});
 assert.equal(writes,0);
});
test('unconfirmed email cannot provision even with a signed intent',async()=>{
 let writes=0;const enroll=async()=>{writes++;return {created:true}};
 const user={id:identity.subject,email:identity.email,user_metadata:{rb_registration_intent:signup.createIntent(identity.email,'Company',identity.issuer,env.SESSION_SECRET)}};
 assert.deepEqual(await signup.finishRegistration(cfg,'test.token',pool,enroll,env,provider(user)),{status:401});
 assert.equal(writes,0);
});
test('verified identity and signed intent create a workspace through server-side enrollment only',async()=>{
 const user={id:identity.subject,email:identity.email,email_confirmed_at:'2026-01-01',user_metadata:{rb_registration_intent:signup.createIntent(identity.email,'Company',identity.issuer,env.SESSION_SECRET)}};
 const enroll=async(who,name,invite)=>{assert.equal(who.subject,identity.subject);assert.equal(name,'Company');assert.equal(invite,'');return {created:true}};
 assert.deepEqual(await signup.finishRegistration(cfg,'test.token',pool,enroll,env,provider(user)),{status:200});
 assert.deepEqual(await signup.finishRegistration(cfg,'test.token',pool,async()=>({blocked:true}),env,provider(user)),{status:503});
 assert.deepEqual(await signup.finishRegistration(cfg,'test.token',pool,async()=>({existing:true}),env,provider(user)),{status:200});
});
