'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {syncZohoAccount,zohoStatus,foldersToSync,normalizeMessage,externalId,plainText,extractAddresses,getData,INSERT_SQL,pageOffset}=require('../src/zoho/sync');
const {mountZohoSync}=require('../src/routes/zohoSync');
const ws={id:'aaaaaaaa-1234-1234-1234-123456789abc',role:'owner'};
const account={id:7,email:'owner@example.com',provider:'zoho',dc:'IN',provider_account_id:'9999000000000123456',refresh_token_enc:'encrypted'};
const folders=[
    {folderType:'Inbox',path:'/Inbox',folderId:'9000000000000000001'},
    {folderType:'Sent',path:'/Sent',folderId:'9000000000000000002'},
    {folderType:'Inbox',path:'/Custom',folderId:'9000000000000000003'},
    {folderType:'Drafts',path:'/Drafts',folderId:'9000000000000000004'}
];
const [inbox,sent]=foldersToSync(folders);
const row=(folder,id='1709887058769100001')=>({messageId:id,folderId:folder.folderId,
    receivedTime:'1709887053409',sentDateInGMT:'1709867251000',
    fromAddress:folder.name==='Inbox'?'alice@example.com':'owner@example.com',
    toAddress:folder.name==='Inbox'?'owner@example.com':'Customer <bob@example.com>',subject:'Status'});
