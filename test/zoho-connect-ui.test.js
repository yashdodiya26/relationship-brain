'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'../',file),'utf8');
const env={ZOHO_MAIL_ENABLED:'true',ZOHO_CLIENT_ID:'client',ZOHO_CLIENT_SECRET:'private',ZOHO_DC:'IN',PUBLIC_BASE_URL:'https://app.test'};
function loadRoutes(config,query,token,initialId=null){
 const handlers={};
 const router={get:(url,fn)=>{handlers['GET '+url]=fn},post:(url,fn)=>{handlers['POST '+url]=fn}};
 const mocks={'./zohoConnect':{consumeInitialZohoSync:()=>initialId},'../zoho/oauth':require('../src/zoho/oauth'),'express':{Router:()=>router},'crypto':{},'googleapis':{},'../db/pool':{query},'../security/crypto':{},'../security/auth':{auditSecurityEvent:async()=>{}},'../gmail/accounts':{getRefreshToken:token||(()=>{throw Error('No token')})}};
 const context={module:{exports:{}},require:s=>mocks[s],process:{env:config},URL,console};
 vm.runInNewContext(read('src/routes/connect.js'),context);
 context.module.exports.createConnectRouter();
 return {handlers,...context.module.exports};
}
function res(){return {status(code){this.statusCode=code;return this},type(){return this},send(html){this.html=html;return this},sendStatus(code){this.statusCode=code;return this},redirect(url){this.redirected=url;return this}}}
const accountRows=[{id:1,provider:'gmail',email:'gmail@example.test',status:'active',last_sync_at:null},{id:2,provider:'zoho',dc:'IN',email:'<script>evil</script>',status:'active',last_sync_at:null}];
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
 assert.doesNotMatch(r.html,/Zoho Mail connected successfully/);assert.doesNotMatch(r.html,/data-initial-sync=/); // query alone cannot claim success or initiate work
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
 const ctx={document:{querySelectorAll:()=>[button],getElementById:id=>id==='zoho-sync-status-2'?status:null},fetch:async(url,opts)=>{requests.push({url,opts});return {ok:true,json:async()=>url==='/api/zoho/status'?{configured:true,accounts:[{id:2,status:'active'}]}:{fetched:4,imported:3,errors:0}}}};
 vm.runInNewContext(read('src/dashboard/public/zoho-connect.js'),ctx);await button.click();
 assert.equal(requests[0].url,'/api/zoho/sync');assert.equal(requests[0].opts.method,'POST');assert.equal(requests[0].opts.body,'{"accountId":2}');assert.equal(button.disabled,false);assert.match(status.textContent,/3 new messages imported/);
});
test('validated first-import intent marks just the matching active account',async()=>{
 const {handlers}=loadRoutes(env,async()=>({rows:[...accountRows,{id:3,provider:'zoho',dc:'IN',email:'other@example.test',status:'active'}]}),null,'2');
 const r=res();await handlers['GET /connect']({query:{},workspace:{role:'owner'}},r);
 assert.match(r.html,/data-account-id="2" data-initial-sync="true"/);
 assert.doesNotMatch(r.html,/data-account-id="3" data-initial-sync="true"/);
 assert.match(r.html,/first Inbox and Sent import will start automatically/);
});
test('initial intent never marks disabled, busy, missing or malformed accounts',async()=>{
 for(const [config,rows,id] of [[env,accountRows,'999'],[env,accountRows,'2&x=3'],[env,accountRows.map(a=>({...a,busy:true})),'2'],[{...env,ZOHO_MAIL_ENABLED:'false'},accountRows,'2'],[env,accountRows,'1']]){
   const {handlers}=loadRoutes(config,async()=>({rows}),null,id);
   const r=res();await handlers['GET /connect']({query:{zoho:'ok'},workspace:{role:'owner'}},r);
   assert.doesNotMatch(r.html,/data-initial-sync=/);
   assert.doesNotMatch(r.html,/first Inbox and Sent import will start automatically/);
 }
});
test('auto-import consumes server-rendered marker once and ignores repeated clicks in flight',async()=>{
 const requests=[],status={},button={dataset:{accountId:'2',initialSync:'true'},addEventListener(_,fn){this.click=fn}};
 let release;
 const ctx={document:{querySelectorAll:()=>[button],getElementById:id=>id==='zoho-sync-status-2'?status:null},fetch:(url,opts)=>{
   requests.push({url,opts});
   if(url==='/api/zoho/status')return Promise.resolve({ok:true,json:async()=>({configured:true,accounts:[{id:2,status:'active'}]})});
   return new Promise(resolve=>{release=resolve;});
 }};
 vm.runInNewContext(read('src/dashboard/public/zoho-connect.js'),ctx);
 assert.equal(button.dataset.initialSync,undefined);assert.equal(button.disabled,true);
 await button.click();assert.equal(requests.length,1);
 release({ok:true,json:async()=>({imported:5,pending:true,errors:0})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests.filter(r=>r.url==='/api/zoho/sync').length,1);
 assert.match(status.textContent,/5 new messages imported.*More Inbox\/Sent pages may remain/);
 assert.equal(button.disabled,false);
});
test('no server-rendered marker means no automatic sync',()=>{
 const button={dataset:{accountId:'2'},addEventListener(_,fn){this.click=fn}};
 const ctx={document:{querySelectorAll:()=>[button],getElementById:()=>({})},location:{search:'?zoho=ok&accountId=2'},fetch:()=>{throw Error('Unexpected sync')}};
 vm.runInNewContext(read('src/dashboard/public/zoho-connect.js'),ctx);
 assert.equal(button.disabled,undefined);
});

test('regional Zoho clients give two one-click choices and reconnect each mailbox in its saved region',async()=>{
 const both={...env,ZOHO_CLIENT_ID_US:'usclient',ZOHO_CLIENT_SECRET_US:'usprivate'};
 const rows=[...accountRows,{id:3,provider:'zoho',dc:'US',email:'us@example.test',status:'active'}];
 const {handlers}=loadRoutes(both,async(sql)=>{assert.match(sql,/status, dc, last_sync_at/);return {rows}});
 const r=res();await handlers['GET /connect']({query:{},workspace:{role:'owner'}},r);
 assert.match(r.html,/Choose your Zoho account region/);
 assert.match(r.html,/name="dc" value="IN">Connect Zoho Mail · India/);
 assert.match(r.html,/name="dc" value="US">Connect Zoho Mail · United States/);
 assert.match(r.html,/Zoho Mail mailbox · India/);assert.match(r.html,/Zoho Mail mailbox · United States/);
 assert.match(r.html,/name="dc" value="IN">Reconnect/);assert.match(r.html,/name="dc" value="US">Reconnect/);
 assert.doesNotMatch(r.html,/usclient|usprivate/); // never expose raw configuration
});
test('shared regional client renders a single automatic connect while keeping saved-region reconnection',async()=>{
 const shared={...env,ZOHO_CLIENT_ID_US:'client',ZOHO_CLIENT_SECRET_US:'usprivate'};
 const rows=[...accountRows,{id:3,provider:'zoho',dc:'US',email:'us@example.test',status:'active'}];
 const {handlers}=loadRoutes(shared,async()=>({rows}));
 const r=res();await handlers['GET /connect']({query:{},workspace:{role:'owner'}},r);
 assert.match(r.html,/class="button primary connect-zoho" type="submit">Connect another mailbox/);
 assert.equal((r.html.match(/class="button primary connect-zoho"/g)||[]).length,1);
 assert.doesNotMatch(r.html,/Choose your Zoho account region/);
 assert.match(r.html,/name="dc" value="IN">Reconnect/);assert.match(r.html,/name="dc" value="US">Reconnect/);
 assert.doesNotMatch(r.html,/usprivate/);
});
test('unconfigured account region has no sync, reconnect or automatic-import option',async()=>{
 const rows=[...accountRows,{id:3,provider:'zoho',dc:'US',email:'us@example.test',status:'active'}];
 const {handlers}=loadRoutes(env,async()=>({rows}),null,'3');
 const r=res();await handlers['GET /connect']({query:{},workspace:{role:'owner'}},r);
 assert.match(r.html,/Region setup required/);
 assert.doesNotMatch(r.html,/data-account-id="3"|name="dc" value="US">Reconnect|data-initial-sync=/);
 assert.match(r.html,/action="\/connect\/zoho\/disconnect\/3"/);
});


test('sync status refresh disables a mailbox if its saved region is no longer configured',async()=>{
 const button={dataset:{accountId:'2'},addEventListener(_,fn){this.click=fn}},status={},state={};
 const ctx={document:{querySelectorAll:()=>[button],getElementById:id=>id==='zoho-sync-status-2'?status:id==='zoho-account-state-2'?state:null},fetch:async url=>url==='/api/zoho/status'
  ?{ok:true,json:async()=>({configured:true,regions:['IN'],accounts:[{id:2,dc:'US',status:'active'}]})}
  :{ok:false,status:409}};
 vm.runInNewContext(read('src/dashboard/public/zoho-connect.js'),ctx);
 await button.click();
 assert.equal(button.disabled,true);assert.equal(state.textContent,'Region setup required');
});
