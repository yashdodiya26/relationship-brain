'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {CLAIM_SQL,runScheduledZohoSync,mountZohoScheduledSync}=require('../src/zoho/scheduledSync');

const row={id:7,organization_id:'aaaaaaaa-1234-1234-1234-123456789abc',name:'Example',slug:'example'};
const ws={id:row.organization_id,name:row.name,role:'owner',legacy:false};
const env={ZOHO_BACKGROUND_SYNC_ENABLED:'true',CRON_SECRET:'mock-cron-secret-abcd'};
const oauth={zohoConfig:()=>({dc:'IN',mailBase:'https://mail.zoho.in'})};
const stats={fetched:3,imported:1,duplicates:1,skipped:1,errors:0,pending:true};

function harness({rows=[row],error=null,dbError=null,envOverride={},config=oauth}={}){
    const calls=[];
    let active=null;
    const pool={
        systemQuery:async(sql,...args)=>{
            calls.push(['system',sql,args]);
            if(dbError)throw dbError;
            return {rows};
        },
        runInWorkspace:async(workspace,fn)=>{
            calls.push(['scope',workspace]);
            active=workspace;
            try{return await fn();}finally{active=null;}
        },
    };
    const deps={
        env:{...env,...envOverride},
        oauth:config,
        syncAccount:async(p,workspace,id)=>{
            assert.equal(p,pool);
            assert.deepEqual(workspace,active);
            calls.push(['import',workspace,id]);
            if(error)throw error;
            return stats;
        }
    };
    const routes={};
    mountZohoScheduledSync({get:(p,h)=>routes[p]=h},pool,deps);
    async function request(header,extras={}){
        const res={code:200,headers:{},body:null,set(k,v){this.headers[k]=v;return this},
            status(n){this.code=n;return this},json(v){this.body=v;return this}};
        await routes['/api/cron/zoho']({headers:{authorization:header},...extras},res);
        return res;
    }
    return {pool,deps,calls,request,routes};
}

test('background scheduler is independently opt-in and requires OAuth config before any DB access',async()=>{
    for(const m of [harness({envOverride:{ZOHO_BACKGROUND_SYNC_ENABLED:'false'}}),
      harness({envOverride:{ZOHO_BACKGROUND_SYNC_ENABLED:undefined}}),
      harness({config:{zohoConfig:()=>null}})]){
        const result=await runScheduledZohoSync(m.pool,m.deps);
        assert.equal(result.configured,false);
        assert.equal(result.accountsProcessed,0);
        assert.deepEqual(m.calls,[]);
    }
});

test('claims one eligible active Zoho mailbox by fair attempt order, skips locks and omits credentials',()=>{
    for(const regex of [/a\.provider='zoho'/,/a\.status='active'/,/sync_lease_until<now\(\)/,
        /zoho_last_worker_at<now\(\)-interval '90 seconds'/,/ORDER BY a\.zoho_last_worker_at ASC NULLS FIRST,a\.id/,
        /LIMIT 1 FOR UPDATE OF a SKIP LOCKED/i,/SET zoho_last_worker_at=now\(\)/,
        /a\.id=c\.id AND a\.organization_id=c\.organization_id/,/o\.id=c\.organization_id/]){
        assert.match(CLAIM_SQL,regex);
    }
    assert.doesNotMatch(CLAIM_SQL,/refresh_token|access_token|client_secret|SELECT \*/i);
});

test('scheduler constructs scope exclusively from DB claim and calls the manual scoped importer',async()=>{
    const m=harness();
    const result=await runScheduledZohoSync(m.pool,m.deps);
    assert.deepEqual(m.calls,[['system',CLAIM_SQL,[[['IN']]]],['scope',ws],['import',ws,7]]);
    assert.deepEqual(result,{configured:true,accountsProcessed:1,fetched:3,imported:1,
        duplicates:1,skipped:1,errors:0,pending:1,busy:0});
    const legacy=harness({rows:[{...row,slug:'default'}]});
    await runScheduledZohoSync(legacy.pool,legacy.deps);
    assert.equal(legacy.calls[1][1].legacy,true);
});

test('no eligible mailbox means no tenant or provider access',async()=>{
    const m=harness({rows:[]});
    const result=await runScheduledZohoSync(m.pool,m.deps);
    assert.equal(result.configured,true);
    assert.equal(result.accountsProcessed,0);
    assert.deepEqual(m.calls,[['system',CLAIM_SQL,[[['IN']]]]]);
});

test('failed importer yields aggregate stats only (no provider credentials or error detail)',async()=>{
    const m=harness({error:Error('PRIVATE PROVIDER RESPONSE')});
    const result=await runScheduledZohoSync(m.pool,m.deps);
    assert.equal(result.errors,1);
    assert.equal(result.accountsProcessed,0);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|example|organization/i);
});

