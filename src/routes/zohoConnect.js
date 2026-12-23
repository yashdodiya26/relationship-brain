'use strict';
const crypto=require('node:crypto');
const {canUseTenantRole}=require('../security/workspaceAccess');
const {encrypt}=require('../security/crypto');
const {zohoConfig,CALLBACK,authorizationUrl,callbackRegionMatches,exchangeAuthorizationCode,getPrimaryMailbox,revokeZohoToken}=require('../zoho/oauth');

const STATE_COOKIE='__Secure-rb_zoho_oauth_state';
const STATE_TTL_MS=10*60*1000;
const ID_RE=/^[1-9]\d{0,18}$/;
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
function scoped(pool,req){
    const workspace=req.workspace;
    return canUseTenantRole(workspace)&&pool.currentWorkspace()?.id===workspace.id;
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
    return saved.rowCount===1;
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
        const cfg=zohoConfig(env);
        if(!cfg)return res.sendStatus(404);
        if(!scoped(pool,req))return res.sendStatus(403);
        const binding=sessionBinding(parseCookies(req));
        if(!binding)return res.sendStatus(403);
        try{
            const state=createState(cfg,req.workspace.id,binding,sign);
            res.setHeader('Referrer-Policy','no-referrer');
            res.setHeader('Cache-Control','no-store');
            res.append('Set-Cookie',stateCookie(state,STATE_TTL_MS));
            return res.redirect(303,authorizationUrl(cfg,state));
        }catch(_){return result(res,'error');}
    });
    app.get(CALLBACK,async(req,res)=>{
        const cfg=zohoConfig(env);
        if(!cfg)return res.sendStatus(404);
        if(!scoped(pool,req))return res.sendStatus(403);
        const cookies=parseCookies(req);
        res.append('Set-Cookie',stateCookie('',0));
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Cache-Control','no-store');
        try{
            const query=req.query||{};
            if(!validState(cfg,req.workspace.id,sessionBinding(cookies),query.state,cookies[STATE_COOKIE],sign,safeEqual)||
                !callbackRegionMatches(query,cfg))return result(res,'state');
            if(query.error!==undefined)return result(res,'denied');
            if(typeof query.code!=='string')return result(res,'state');
            const tokens=await exchangeAuthorizationCode(cfg,query.code,fetchImpl);
            if(!tokens.refreshToken)return result(res,'norefresh');
            const mailbox=await getPrimaryMailbox(cfg,tokens.accessToken,fetchImpl);
            if(!await saveMailbox(pool,req.workspace.id,mailbox,cfg,tokens.refreshToken,encryptToken))return result(res,'error');
            await auditSecurityEvent('zoho_connected');
            return result(res,'ok');
        }catch(_){
            // Never log provider payloads, codes, tokens, state or database parameters.
            return result(res,'error');
        }
    });
    app.post('/connect/zoho/disconnect/:id',async(req,res)=>{
        const cfg=zohoConfig(env);
        if(!cfg)return res.sendStatus(404);
        if(!scoped(pool,req))return res.sendStatus(403);
        const id=req.params?.id;
        if(typeof id!=='string'||!ID_RE.test(id))return res.sendStatus(400);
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
module.exports={STATE_COOKIE,STATE_TTL_MS,createState,validState,sessionBinding,stateCookie,saveMailbox,disconnectMailbox,mountZohoConnect};
