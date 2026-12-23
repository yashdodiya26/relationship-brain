'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'../',file),'utf8');
const env={ZOHO_MAIL_ENABLED:'true',ZOHO_CLIENT_ID:'client',ZOHO_CLIENT_SECRET:'private',ZOHO_DC:'IN',PUBLIC_BASE_URL:'https://app.test'};
function loadRoutes(config,query,token){
 const handlers={};
 const router={get:(url,fn)=>{handlers['GET '+url]=fn},post:(url,fn)=>{handlers['POST '+url]=fn}};
 const mocks={'../zoho/oauth':require('../src/zoho/oauth'),'express':{Router:()=>router},'crypto':{},'googleapis':{},'../db/pool':{query},'../security/crypto':{},'../security/auth':{auditSecurityEvent:async()=>{}},'../gmail/accounts':{getRefreshToken:token||(()=>{throw Error('No token')})}};
 const context={module:{exports:{}},require:s=>mocks[s],process:{env:config},URL,console};
 vm.runInNewContext(read('src/routes/connect.js'),context);
 context.module.exports.createConnectRouter();
 return {handlers,...context.module.exports};
}
function res(){return {status(code){this.statusCode=code;return this},type(){return this},send(html){this.html=html;return this},sendStatus(code){this.statusCode=code;return this},redirect(url){this.redirected=url;return this}}}
const accountRows=[{id:1,provider:'gmail',email:'gmail@example.test',status:'active',last_sync_at:null},{id:2,provider:'zoho',email:'<script>evil</script>',status:'active',last_sync_at:null}];
test('Zoho configured only with explicit flag, credentials, supported DC and canonical HTTPS base',()=>{
 const {zohoConfigured}=loadRoutes(env,()=>{});
 assert.equal(zohoConfigured(env),true);
 for(const change of [{ZOHO_MAIL_ENABLED:'false'},{ZOHO_CLIENT_SECRET:''},{ZOHO_DC:'EU'},{PUBLIC_BASE_URL:'http://app.test'},{PUBLIC_BASE_URL:'https://app.test/path'},{PUBLIC_BASE_URL:'https://user:pass@app.test'}])assert.equal(zohoConfigured({...env,...change}),false);
});
test('existing connect page renders separate, tenant-scoped provider actions and escapes recorded emails',async()=>{
 const {handlers}=loadRoutes(env,async(sql)=>{assert.match(sql,/provider IN \('gmail','zoho'\)/);return {rows:accountRows}});
 const r=res();await handlers['GET /connect']({query:{zoho:'ok'},workspace:{role:'owner'}},r);
 assert.equal(r.statusCode,200);assert.match(r.html,/href="\/connect\/google"/);
 assert.match(r.html,/method="post" action="\/connect\/zoho"/);
 assert.match(r.html,/data-account-id="2"/);assert.doesNotMatch(r.html,/data-account-id="1"/);
 assert.match(r.html,/action="\/connect\/zoho\/disconnect\/2"/);assert.match(r.html,/action="\/connect\/disconnect\/1"/);
 assert.match(r.html,/Zoho Mail connected successfully/);
 assert.match(r.html,/&lt;script&gt;evil&lt;\/script&gt;/);assert.doesNotMatch(r.html,/<script>evil/);
 assert.doesNotMatch(r.html,/ZOHO_CLIENT_SECRET/);
});
test('disabled integration exposes no working Zoho action or misleading active account status',async()=>{
 const {handlers}=loadRoutes({...env,ZOHO_MAIL_ENABLED:'false'},async()=>({rows:accountRows}));
 const r=res();await handlers['GET /connect']({query:{zoho:'<img src=x onerror=alert(1)>'},workspace:{role:'owner'}},r);
 assert.match(r.html,/Setup required/);assert.match(r.html,/Not enabled/);
 assert.doesNotMatch(r.html,/action="\/connect\/zoho/);assert.doesNotMatch(r.html,/data-account-id="2"/);
 assert.doesNotMatch(r.html,/<img src=x/);
});
test('Gmail disconnect is provider scoped and invalid ID rejected',async()=>{
 const calls=[];const {handlers}=loadRoutes(env,async(sql,params)=>{calls.push({sql,params});return {rowCount:0}});
 const r=res();await handlers['POST /connect/disconnect/:id']({params:{id:'2'}},r);
 assert.match(calls[0].sql,/DELETE FROM email_accounts WHERE id = \$1 AND provider = 'gmail'/);assert.equal(calls[0].params[0],2);assert.equal(r.redirected,'/connect?m=error');
 const bad=res();await handlers['POST /connect/disconnect/:id']({params:{id:'2xyz'}},bad);assert.equal(bad.statusCode,400);assert.equal(calls.length,1);
});
test('all specific Gmail token and status mutations are provider scoped',async()=>{
 const calls=[];const mocks={'../db/pool':{query:async(sql)=>{calls.push(sql);return {rows:[{refresh_token_enc:'encrypted'}]}}},'./authClient':{},'../security/crypto':{decrypt:()=> 'secret'}};
 const ctx={module:{exports:{}},require:name=>mocks[name]};vm.runInNewContext(read('src/gmail/accounts.js'),ctx);
 const api=ctx.module.exports;await api.getRefreshToken(2);await api.markNeedsReconnect(2);await api.touchLastSync(2);
 for(const sql of calls)assert.match(sql,/WHERE id = \$1 AND provider = 'gmail'/);
});
test('sync UI submits exact account ID to authenticated API and renders safe count',async()=>{
 const requests=[];const button={dataset:{accountId:'2'},addEventListener(_,fn){this.click=fn}},status={};
 const ctx={document:{querySelectorAll:()=>[button],getElementById:()=>status},fetch:async(url,opts)=>{requests.push({url,opts});return {ok:true,json:async()=>({fetched:4,imported:3,errors:0})}}};
 vm.runInNewContext(read('src/dashboard/public/zoho-connect.js'),ctx);await button.click();
 assert.equal(requests[0].url,'/api/zoho/sync');assert.equal(requests[0].opts.method,'POST');assert.equal(requests[0].opts.body,'{"accountId":2}');assert.equal(button.disabled,false);assert.match(status.textContent,/3 new messages imported/);
});