test('cron accepts only exact sufficiently strong server Bearer secret before any access',async()=>{
    const m=harness();
    for(const header of [undefined,'wrong','bearer '+env.CRON_SECRET,env.CRON_SECRET,
        'Bearer wrong','Bearer '+env.CRON_SECRET+' ',['Bearer '+env.CRON_SECRET]]){
        const res=await m.request(header);
        assert.equal(res.code,401);
        assert.equal(res.headers['Cache-Control'],'private, no-store');
        assert.deepEqual(res.body,{error:'Unauthorized'});
    }
    assert.deepEqual(m.calls,[]);
    const short=harness({envOverride:{CRON_SECRET:'short'}});
    assert.equal((await short.request('Bearer short')).code,401);
    assert.deepEqual(short.calls,[]);
});

test('authorized cron ignores attacker-supplied tenant or account IDs',async()=>{
    const m=harness();
    assert.deepEqual(Object.keys(m.routes),['/api/cron/zoho']);
    const res=await m.request('Bearer '+env.CRON_SECRET,{body:{accountId:999,organization_id:'attacker'},
        query:{accountId:999,organization_id:'attacker'},workspace:{id:'attacker',role:'owner'}});
    assert.equal(res.code,200);
    assert.equal(res.body.ok,true);
    assert.deepEqual(m.calls.at(-1),['import',ws,7]);
    assert.doesNotMatch(JSON.stringify(res.body),/attacker|example|organization/);
});

test('cron provider and claim failures respond with safe aggregate status',async()=>{
    const provider=harness({error:Error('PRIVATE PROVIDER RESPONSE')});
    const res=await provider.request('Bearer '+env.CRON_SECRET);
    assert.equal(res.code,502);
    assert.equal(res.body.ok,false);
    assert.equal(res.body.errors,1);
    assert.doesNotMatch(JSON.stringify(res.body),/PRIVATE/);
    const db=harness({dbError:Error('PRIVATE DATABASE ERROR')});
    const bad=await db.request('Bearer '+env.CRON_SECRET);
    assert.equal(bad.code,503);
    assert.deepEqual(bad.body,{error:'Zoho scheduled sync unavailable'});
});

test('only explicit lease contention is busy; reconnect is reported as a failure',async()=>{
    const busy=harness({error:Object.assign(Error('Lease conflict'),{status:409,code:'ZOHO_BUSY'})});
    const busyRes=await busy.request('Bearer '+env.CRON_SECRET);
    assert.equal(busyRes.code,200);
    assert.equal(busyRes.body.busy,1);
    assert.equal(busyRes.body.errors,0);
    const reconnect=harness({error:Object.assign(Error('Refresh token revoked'),{status:409,code:'ZOHO_RECONNECT'})});
    const reconnectRes=await reconnect.request('Bearer '+env.CRON_SECRET);
    assert.equal(reconnectRes.code,502);
    assert.equal(reconnectRes.body.busy,0);
    assert.equal(reconnectRes.body.errors,1);
});

test('deployment wires protected cron before interactive session and migration is additive',()=>{
    const fs=require('node:fs');
    const path=require('node:path');
    const read=p=>fs.readFileSync(path.resolve(__dirname,'..',p),'utf8');
    const server=read('src/dashboard/server.js');
    const mount=server.indexOf('mountZohoScheduledSync(app,pool)');
    const session=server.indexOf('app.use(requireAuth)');
    assert.ok(mount>=0&&session>mount,'cron uses server bearer before session authentication');
    const config=JSON.parse(read('vercel.json'));
    assert.equal(config.crons.filter(c=>c.path==='/api/cron/zoho').length,1);
    assert.ok(config.crons.some(c=>c.path==='/api/cron/sync'),'keep existing Gmail schedule');
    const migration=read('src/db/migrations/010_zoho_background_sync.sql');
    assert.match(migration,/ALTER TABLE public\.email_accounts ADD COLUMN IF NOT EXISTS zoho_last_worker_at timestamptz/i);
    assert.match(migration,/CREATE INDEX IF NOT EXISTS idx_email_accounts_zoho_worker/i);
    assert.doesNotMatch(migration,/\bDROP\b|\bDELETE\b|\bTRUNCATE\b/i);
    assert.match(read('.env.example'),/^ZOHO_BACKGROUND_SYNC_ENABLED=false$/m);
});

test('scheduler only claims configured regions and safely rotates India and US together',async()=>{
    const m=harness({config:{zohoConfigs:()=>[{dc:'IN'},{dc:'US'}]}});
    await runScheduledZohoSync(m.pool,m.deps);
    assert.deepEqual(m.calls[0],['system',CLAIM_SQL,[[['IN','US']]]]);
    assert.match(CLAIM_SQL,/a\.dc=ANY\(\$1::text\[\]\)/);
    const us=harness({config:{zohoConfigs:()=>[{dc:'US'}]}});
    await runScheduledZohoSync(us.pool,us.deps);
    assert.deepEqual(us.calls[0],['system',CLAIM_SQL,[[['US']]]]);
    const none=harness({config:{zohoConfigs:()=>[]}});
    assert.equal((await runScheduledZohoSync(none.pool,none.deps)).configured,false);
    assert.deepEqual(none.calls,[]);
});
