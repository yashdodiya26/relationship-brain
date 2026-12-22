'use strict';
// Dependency-free focused checks; does not read .env or connect to services.
const {spawnSync}=require('node:child_process');
const {existsSync}=require('node:fs');
const {resolve}=require('node:path');
const root=resolve(__dirname,'..');
const tests=['actionSignals.test.js','businessMemory.test.js','commandCenter.test.js','customer360.test.js','knowledge-search.test.js','manualInvites.test.js','privateOllama.test.js','whatsappChatImport.test.js','metaWebhook.test.js','workspace-access.test.js','opportunitySignals.test.js','investorDemo.test.js'];
const sources=['src/dashboard/server.js','src/dashboard/public/app.js','src/dashboard/public/command-center.js','src/dashboard/public/customer.js','src/dashboard/public/business-memory.js','src/dashboard/public/knowledge-search.js','src/dashboard/public/knowledge.js','src/dashboard/public/whatsapp-import.js','src/security/onboarding.js','src/security/manualInvites.js','src/routes/actionSignals.js','src/routes/businessMemory.js','src/routes/whatsappChatImport.js','src/services/customer360.js','src/services/actionSignals.js','src/services/businessMemory.js','src/services/privateOllama.js','src/services/whatsappChatImport.js','src/whatsapp/metaWebhook.js','src/security/workspaceAccess.js','src/db/pool.js','src/security/auth.js','src/services/opportunitySignals.js','src/routes/opportunitySignals.js','scripts/investor-demo.js'];
function run(args) {
    const result=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});
    if(result.error)throw result.error;
    if(result.status!==0)process.exit(result.status||1);
}
for(const path of [...sources,...tests.map(t=>'test/'+t)])if(!existsSync(resolve(root,path)))throw Error('Missing '+path);
for(const path of sources)run(['--check',path]);
run(['--test',...tests.map(t=>'test/'+t)]);
console.log('Focused investor-demo checks passed. Live DB, browser, model and provider integration are separate release gates.');
