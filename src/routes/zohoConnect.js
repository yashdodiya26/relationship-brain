'use strict';
const crypto=require('node:crypto');
const {hasTenantReadScope}=require('../services/tenantReadScope');
const {encrypt}=require('../security/crypto');
const {zohoConfigs,CALLBACK,authorizationUrl,callbackRegionMatches,exchangeAuthorizationCode,getPrimaryMailbox,revokeZohoToken}=require('../zoho/oauth');

const STATE_COOKIE='__Secure-rb_zoho_oauth_state';
const STATE_TTL_MS=10*60*1000;
const ID_RE=/^[1-9]\d{0,9}$/;
const FIRST_SYNC_COOKIE='__Secure-rb_zoho_first_import';
const FIRST_SYNC_TTL_MS=2*60*1000;
function accountIdValue(value){
    const id=typeof value==='number'&&Number.isInteger(value)?String(value):value;
    return typeof id==='string'&&ID_RE.test(id)&&Number(id)<=2147483647?id:null;
}
function stateInput(cfg,workspaceId,binding,nonce,exp){
    return JSON.stringify(['rb-zoho-oauth-v1',workspaceId,cfg.dc,cfg.redirectUri,binding,nonce,exp]);
}
function createState(cfg,workspaceId,binding,sign,now=Date.now()){
    if(!binding)throw Error('Missing session binding');
    const nonce=crypto.randomBytes(32).toString('base64url');
    const exp=String(now+STATE_TTL_MS);
    return [nonce,exp,sign(stateInput(cfg,workspaceId,binding,nonce,exp))].join('.');
}
function validState(cfg,workspaceId,binding,state,cookie,sign,safeEqual,now=Date.now()){
    if(!binding||typeof state!=='string'||typeof cookie!=='string'||
       !/^[A-Za-z0-9_-]{43}\.\d{13}\.[A-Za-z0-9_-]{43}$/.test(state)||state.length!==cookie.length||
       !safeEqual(state,cookie))return false;
    const [nonce,exp,sig]=state.split('.');
    const stamp=Number(exp);
    return Number.isSafeInteger(stamp)&&stamp>now&&stamp<=now+STATE_TTL_MS&&
        safeEqual(sig,sign(stateInput(cfg,workspaceId,binding,nonce,exp)));
}
function sessionBinding(cookies){
    const value=cookies.rb_employee_access||cookies.rb_session;
    return typeof value==='string'&&value.length>0&&value.length<=8192?crypto.createHash('sha256').update(value).digest('hex'):null;
}
function stateCookie(state,maxAgeMs){
    return STATE_COOKIE+'='+encodeURIComponent(state)+'; Path='+CALLBACK+'; HttpOnly; Secure; SameSite=Lax; Max-Age='+Math.floor(maxAgeMs/1000);
}
// Zoho Multi-DC applications share one client ID across regional
// configurations. Start consent on the US authorization host; only a
// separately signed multi-DC state may accept either configured DC.
function multiConfig(configs){
    if(configs.length!==2)return null;
    const us=configs.find(c=>c.dc==='US'),inConfig=configs.find(c=>c.dc==='IN');
    if(!us||!inConfig||us.clientId!==inConfig.clientId||us.redirectUri!==inConfig.redirectUri)return null;
    return {stateConfig:{dc:'MULTI',redirectUri:us.redirectUri},authorizationConfig:us};
}
function scoped(pool,req){
    return hasTenantReadScope(pool,req.workspace);
}
function firstSyncInput(cfg,workspaceId,binding,id,nonce,exp){
    return JSON.stringify(['rb-zoho-first-import-v1',workspaceId,cfg.dc,cfg.redirectUri,binding,id,nonce,exp]);
}
function createInitialZohoSync(cfg,workspaceId,binding,id,sign,now=Date.now()){
    const accountId=accountIdValue(id);
    if(!binding||!accountId)throw Error('Invalid first-import intent');
    const nonce=crypto.randomBytes(16).toString('base64url');
    const exp=String(now+FIRST_SYNC_TTL_MS);
    return [accountId,nonce,exp,sign(firstSyncInput(cfg,workspaceId,binding,accountId,nonce,exp))].join('.');
}
function firstSyncCookie(value,maxAgeMs){
    return FIRST_SYNC_COOKIE+'='+encodeURIComponent(value)+'; Path=/connect; HttpOnly; Secure; SameSite=Lax; Max-Age='+Math.floor(maxAgeMs/1000);
}
function validInitialZohoSync(cfg,workspaceId,binding,value,sign,safeEqual,now=Date.now()){
    if(!binding||typeof value!=='string'||!/^[1-9]\d{0,9}\.[A-Za-z0-9_-]{22}\.\d{13}\.[A-Za-z0-9_-]{43}$/.test(value))return null;
    const [id,nonce,exp,sig]=value.split('.');
    const stamp=Number(exp);
    if(!accountIdValue(id)||!Number.isSafeInteger(stamp)||stamp<=now||stamp>now+FIRST_SYNC_TTL_MS)return null;
    return safeEqual(sig,sign(firstSyncInput(cfg,workspaceId,binding,id,nonce,exp)))?id:null;
}
// Called only by authenticated GET /connect. This consumes browser intent;
// it does not import messages or write data on GET. The existing same-origin
// sync POST must still authorize and check the account/lease/dedup itself.
function consumeInitialZohoSync(req,res,pool,auth=require('../security/auth'),env=process.env){
    try{
        const cookies=auth.parseCookies(req);
        const value=cookies[FIRST_SYNC_COOKIE];
        if(value===undefined)return null;
        res.append('Set-Cookie',firstSyncCookie('',0));
        res.setHeader('Cache-Control','no-store');
        const configs=zohoConfigs(env);
        if(!configs.length||(req.method&&req.method!=='GET')||!scoped(pool,req))return null;
        const binding=sessionBinding(cookies);
        // Match the signed data-center binding; never let the browser choose
        // a different region for an already issued first-import intent.
        const matches=configs.map(cfg=>validInitialZohoSync(cfg,req.workspace.id,binding,value,auth.sign,auth.safeEqual)).filter(Boolean);
        return matches.length===1?matches[0]:null;
    }catch(_){return null;}
}

