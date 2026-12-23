'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {manualDigest,manualEnabled,canonicalOrigin,invitationMaterial,acceptManualInvitation,mountManualInviteRoutes,joinHtml}=require('../src/security/manualInvites');
const cfg={PUBLIC_BASE_URL:'https://workspace.example.test/',SUPABASE_URL:'https://project.supabase.test',SUPABASE_PUBLISHABLE_KEY:'test-public-key',EMPLOYEE_AUTH_ENABLED:'true',WORKSPACE_MANUAL_INVITES_ENABLED:'true',WORKSPACE_ONBOARDING_ENABLED:'false'};
const token='a'.repeat(64);
const identity={issuer:'https://project.supabase.test/auth/v1',subject:'identity-1',email:'employee@example.test'};
test('manual launch is independent of public registration and fail-closed without all required settings',()=>{
    assert.equal(manualEnabled(cfg),true);
    for(const [key,value] of Object.entries({PUBLIC_BASE_URL:'http://workspace.example.test',SUPABASE_URL:'http://project.supabase.test',SUPABASE_PUBLISHABLE_KEY:'',EMPLOYEE_AUTH_ENABLED:'false',WORKSPACE_MANUAL_INVITES_ENABLED:'false'})){
        assert.equal(manualEnabled({...cfg,[key]:value}),false);
    }
    assert.equal(canonicalOrigin('https://user:pass@workspace.example.test'),null);
    assert.equal(canonicalOrigin('https://workspace.example.test/path'),null);
    assert.equal(canonicalOrigin('https://workspace.example.test?token=x'),null);
});
test('admin links carry 256-bit token only in URL fragment and persist only domain-separated hash',()=>{
    const m=invitationMaterial('admin',cfg);
    const link=new URL(m.inviteLink);
    const raw=new URLSearchParams(link.hash.slice(1)).get('invite');
    assert.equal(link.pathname,'/join');
    assert.equal(link.search,'');
    assert.match(raw,/^[a-f0-9]{64}$/);
    assert.equal(m.tokenHash,manualDigest(raw));
    assert.notEqual(m.tokenHash,raw);
    assert.notEqual(m.tokenHash,createHash('sha256').update(raw).digest('hex'));
    assert.notEqual(invitationMaterial('admin',cfg).tokenHash,m.tokenHash);
    assert.equal('token' in m,false);
});
test('manager and employee cannot receive links before their assigned-client permissions are enforced',()=>{
    for(const role of ['manager','employee','owner','invalid']){
        assert.equal(invitationMaterial(role,cfg).inviteLink,null);
    }
    assert.equal(invitationMaterial('admin',{...cfg,WORKSPACE_MANUAL_INVITES_ENABLED:'false'}).inviteLink,null);
});
function fakePool({existing=false,valid=true,role='admin',updateCount=1,failInsert=false}={}){
    const calls=[];
    const pool={systemTransaction:async fn=>fn({query:async (sql,params)=>{
        calls.push({sql,params});
        if(sql.startsWith('SELECT organization_id FROM'))return {rows:existing?[{organization_id:'existing'}]:[]};
        if(sql.startsWith('SELECT id,organization_id'))return {rows:valid?[{id:'invite-1',organization_id:'workspace-1',role}]:[]};
        if(sql.startsWith('UPDATE rb_private.workspace_invitations'))return {rowCount:updateCount};
        if(sql.startsWith('INSERT INTO rb_private.organization_members')&&failInsert)throw Error('failed insert');
        return {rows:[]};
    }})};
    return {calls,pool};
}
test('acceptance locks verified subject and unexpired, matching-email token before consuming and creating membership together',async()=>{
    const {calls,pool}=fakePool();
    assert.equal(await acceptManualInvitation(pool,identity,token),true);
    assert.match(calls[0].sql,/pg_advisory_xact_lock/);
    assert.match(calls[2].sql,/email=\$2 AND accepted_at IS NULL AND expires_at > clock_timestamp\(\) AND role='admin' FOR UPDATE/);
    assert.deepEqual(calls[2].params,[manualDigest(token),identity.email]);
    assert.match(calls[3].sql,/accepted_at IS NULL AND expires_at > clock_timestamp\(\)/);
    assert.deepEqual(calls[4].params,['workspace-1',identity.issuer,identity.subject,'admin']);
    assert.ok(calls.every(c=>!c.params.includes(token)));
});
test('invalid, consumed, expired, wrong-email, already-enrolled and disallowed-role cases never insert a membership',async()=>{
    for(const options of [{valid:false},{existing:true},{role:'employee'},{role:'owner'},{updateCount:0}]){
        const {pool,calls}=fakePool(options);
        assert.equal(await acceptManualInvitation(pool,identity,token),false);
        assert.equal(calls.some(c=>c.sql.startsWith('INSERT INTO')),false);
    }
    const {pool,calls}=fakePool();
    assert.equal(await acceptManualInvitation(pool,identity,'bad-token'),false);
    assert.equal(calls.length,0);
});
test('membership insert failure propagates to existing transaction rollback wrapper',async()=>{
    const {pool}=fakePool({failInsert:true});
    await assert.rejects(acceptManualInvitation(pool,identity,token),/failed insert/);
});
test('join page has no token in markup, strips fragment and submits through same-origin POST only',()=>{
    const html=joinHtml('nonce');
    assert.match(html,/history.replaceState\(null,'',location.pathname\)/);
    assert.match(html,/method="post" action="\/join"/);
    assert.match(html,/name="invite" id="invite" value=""/);
    assert.doesNotMatch(html,/src="https?:\/\//);
    assert.doesNotMatch(html,/\/register|auth\/v1\/signup/);
});
test('routes remain unavailable with flag disabled; wrong verified identity cannot redeem',async()=>{
    const old={};
    for(const [key,value] of Object.entries(cfg)){old[key]=process.env[key];process.env[key]=value}
    try{
        const handlers={};const app={get:(p,...h)=>handlers.GET=h.at(-1),post:(p,...h)=>handlers.POST=h.at(-1)};
        let verified=0;let transaction=0;
        mountManualInviteRoutes(app,{urlencoded:()=>()=>{}},{pool:{systemTransaction:()=>{transaction++}},employeeConfig:()=>({issuer:identity.issuer}),verifiedIdentity:async()=>{verified++;return {...identity,email:'wrong@example.test'}},countAttempt:async()=>1,loginBucket:()=>''});
        function response(){return {code:200,setHeader(){},status(n){this.code=n;return this},send(){return this},sendStatus(n){this.code=n;return this}}}
        process.env.WORKSPACE_MANUAL_INVITES_ENABLED='false';
        let res=response();await handlers.POST({body:{email:identity.email,password:'abc',invite:token}},res);assert.equal(res.code,404);assert.equal(verified,0);
        process.env.WORKSPACE_MANUAL_INVITES_ENABLED='true';
        res=response();await handlers.POST({body:{email:identity.email,password:'abc',invite:token}},res);assert.equal(res.code,401);assert.equal(verified,1);assert.equal(transaction,0);
    }finally{for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value}}
});
