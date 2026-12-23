'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {renderAuthPage,sendAuthPage}=require('../src/security/authPages');
test('workspace sign-in is accessible, posts email/password, and only advertises enabled registration',()=>{
 const html=renderAuthPage('login',{registrationEnabled:true});
 assert.match(html,/<form method="post" action="\/employee\/login">/);
 assert.match(html,/<label for="email">Email address<\/label>/);
 assert.match(html,/type="email" autocomplete="username"/);
 assert.match(html,/autocomplete="current-password"/);
 assert.match(html,/href="\/register"/);
 assert.match(html,/href="\/employee\/forgot-password"/);
 assert.match(html,/href="\/login\?legacy=1"/);
 assert.doesNotMatch(renderAuthPage('login',{registrationEnabled:false}),/href="\/register"/);
 assert.match(renderAuthPage('login',{registrationEnabled:false}),/New company registration is currently unavailable/);
 assert.match(renderAuthPage('login',{registrationEnabled:false,setupEnabled:true}),/href="\/onboard"/);
 assert.doesNotMatch(renderAuthPage('login',{legacyEnabled:false}),/href="\/login\?legacy=1"/);
});
test('legacy path remains independent, with password form and conditional workspace access',()=>{
 const html=renderAuthPage('legacy',{employeeEnabled:true});
 assert.match(html,/<form method="post" action="\/login">/);
 assert.match(html,/name="password" type="password"/);
 assert.match(html,/href="\/employee\/login"/);
 assert.doesNotMatch(renderAuthPage('legacy'),/href="\/employee\/login"/);
});
test('company registration and manual verified setup use exact backend field names and constraints',()=>{
 const reg=renderAuthPage('register',{});
 assert.match(reg,/action="\/register"/);
 assert.match(reg,/name="company" type="text" autocomplete="organization" maxlength="120"/);
 assert.match(reg,/name="email" type="email"/);
 assert.match(reg,/name="password" type="password" autocomplete="new-password" minlength="12" maxlength="72"/);
 const onboard=renderAuthPage('onboard');
 assert.match(onboard,/action="\/onboard"/);
 assert.match(onboard,/name="company"/);
 assert.match(onboard,/autocomplete="current-password"/);
});
test('template never reflects HTML from server error, email, company or supplied password value',()=>{
 const payload='<script>alert(1)</script>"';
 const html=renderAuthPage('register',{error:payload,email:payload,company:payload,password:'DO_NOT_RENDER'});
 assert.doesNotMatch(html,/<script>alert/);
 assert.match(html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;/);
 assert.doesNotMatch(html,/DO_NOT_RENDER/);
 assert.match(html,/role="alert"/);
});
test('pending state gives retry without claiming account or workspace access',()=>{
 const html=renderAuthPage('verify');
 assert.match(html,/If your email is eligible/);
 assert.match(html,/check your spam folder/);
 assert.match(html,/href="\/onboard"/);
 assert.doesNotMatch(html,/workspace created|successfully registered/i);
});
test('all authentication pages use nonce CSP and disable caching',()=>{
 const headers={};
 const response={setHeader(k,v){headers[k]=v},status(v){this.code=v;return this},type(v){this.mime=v;return this},send(html){this.html=html;return this}};
 sendAuthPage(response,'confirm',{status:200});
 const nonce=headers['Content-Security-Policy'].match(/style-src 'nonce-([^']+)'/)[1];
 assert.ok(nonce);assert.match(headers['Content-Security-Policy'],/default-src 'none'/);
 assert.match(headers['Content-Security-Policy'],/frame-ancestors 'none'/);
 assert.match(headers['Content-Security-Policy'],/form-action 'self'/);
 assert.equal(headers['Cache-Control'],'no-store');
 assert.ok(response.html.includes('style nonce="'+nonce+'"'));assert.ok(response.html.includes('script nonce="'+nonce+'"'));
});
const script=renderAuthPage('confirm').match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
const next=()=>new Promise(r=>setImmediate(r));
function confirm(hash,respond){
 const status={},events=[];
 const context={URLSearchParams,document:{getElementById:()=>status},history:{replaceState(...args){events.push(['history',...args]);}},location:{hash,pathname:'/onboard/confirm',replace:url=>events.push(['redirect',url])},fetch:async(url,opts)=>{events.push(['fetch',url,opts]);return respond()}};
 vm.runInNewContext(script,context);
 return {status,events};
}
test('verified fragment is stripped before authenticated POST and only confirmed server success redirects',async()=>{
 const c=confirm('#access_token=header.payload.signature&type=signup',()=>({ok:true,json:async()=>({ok:true})}));
 await next();
 assert.equal(c.events[0][0],'history');assert.equal(c.events[0][3],'/onboard/confirm');
 const req=c.events[1];assert.equal(req[0],'fetch');assert.equal(req[1],'/onboard/confirm');assert.equal(req[2].credentials,'omit');assert.equal(req[2].redirect,'error');
 assert.equal(req[2].headers.Authorization,'Bearer header.payload.signature');assert.equal(req[2].body,'{}');
 assert.equal(c.events[2][1],'/employee/login?registered=1');
});
test('invalid or unauthorized confirmation never claims successful account activation',async()=>{
 for(const fragment of ['#access_token=bad%20token&type=signup','#access_token=valid&type=recovery','#type=signup']){
   const c=confirm(fragment,()=>{throw Error('must not fetch')});await next();
   assert.equal(c.events.length,1);assert.match(c.status.textContent,/invalid or expired/);
 }
 const fail=confirm('#access_token=valid&type=email',()=>({ok:true,json:async()=>({ok:false})}));await next();
 assert.equal(fail.events.some(e=>e[0]==='redirect'),false);assert.match(fail.status.textContent,/Could not complete verification/);
});
test('password recovery page preserves required script targets',()=>{
 const form=renderAuthPage('reset',{script:'console.log("recovery");'});
 assert.match(form,/id="reset" hidden/);assert.match(form,/id="password"/);assert.match(form,/id="confirm"/);assert.match(form,/id="status"/);
});
test('pending verification pages offer no resend or request-again control',()=>{
 for(const page of ['verify','confirm']){
  const html=renderAuthPage(page);
  assert.doesNotMatch(html,/href="\/register"|\bresend\b|request verification again/i);
 }
});
