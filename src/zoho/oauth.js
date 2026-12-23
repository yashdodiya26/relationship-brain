'use strict';

const {decrypt}=require('../security/crypto');

const DC=Object.freeze({
    IN:Object.freeze({accountsBase:'https://accounts.zoho.in',mailBase:'https://mail.zoho.in'}),
    US:Object.freeze({accountsBase:'https://accounts.zoho.com',mailBase:'https://mail.zoho.com'})
});
const SCOPES=Object.freeze(['ZohoMail.accounts.READ','ZohoMail.folders.READ','ZohoMail.messages.READ']);
const CALLBACK='/oauth2callback/zoho';
const boundedToken=v=>typeof v==='string'&&/^[A-Za-z0-9._~-]{1,4096}$/.test(v);
const boundedCredential=v=>typeof v==='string'&&v.length>0&&v.length<=4096&&!/\s/.test(v);
const normalizeEmail=v=>typeof v==='string'?v.trim().toLowerCase():'';
const validEmail=v=>/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v)&&v.length<=254;
const remoteId=v=>typeof v==='string'&&/^[1-9]\d{0,39}$/.test(v);

function canonicalOrigin(value){
    try{
        const url=new URL(value);
        return url.protocol==='https:'&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash?url.origin:null;
    }catch(_){return null;}
}
// Credentials are region-specific. Legacy credentials can only serve their
// explicitly selected data center; never fall back across regions or combine
// half of a regional credential pair with a legacy secret.
function zohoConfig(env=process.env,region){
    if(region===undefined)return zohoConfigs(env)[0]||null;
    const dc=typeof region==='string'?region.toUpperCase():'';
    const publicOrigin=canonicalOrigin(env.PUBLIC_BASE_URL);
    if(env.ZOHO_MAIL_ENABLED!=='true'||!Object.hasOwn(DC,dc)||!publicOrigin)return null;
    let clientId=env['ZOHO_CLIENT_ID_'+dc],clientSecret=env['ZOHO_CLIENT_SECRET_'+dc];
    if(!clientId&&!clientSecret&&String(env.ZOHO_DC||'').toUpperCase()===dc){
        clientId=env.ZOHO_CLIENT_ID;
        clientSecret=env.ZOHO_CLIENT_SECRET;
    }
    if(!boundedCredential(clientId)||!boundedCredential(clientSecret))return null;
    return {dc,...DC[dc],clientId,clientSecret,redirectUri:publicOrigin+CALLBACK};
}
function zohoConfigs(env=process.env){
    return Object.keys(DC).map(dc=>zohoConfig(env,dc)).filter(Boolean);
}
class ZohoOAuthError extends Error{
    constructor(code='ZOHO_PROVIDER_ERROR'){super(code);this.name='ZohoOAuthError';this.code=code;}
}
function ensureConfig(cfg){
    if(!cfg||!Object.hasOwn(DC,cfg.dc)||cfg.accountsBase!==DC[cfg.dc].accountsBase||
       cfg.mailBase!==DC[cfg.dc].mailBase)throw new ZohoOAuthError('ZOHO_CONFIG_ERROR');
    return cfg;
}
function authorizationUrl(cfg,state){
    ensureConfig(cfg);
    const url=new URL(cfg.accountsBase+'/oauth/v2/auth');
    url.search=new URLSearchParams({
        client_id:cfg.clientId,response_type:'code',redirect_uri:cfg.redirectUri,
        scope:SCOPES.join(','),access_type:'offline',prompt:'consent',state
    }).toString();
    return url.href;
}
function callbackRegionMatches(query,cfg){
    if(!query||!cfg)return false;
    if(query.location!==undefined&&(typeof query.location!=='string'||query.location.toUpperCase()!==cfg.dc))return false;
    if(query['accounts-server']!==undefined&&query['accounts-server']!==cfg.accountsBase)return false;
    return true;
}
async function tokenRequest(cfg,params,fetchImpl=fetch){
    ensureConfig(cfg);
    let response,data;
    try{
        response=await fetchImpl(cfg.accountsBase+'/oauth/v2/token',{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
            headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},
            body:new URLSearchParams({client_id:cfg.clientId,client_secret:cfg.clientSecret,...params}).toString()
        });
        data=await response.json();
    }catch(_){throw new ZohoOAuthError();}
    if(data&&['invalid_grant','invalid_token','invalid_code'].includes(data.error)&&response.status<500&&response.status!==429)throw new ZohoOAuthError('ZOHO_RECONNECT');
    if(!response.ok||!data||data.error||!boundedToken(data.access_token))throw new ZohoOAuthError();
    return {accessToken:data.access_token,refreshToken:boundedToken(data.refresh_token)?data.refresh_token:null};
}
async function exchangeAuthorizationCode(cfg,code,fetchImpl=fetch){
    if(!boundedToken(code))throw new ZohoOAuthError('ZOHO_STATE_ERROR');
    return tokenRequest(cfg,{grant_type:'authorization_code',code,redirect_uri:cfg.redirectUri},fetchImpl);
}
function selectPrimaryMailbox(data){
    if(!Array.isArray(data))throw new ZohoOAuthError('ZOHO_PRIMARY_MAILBOX_UNAVAILABLE');
    const matches=[];
    for(const row of data){
        if(!row||row.type!=='ZOHO_ACCOUNT'||row.enabled!==true||row.status!==true||
           row.mailboxStatus!=='enabled'||row.incomingBlocked===true||!remoteId(row.accountId))continue;
        const email=normalizeEmail(row.primaryEmailAddress);
        if(!validEmail(email)||normalizeEmail(row.mailboxAddress)!==email||!Array.isArray(row.emailAddress))continue;
        const primary=row.emailAddress.filter(item=>item?.isPrimary===true&&item?.isAlias===false&&item?.isConfirmed===true&&normalizeEmail(item.mailId)===email);
        if(primary.length===1)matches.push({email,providerAccountId:row.accountId});
    }
    if(matches.length!==1)throw new ZohoOAuthError('ZOHO_PRIMARY_MAILBOX_UNAVAILABLE');
    return matches[0];
}
async function getPrimaryMailbox(cfg,accessToken,fetchImpl=fetch){
    ensureConfig(cfg);
    if(!boundedToken(accessToken))throw new ZohoOAuthError();
    let response,data;
    try{
        response=await fetchImpl(cfg.mailBase+'/api/accounts',{
            method:'GET',redirect:'error',signal:AbortSignal.timeout(8000),
            headers:{'Authorization':'Zoho-oauthtoken '+accessToken,'Accept':'application/json'}
        });
        data=await response.json();
    }catch(_){throw new ZohoOAuthError();}
    if(!response.ok||data?.status?.code!==200)throw new ZohoOAuthError();
    return selectPrimaryMailbox(data.data);
}
async function getZohoAccessToken(account,{fetchImpl=fetch,decryptToken=decrypt,env=process.env}={}){
    const cfg=zohoConfig(env,account?.dc||null);
    if(!cfg||account?.provider!=='zoho'||account.dc!==cfg.dc||
       typeof account.refresh_token_enc!=='string')throw new ZohoOAuthError('ZOHO_CONFIG_ERROR');
    let token;
    try{token=decryptToken(account.refresh_token_enc);}catch(_){throw new ZohoOAuthError('ZOHO_CONFIG_ERROR');}
    if(!boundedToken(token))throw new ZohoOAuthError('ZOHO_CONFIG_ERROR');
    return (await tokenRequest(cfg,{grant_type:'refresh_token',refresh_token:token},fetchImpl)).accessToken;
}
async function revokeZohoToken(account,{fetchImpl=fetch,decryptToken=decrypt,env=process.env}={}){
    const cfg=zohoConfig(env,account?.dc||null);
    if(!cfg||account?.provider!=='zoho'||account.dc!==cfg.dc)return false;
    try{
        const token=decryptToken(account.refresh_token_enc);
        if(!boundedToken(token))return false;
        const response=await fetchImpl(cfg.accountsBase+'/oauth/v2/revoke/token',{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
            headers:{'Authorization':'Basic '+Buffer.from(cfg.clientId+':'+cfg.clientSecret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},
            body:new URLSearchParams({token,token_type:'refresh_token'}).toString()
        });
        return !!response.ok;
    }catch(_){return false;}
}
module.exports={DC,SCOPES,CALLBACK,ZohoOAuthError,zohoConfig,zohoConfigs,authorizationUrl,callbackRegionMatches,
    exchangeAuthorizationCode,selectPrimaryMailbox,getPrimaryMailbox,getZohoAccessToken,revokeZohoToken,remoteId};