const ok=data=>new Response(JSON.stringify({status:{code:200},data}),{status:200});
const oauth={zohoConfig:()=>({dc:'IN',mailBase:'https://mail.zoho.in'}),getZohoAccessToken:async a=>{assert.equal(a.refresh_token_enc,'encrypted');return 'access-token';}};
function mock({busy=false,duplicate=false,lost=false,fail=false,state=null,mailbox=account}={}){
    const calls=[],requests=[];
    const pool={currentWorkspace:()=>ws,query:async(sql,params)=>{
        calls.push({sql,params});
        if(sql.startsWith('UPDATE email_accounts SET sync_lease_id=$3'))return{rows:busy?[]:[{...mailbox,sync_state:state}]};
        if(sql.includes('WITH held AS MATERIALIZED'))return{rows:[{held:!lost,imported:!lost}]};
        if(sql.startsWith('SELECT 1 FROM messages'))return{rows:duplicate?[{exists:1}]:[]};
        if(sql.startsWith('SELECT id,email,status'))return{rows:[{id:7,email:account.email,status:'active',busy:false}]};
        if(sql.includes('RETURNING id'))return{rows:[{id:7}]};
        return{rows:[]};
    }};
    const fetchImpl=async(url,opts)=>{
        requests.push({url:new URL(url),opts});
        const path=url.pathname;
        if(fail&&path.endsWith('/content'))return new Response('{}',{status:500});
        if(path.endsWith('/folders'))return ok(folders);
        if(path.endsWith('/messages/view')){
            const f=url.searchParams.get('folderId')===inbox.folderId?inbox:sent;
            return ok([row(f,f.name==='Inbox'?'1709887058769100001':'1709887058769100002')]);
        }
        if(path.endsWith('/content'))return ok({content:'<div>Hello <strong>world</strong></div><script>alert(1)</script>'});
        throw Error('unknown URL');
    };
    return{pool,requests,calls,deps:{oauth,fetchImpl}};
}
test('selects only system Inbox and Sent, keeps long provider IDs as strings',()=>{
    assert.deepEqual(foldersToSync(folders).map(f=>f.folderId),[inbox.folderId,sent.folderId]);
    assert.throws(()=>foldersToSync(folders.slice(0,1)),/unavailable/);
    assert.throws(()=>foldersToSync([...folders,folders[0]]),/unavailable/);
    assert.equal(normalizeMessage({...row(inbox),messageId:1709887058769100001},inbox,account.email,'hi'),null);
});
test('normalizes text only, strips script, keeps correct direction and only unambiguous client',()=>{
    const data=normalizeMessage(row(inbox),inbox,account.email,'<p>Body &amp; detail</p><script>alert(1)</script>');
    assert.deepEqual({text:data.text,peer:data.peer,direction:data.direction},{text:'Body & detail',peer:'alice@example.com',direction:'inbound'});
    const outbound=normalizeMessage(row(sent),sent,account.email,'<div>Sent</div>');
    assert.equal(outbound.peer,'bob@example.com');assert.equal(outbound.direction,'outbound');
    assert.equal(normalizeMessage({...row(sent),toAddress:'one@example.com, two@example.com'},sent,account.email,'sent').peer,null);
    assert.equal(normalizeMessage({...row(inbox),folderId:sent.folderId},inbox,account.email,'hi'),null);
    assert.deepEqual(extractAddresses('&quot;Customer&quot;&lt;BOB@example.com&gt;'),['bob@example.com']);
    assert.equal(plainText('<iframe>not text</iframe><div>safe</div>'),'safe');
});
test('dedup key is stable and mailbox/workspace/DC separated',()=>{
    const id=externalId(ws.id,account,'1');
    assert.equal(id,externalId(ws.id,account,'1'));assert.match(id,/^zoho:[a-f0-9]{64}$/);
    for(const changed of [{...account,dc:'US'},{...account,provider_account_id:'2'}])assert.notEqual(id,externalId(ws.id,changed,'1'));
    assert.notEqual(id,externalId('bbbbbbbb-1234-1234-1234-123456789abc',account,'1'));
});
test('manual sync obtains scoped lease, GETs exact provider URLs, imports bounded text, finalizes/release',async()=>{
    const m=mock();const result=await syncZohoAccount(m.pool,ws,7,m.deps);
    assert.deepEqual(result,{fetched:2,imported:2,duplicates:0,skipped:0,errors:0,pending:false,window:'recent_inbox_sent'});
    assert.equal(m.requests.length,5);
    assert.ok(m.requests.every(r=>r.url.origin==='https://mail.zoho.in'&&r.opts.method==='GET'&&r.opts.redirect==='error'&&r.opts.headers.Authorization==='Zoho-oauthtoken access-token'));
    const inserts=m.calls.filter(c=>c.sql===INSERT_SQL);
    assert.equal(inserts.length,2);assert.equal(inserts[0].params[5],'Hello world');assert.equal(inserts[1].params[4],'outbound');
    assert.ok(m.calls.every(c=>c.params[0]===ws.id&&c.sql.includes('organization_id=$1')));
    assert.match(INSERT_SQL,/sync_lease_id=\$3[\s\S]+FOR UPDATE/);
    assert.match(INSERT_SQL,/ON CONFLICT DO NOTHING/);
    assert.doesNotMatch(INSERT_SQL,/html_body|gmail_thread_id/);
    assert.match(m.calls.at(-1).sql,/sync_lease_id=NULL/);
});
test('duplicate does not fetch body or add client; busy account and unauthorized scope never hit provider',async()=>{
    const m=mock({duplicate:true});const r=await syncZohoAccount(m.pool,ws,7,m.deps);
    assert.equal(r.duplicates,2);assert.equal(m.requests.length,3);
    assert.equal(m.calls.filter(c=>c.sql===INSERT_SQL).length,0);
    const b=mock({busy:true});
    await assert.rejects(syncZohoAccount(b.pool,ws,7,b.deps),{status:409});assert.equal(b.requests.length,0);
    await assert.rejects(syncZohoAccount(b.pool,{...ws,role:'admin'},7,b.deps),{status:403});
    assert.equal(b.calls.length,1);
});
test('lease lost or upstream error releases lease without reporting complete sync',async()=>{
    for(const opts of [{lost:true},{fail:true}]){
        const m=mock(opts);
        await assert.rejects(syncZohoAccount(m.pool,ws,7,m.deps),e=>[409,502].includes(e.status));
        assert.ok(!m.calls.some(c=>c.sql.includes('last_sync_at=now()')));
        assert.match(m.calls.at(-1).sql,/sync_lease_id=NULL/);
    }
});
test('status returns only safe fields; routes aliases and GET status registered',async()=>{
    const m=mock();
    assert.deepEqual(await zohoStatus(m.pool,ws,m.deps),{configured:true,regions:['IN'],autoConnect:false,accounts:[{id:7,email:account.email,status:'active',busy:false}]});
    assert.doesNotMatch(m.calls[0].sql,/refresh_token_enc/);
    const routes={};mountZohoSync({get:(p,h)=>routes['GET '+p]=h,post:(p,h)=>routes['POST '+p]=h},m.pool,m.deps);
    assert.deepEqual(Object.keys(routes),['GET /api/zoho/status','POST /api/zoho/sync','POST /api/sync/zoho']);
});
test('rejects arbitrary hosts and redirects, tracks bounded offsets without claiming full import',async()=>{
    await assert.rejects(getData('https://bad.example','secret','/api/accounts/99/folders',{},()=>assert.fail()),/configuration/);
    await assert.rejects(getData('https://mail.zoho.in','secret','/api/accounts/99/folders',{},async()=>new Response('{}',{status:302})),/request failed/);
    assert.equal(pageOffset({zoho:{Inbox:{folderId:inbox.folderId,start:11}}},inbox),11);
    assert.equal(pageOffset({zoho:{Inbox:{folderId:'old',start:11}}},inbox),1);
});

