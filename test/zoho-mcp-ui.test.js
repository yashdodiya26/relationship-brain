'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=p=>fs.readFileSync(path.resolve(__dirname,'..',p),'utf8');

async function render({regions=['IN','US'],result=null,query={},rows=[],persistenceRegions=[],grants=[],grantsError=false}={}){
 const handlers={};
 const mocks={
   express:{Router:()=>({get:(p,h)=>handlers[p]=h,post:()=>{}})},
   crypto:{},googleapis:{},'../db/pool':{query:async()=>({rows})},'../security/crypto':{},'../security/auth':{},'../gmail/accounts':{},
   '../zoho/mcpDiagnostic':require('../src/zoho/mcpDiagnostic'),
   './zoho-mcp':{availableZohoMcpRegions:()=>regions,consumeZohoMcpResult:async()=>result,availableZohoMcpPersistenceRegions:()=>persistenceRegions,listZohoMcpGrants:async()=>{if(grantsError)throw Error('unavailable');return grants}}
 };
 const context={module:{exports:{}},require:name=>mocks[name],process:{env:{}},URL,console};
 vm.runInNewContext(source('src/routes/connect.js'),context);
 context.module.exports.createConnectRouter();
 const res={headers:{},statusCode:null,html:'',setHeader(k,v){this.headers[k]=v},status(c){this.statusCode=c;return this},type(){return this},send(v){this.html=v;return this}};
 await handlers['/connect']({query,workspace:{role:'owner',name:'Example'}},res);
 return res;
}
test('settings presents both regional consent actions without claiming active sync',async()=>{
 const res=await render();
 assert.equal(res.statusCode,200);
 assert.equal(res.headers['Cache-Control'],'private, no-store');
 assert.match(res.html,/method="post" action="\/connect\/zoho-mcp"/);
 assert.match(res.html,/name="dc" value="IN">Connect Zoho Mail · India/);
 assert.match(res.html,/name="dc" value="US">Connect Zoho Mail · United States/);
 assert.match(res.html,/does not call mailbox tools, read or modify email, save a persistent connection/);
 assert.match(res.html,/Gmail mailbox status/);
 assert.doesNotMatch(res.html,/Zoho Mail MCP consent verified/);
});
test('settings suppresses unconfigured regions and escapes only fixed region labels',async()=>{
 const res=await render({regions:['US','<script>evil</script>']});
 assert.match(res.html,/name="dc" value="US"/);
 assert.doesNotMatch(res.html,/name="dc" value="IN"|<script>evil/);
 const disabled=await render({regions:[]});
 assert.match(disabled.html,/Verification not available yet/);
 assert.doesNotMatch(disabled.html,/action="\/connect\/zoho-mcp"/);
});
test('a signed consumed result displays only safe discovery count; query alone cannot claim verification',async()=>{
 const fake=await render({query:{zoho_mcp:'result',status:'verified',toolCount:'99'}});
 assert.doesNotMatch(fake.html,/Zoho Mail MCP consent verified|Discovered 99/);
 const verified=await render({result:{status:'verified',dc:'IN',toolCount:3,tools:['PRIVATE_TOOL_NAME']}});
 assert.match(verified.html,/Zoho Mail MCP consent verified · India/);
 assert.match(verified.html,/Discovered 3 available MCP tools/);
 assert.match(verified.html,/No mailbox content was imported and no persistent connection was saved/);
 assert.doesNotMatch(verified.html,/PRIVATE_TOOL_NAME/);
 const denied=await render({result:{status:'denied',dc:'US',toolCount:0}});
 assert.match(denied.html,/Consent was not approved/);
 assert.doesNotMatch(denied.html,/Zoho Mail MCP consent verified/);
 const failed=await render({result:{status:'state',dc:null}});
 assert.match(failed.html,/secure consent session expired/);
});
test('overview MCP shortcut is hidden until workspace management permission is verified',()=>{
 const html=source('src/dashboard/public/index.html'),js=source('src/dashboard/public/app.js');
 assert.match(html,/id="overview-zoho-mcp" class="action-button hidden" href="\/connect#zoho-mail-mcp"/);
 assert.match(js,/if\(canManageConnections\(\)\)\{[\s\S]+?overview-zoho-mcp'\)\?\.classList.remove\('hidden'\)/);
});

test('production canonical public-client gate exposes both regional buttons by default',async()=>{
 const {availableZohoMcpRegions}=require('../src/routes/zoho-mcp');
 const production={PUBLIC_BASE_URL:'https://relationship-brain-seven.vercel.app'};
 const res=await render({regions:availableZohoMcpRegions(production)});
 assert.match(res.html,/name="dc" value="IN"/);
 assert.match(res.html,/name="dc" value="US"/);
 const disabled=await render({regions:availableZohoMcpRegions({...production,ZOHO_MCP_ENABLED:'false'})});
 assert.doesNotMatch(disabled.html,/action="\/connect\/zoho-mcp"/);
 assert.deepEqual(availableZohoMcpRegions({PUBLIC_BASE_URL:'https://other.example'}),[]);
});

test('ongoing authorization is separately gated, consented, and never claims mailbox sync',async()=>{
 const disabled=await render();
 assert.doesNotMatch(disabled.html,/action="\/connect\/zoho-mcp\/persist"/);
 const res=await render({persistenceRegions:['IN','US','evil'],grants:[{region:'IN',status:'authorized',refresh_token:'PRIVATE'}]});
 assert.match(res.html,/Ongoing authorization saved · Manual import available/);
 assert.match(res.html,/action="\/connect\/zoho-mcp\/import"/);
 assert.match(res.html,/action="\/connect\/zoho-mcp\/disconnect"/);
 assert.match(res.html,/name="dc" value="IN">Remove stored access/);
 assert.match(res.html,/name="consent" value="yes" required/);
 assert.match(res.html,/name="dc" value="US">Authorize ongoing access/);
 assert.doesNotMatch(res.html,/PRIVATE|value="evil"|value="IN">Authorize ongoing access/);
 const failed=await render({persistenceRegions:['IN'],grantsError:true});
 assert.match(failed.html,/Saved authorization status could not be loaded/);
 assert.doesNotMatch(failed.html,/action="\/connect\/zoho-mcp\/persist"/);
});
test('saved confirmation accurately distinguishes grant from mailbox connectivity',async()=>{
 const saved=await render({result:{status:'saved',dc:'IN',toolCount:5}});
 assert.match(saved.html,/Ongoing authorization saved · India/);
 assert.match(saved.html,/Mailbox identity, email import and automatic sync are not enabled yet/);
 const unavailable=await render({result:{status:'unavailable',dc:'IN'}});
 assert.match(unavailable.html,/Ongoing authorization could not be verified or saved/);
});


test('signed diagnostic reports explain unavailable import without showing arbitrary metadata',async()=>{
 const report={state:'MISSING_READ_TOOLS',missing:['getMessageContent'],schemaFingerprints:{}};
 const missing=await render({result:{status:'verified',dc:'IN',toolCount:4,diagnostic:report}});
 assert.match(missing.html,/Zoho email import: not enabled/);
 assert.match(missing.html,/Expected read tools not confirmed: getMessageContent/);
 assert.match(missing.html,/No mailbox calls were made/);
 const names=require('../src/zoho/mcpImportContract').REQUIRED_TOOLS;
 const fingerprints=Object.fromEntries(names.map(name=>[name,'a'.repeat(64)]));
 const complete=await render({result:{status:'saved',dc:'IN',toolCount:5,diagnostic:{state:'REVIEW_REQUIRED',missing:[],schemaFingerprints:fingerprints}}});
 assert.match(complete.html,/Engineering review of the contract and response fixtures is still required/);
 assert.match(complete.html,/Read tool schema fingerprints for engineering review/);
 const invalid=await render({result:{status:'verified',dc:'IN',toolCount:1,diagnostic:{state:'MISSING_READ_TOOLS',missing:['<script>evil</script>'],schemaFingerprints:{}}}});
 assert.doesNotMatch(invalid.html,/<script>evil|Expected read tools not confirmed/);
});

test('progressive wrapper report shows only reviewed structural metadata without implying email access',async()=>{
 const {diagnoseImport}=require('../src/zoho/mcpDiagnostic');
 const diagnostic=diagnoseImport('IN',[{name:'ZohoMCP_listTools',inputSchema:{type:'object',properties:{productName:{type:'string',default:'PRIVATE_X'},'private@company.test':{type:'string'}},required:['productName']}}]);
 const res=await render({result:{status:'verified',dc:'IN',toolCount:5,diagnostic}});
 assert.match(res.html,/Progressive Zoho MCP wrapper tools detected/);
 assert.match(res.html,/ZohoMCP_listTools/);
 assert.match(res.html,/productName \(string, required\)/);
 assert.match(res.html,/1 other field\(s\) withheld/);
 assert.match(res.html,/No mailbox calls were made/);
 assert.doesNotMatch(res.html,/PRIVATE_X|private@company.test/);
});

test('saved region offers scoped review POST and result never implies email import',async()=>{
 const saved=await render({persistenceRegions:['IN','US'],grants:[{region:'IN',status:'authorized',refresh_token:'PRIVATE'}]});
 assert.match(saved.html,/action="\/connect\/zoho-mcp\/review"><button[^>]+value="IN">Review saved Zoho authorization/);
 assert.doesNotMatch(saved.html,/action="\/connect\/zoho-mcp\/review"><button[^>]+value="US"|PRIVATE/);
 const report=await render({result:{status:'reviewed',dc:'IN',toolCount:5}});
 assert.match(report.html,/Saved Zoho authorization reviewed · India/);
 assert.match(report.html,/No mailbox content was imported/);
 const error=await render({result:{status:'review_error',dc:'IN'}});
 assert.match(error.html,/Saved access could not be reviewed/);
});

test('confirmed progressive service metadata displayed without claiming mailbox data',async()=>{
 const {diagnoseImport}=require('../src/zoho/mcpDiagnostic');
 const diagnostic=diagnoseImport('IN',[{name:'ZohoMCP_listProducts',inputSchema:{type:'object',properties:{}}}],{state:'mail_found',serviceName:'ZohoMail'});
 const res=await render({result:{status:'reviewed',dc:'IN',toolCount:5,diagnostic}});
 assert.match(res.html,/Mail product service name confirmed: <strong>ZohoMail/);
 assert.match(res.html,/Specific read tools still need review/);
 assert.match(res.html,/No mailbox calls were made/);
});