function result(res,key){res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cache-Control','no-store');return res.redirect(303,'/connect?zoho='+key);}
async function saveMailbox(pool,workspaceId,mailbox,cfg,refreshToken,encryptToken=encrypt){
    const encrypted=encryptToken(refreshToken);
    const saved=await pool.query(
        `INSERT INTO email_accounts (organization_id,provider,email,refresh_token_enc,status,dc,provider_account_id)
         VALUES ($1,'zoho',$2,$3,'active',$4,$5)
         ON CONFLICT (organization_id,provider,email) DO UPDATE
         SET refresh_token_enc=EXCLUDED.refresh_token_enc,status='active',
             dc=EXCLUDED.dc,provider_account_id=EXCLUDED.provider_account_id
         WHERE email_accounts.organization_id=$1 AND email_accounts.provider='zoho'
           AND (email_accounts.dc IS NULL OR email_accounts.dc=EXCLUDED.dc)
           AND (email_accounts.provider_account_id IS NULL OR email_accounts.provider_account_id=EXCLUDED.provider_account_id)
           AND (email_accounts.sync_lease_until IS NULL OR email_accounts.sync_lease_until<=clock_timestamp())
         RETURNING id`,
        [workspaceId,mailbox.email,encrypted,cfg.dc,mailbox.providerAccountId]);
    return saved.rowCount===1?accountIdValue(saved.rows?.[0]?.id):null;
}
async function disconnectMailbox(pool,workspaceId,id){
    return pool.query(
        `DELETE FROM email_accounts
         WHERE organization_id=$1 AND provider='zoho' AND id=$2
           AND (sync_lease_until IS NULL OR sync_lease_until<=clock_timestamp())
         RETURNING refresh_token_enc,dc,provider`,[workspaceId,id]);
}
// Mount after existing login + same-origin write guard. Never make the callback
// public: it requires the initiating owner/admin session and matching workspace.
function mountZohoConnect(app,pool,{env=process.env,fetchImpl=fetch,encryptToken=encrypt,auth=require('../security/auth')}={}){
    const {sign,safeEqual,parseCookies,auditSecurityEvent}=auth;
    app.post('/connect/zoho',(req,res)=>{
        const configs=zohoConfigs(env);
        if(!configs.length)return res.sendStatus(404);
        if(!scoped(pool,req))return res.sendStatus(403);
        const binding=sessionBinding(parseCookies(req));
        if(!binding)return res.sendStatus(403);
        const dc=req.body?.dc;
        const multi=dc===undefined?multiConfig(configs):null;
        if(dc===undefined&&configs.length>1&&!multi)return res.redirect(303,'/connect');
        // A missing selection is safe in single-region or shared-client
        // Multi-DC mode. Explicit values must match a configured DC exactly.
        const cfg=multi?multi.authorizationConfig:dc===undefined?configs[0]:typeof dc==='string'?configs.find(c=>c.dc===dc):null;
        if(!cfg)return res.sendStatus(400);
        try{
            const state=createState(multi?multi.stateConfig:cfg,req.workspace.id,binding,sign);
            res.setHeader('Referrer-Policy','no-referrer');
            res.setHeader('Cache-Control','no-store');
            // Starting another consent flow discards any previous first-import intent.
            res.append('Set-Cookie',firstSyncCookie('',0));
            res.append('Set-Cookie',stateCookie(state,STATE_TTL_MS));
            return res.redirect(303,authorizationUrl(cfg,state));
        }catch(_){return result(res,'error');}
    });
    app.get(CALLBACK,async(req,res)=>{
        const configs=zohoConfigs(env);
        if(!configs.length)return res.sendStatus(404);
        if(!scoped(pool,req))return res.sendStatus(403);
        const cookies=parseCookies(req);
        res.append('Set-Cookie',stateCookie('',0));
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Cache-Control','no-store');
        try{
            const query=req.query||{};
            const binding=sessionBinding(cookies);
            // Resolve the data center by the signed state and cookie, not the
            // callback's untrusted location or accounts-server parameter.
            const matches=configs.filter(cfg=>validState(cfg,req.workspace.id,binding,query.state,cookies[STATE_COOKIE],sign,safeEqual));
            let cfg;
            if(matches.length===1){
                cfg=matches[0];
                if(!callbackRegionMatches(query,cfg))return result(res,'state');
            }else if(matches.length===0){
                const multi=multiConfig(configs);
                if(!multi||!validState(multi.stateConfig,req.workspace.id,binding,query.state,cookies[STATE_COOKIE],sign,safeEqual))return result(res,'state');
                // This flow is region-flexible only because the state signed
                // that intent at consent start. Require both callback hints,
                // then match against the fixed DC allowlist, never a URL
                // supplied by the provider or browser.
                const location=typeof query.location==='string'?query.location.toUpperCase():null;
                cfg=configs.find(c=>c.dc===location);
                if(!cfg||query['accounts-server']!==cfg.accountsBase||!callbackRegionMatches(query,cfg))return result(res,'state');
            }else return result(res,'state');
            if(query.error!==undefined)return result(res,'denied');
            if(typeof query.code!=='string')return result(res,'state');
            const tokens=await exchangeAuthorizationCode(cfg,query.code,fetchImpl);
            if(!tokens.refreshToken)return result(res,'norefresh');
            const mailbox=await getPrimaryMailbox(cfg,tokens.accessToken,fetchImpl);
            const accountId=await saveMailbox(pool,req.workspace.id,mailbox,cfg,tokens.refreshToken,encryptToken);
            if(!accountId)return result(res,'error');
            // Connection is saved. A separate short-lived browser intent allows
            // one automatic import attempt; inability to issue it must not undo
            // an otherwise successful connection.
            try{
                const intent=createInitialZohoSync(cfg,req.workspace.id,sessionBinding(cookies),accountId,sign);
                res.append('Set-Cookie',firstSyncCookie(intent,FIRST_SYNC_TTL_MS));
            }catch(_){ /* manual sync remains available */ }
            await auditSecurityEvent('zoho_connected');
            return result(res,'ok');
        }catch(_){
            // Never log provider payloads, codes, tokens, state or database parameters.
            return result(res,'error');
        }
    });
    app.post('/connect/zoho/disconnect/:id',async(req,res)=>{
        if(!zohoConfigs(env).length)return res.sendStatus(404);
        if(!scoped(pool,req))return res.sendStatus(403);
        const id=req.params?.id;
        if(typeof id!=='string'||!ID_RE.test(id)||Number(id)>2147483647)return res.sendStatus(400);
        try{
            const removed=await disconnectMailbox(pool,req.workspace.id,id);
            if(removed.rowCount!==1){
                const current=await pool.query("SELECT 1 FROM email_accounts WHERE organization_id=$1 AND provider='zoho' AND id=$2",[req.workspace.id,id]);
                return current.rowCount===1?res.status(409).type('text').send('Mailbox sync is in progress. Try disconnecting again after it finishes.'):res.sendStatus(404);
            }
            // The local row is removed first so no new sync can obtain its token.
            // A provider revoke failure cannot restore local access. The owner may
            // revoke from Zoho Connected Apps as an extra check.
            await revokeZohoToken(removed.rows[0],{fetchImpl,env});
            await auditSecurityEvent('zoho_disconnected');
            return result(res,'removed');
        }catch(_){return result(res,'error');}
    });
}
module.exports={STATE_COOKIE,STATE_TTL_MS,FIRST_SYNC_COOKIE,FIRST_SYNC_TTL_MS,createState,validState,sessionBinding,stateCookie,createInitialZohoSync,validInitialZohoSync,firstSyncCookie,consumeInitialZohoSync,saveMailbox,disconnectMailbox,mountZohoConnect};