test('slow latest Inbox cannot starve the Sent latest-page attempt',async()=>{
    const m=mock(),clock={now:0};
    const original=m.deps.fetchImpl;
    m.deps.now=()=>clock.now;
    m.deps.fetchImpl=async(url,opts)=>{
        const response=await original(url,opts);
        if(url.pathname.endsWith('/messages/view')&&url.searchParams.get('folderId')===inbox.folderId)clock.now+=20000;
        return response;
    };
    const result=await syncZohoAccount(m.pool,ws,7,m.deps);
    const views=m.requests.filter(x=>x.url.pathname.endsWith('/messages/view'));
    assert.deepEqual(views.map(x=>[x.url.searchParams.get('folderId'),x.url.searchParams.get('start')]),[[inbox.folderId,'1'],[sent.folderId,'1']]);
    const imports=m.calls.filter(c=>c.sql===INSERT_SQL);
    assert.deepEqual(imports.map(c=>c.params[4]),['outbound']);
    assert.equal(result.pending,true);
});

test('repeated sync refreshes newest Inbox and Sent before rotating one retained history cursor',async()=>{
    const state={zoho:{Inbox:{folderId:inbox.folderId,start:11},Sent:{folderId:sent.folderId,start:21},nextHistoryFolder:'Sent'}};
    const m=mock({state});
    await syncZohoAccount(m.pool,ws,7,m.deps);
    const pages=m.requests.filter(r=>r.url.pathname.endsWith('/messages/view')).map(r=>[r.url.searchParams.get('folderId'),r.url.searchParams.get('start')]);
    assert.deepEqual(pages,[[inbox.folderId,'1'],[sent.folderId,'1'],[sent.folderId,'21']]);
    const saved=m.calls.find(c=>c.sql.includes('SET sync_state=$4')).params[3];
    assert.equal(saved.zoho.Inbox.start,11);
    assert.equal(saved.zoho.Sent.start,1);
    assert.equal(saved.zoho.nextHistoryFolder,'Inbox');
    const next=mock({state:saved});
    await syncZohoAccount(next.pool,ws,7,next.deps);
    const nextPages=next.requests.filter(r=>r.url.pathname.endsWith('/messages/view')).map(r=>[r.url.searchParams.get('folderId'),r.url.searchParams.get('start')]);
    assert.deepEqual(nextPages,[[inbox.folderId,'1'],[sent.folderId,'1'],[inbox.folderId,'11']]);
});

