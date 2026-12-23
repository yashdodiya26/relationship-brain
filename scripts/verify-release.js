'use strict';
// Dependency-free focused checks; does not read .env or connect to services.
const {spawnSync}=require('node:child_process');
const {existsSync}=require('node:fs');
const {resolve}=require('node:path');
const root=resolve(__dirname,'..');
const tests=['actionSignals.test.js','businessMemory.test.js','commandCenter.test.js','customer360.test.js','knowledge-search.test.js','privateOllama.test.js','manualInvites.test.js','whatsappChatImport.test.js','metaWebhook.test.js','workspace-access.test.js','opportunitySignals.test.js','workflowPreview.test.js','metaReceiver.test.js','unified-inbox.test.js','communication-navigation.test.js','legacy-invite-gates.test.js','tenantReadScope.test.js','zoho-oauth.test.js','zohoSync.test.js','zoho-connect-ui.test.js','connector-overview.test.js','auth-pages.test.js','zoho-scheduled-sync.test.js'];
const sources=['src/dashboard/server.js','src/dashboard/public/app.js','src/dashboard/public/command-center.js','src/dashboard/public/customer.js','src/dashboard/public/business-memory.js','src/dashboard/public/knowledge-search.js','src/dashboard/public/knowledge.js','src/dashboard/public/whatsapp-import.js','src/security/onboarding.js','src/security/manualInvites.js','src/routes/actionSignals.js','src/routes/businessMemory.js','src/routes/whatsappChatImport.js','src/services/customer360.js','src/services/actionSignals.js','src/services/businessMemory.js','src/services/privateOllama.js','src/services/whatsappChatImport.js','src/whatsapp/metaWebhook.js','src/security/workspaceAccess.js','src/db/pool.js','src/security/auth.js','src/services/opportunitySignals.js','src/routes/opportunitySignals.js','src/services/tenantReadScope.js','src/dashboard/public/inbox.js','src/services/unifiedInbox.js','src/services/workflowPreview.js','src/routes/workflowPreview.js','src/whatsapp/metaReceiver.js','src/zoho/oauth.js','src/zoho/sync.js','src/routes/zohoConnect.js','src/routes/zohoSync.js','src/routes/connect.js','src/dashboard/public/zoho-connect.js','src/gmail/accounts.js','src/dashboard/public/connector-overview.js','src/security/authPages.js','src/zoho/scheduledSync.js'];
function run(args) {
    const result=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});
    if(result.error)throw result.error;
    if(result.status!==0)process.exit(result.status||1);
}
for(const path of [...sources,...tests.map(t=>'test/'+t)])if(!existsSync(resolve(root,path)))throw Error('Missing '+path);
for(const path of sources)run(['--check',path]);
run(['--test',...tests.map(t=>'test/'+t)]);
console.log('Focused real-development checks passed. Live DB, browser, model and provider integration are separate release gates.');