test('real Inbox upstream failure still attempts Sent, history-only failure preserves both cursors and rotates',async()=>{
    const m=mock(),original=m.deps.fetchImpl;
    m.deps.fetchImpl=async(url,opts)=>{
        if(url.pathname.endsWith('/messages/view')&&url.searchParams.get('folderId')===inbox.folderId)return new Response('{}',{status:500});
        return original(url,opts);
    };
    await assert.rejects(syncZohoAccount(m.pool,ws,7,m.deps),{status:502});
    assert.ok(m.requests.some(r=>r.url.searchParams.get('folderId')===sent.folderId));
    assert.ok(m.calls.some(c=>c.sql===INSERT_SQL&&c.params[4]==='outbound'));
    const h=mock({state:{zoho:{Inbox:{folderId:inbox.folderId,start:11},Sent:{folderId:sent.folderId,start:21},nextHistoryFolder:'Inbox'}}});
    const originalH=h.deps.fetchImpl;
    h.deps.fetchImpl=async(url,opts)=>{
        if(url.pathname.endsWith('/messages/view')&&url.searchParams.get('start')==='11')return new Response('{}',{status:500});
        return originalH(url,opts);
    };
    const partial=await syncZohoAccount(h.pool,ws,7,h.deps);
    assert.equal(partial.errors,1);assert.equal(partial.pending,true);
    const final=h.calls.find(c=>c.sql.includes('SET sync_state=$4'));
    assert.equal(final.params[3].zoho.Inbox.start,11);
    assert.equal(final.params[3].zoho.Sent.start,21);
    assert.equal(final.params[3].zoho.nextHistoryFolder,'Sent');
    assert.match(final.params[4],/cursor was retained/);
});

test('multi-region sync uses saved mailbox region, not the default config',async()=>{
    const m=mock({mailbox:{...account,dc:'US'}});
    const regions=[];
    m.deps.oauth={
        zohoConfig:(_env,dc)=>{regions.push(dc);return dc==='US'?{dc:'US',mailBase:'https://mail.zoho.com'}:{dc:'IN',mailBase:'https://mail.zoho.in'};},
        getZohoAccessToken:async a=>{assert.equal(a.dc,'US');return 'us-token';}
    };
    const result=await syncZohoAccount(m.pool,ws,7,m.deps);
    assert.equal(result.imported,2);
    assert.deepEqual(regions,[undefined,'US']);
    assert.ok(m.requests.every(r=>r.url.origin==='https://mail.zoho.com'&&r.opts.headers.Authorization==='Zoho-oauthtoken us-token'));
});
test('unconfigured supported mailbox region never uses another region token or marks reconnect',async()=>{
    const m=mock({mailbox:{...account,dc:'US'}});
    m.deps.oauth={zohoConfig:(_env,dc)=>dc==='US'?null:{dc:'IN',mailBase:'https://mail.zoho.in'},
        getZohoAccessToken:async()=>assert.fail('Must not retrieve token for unconfigured US region')};
    await assert.rejects(syncZohoAccount(m.pool,ws,7,m.deps),{status:503,code:'ZOHO_REGION_CONFIG'});
    assert.equal(m.requests.length,0);
    const saved=m.calls.find(c=>c.sql.includes('status=CASE'));
    assert.equal(saved.params[4],false);
    assert.match(saved.params[3],/not configured for this mailbox region/);
    assert.match(m.calls.at(-1).sql,/sync_lease_id=NULL/);
});

test('status advertises auto-detection only for same-client multi-DC setup without exposing IDs',async()=>{
    const m=mock();
    m.deps.oauth={zohoConfigs:()=>[{dc:'IN',clientId:'private-client-id'},{dc:'US',clientId:'private-client-id'}]};
    const same=await zohoStatus(m.pool,ws,m.deps);
    assert.deepEqual(same.regions,['IN','US']);assert.equal(same.autoConnect,true);
    assert.doesNotMatch(JSON.stringify(same),/private-client-id/);
    m.deps.oauth={zohoConfigs:()=>[{dc:'IN',clientId:'in'},{dc:'US',clientId:'us'}]};
    assert.equal((await zohoStatus(m.pool,ws,m.deps)).autoConnect,false);
});
