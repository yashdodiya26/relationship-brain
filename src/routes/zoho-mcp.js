'use strict';

const crypto=require('node:crypto');
const {diagnoseImport,encodeDiagnostic,decodeDiagnostic}=require('../zoho/mcpDiagnostic');
const CALLBACK='/oauth2callback/zoho-mcp';
const STATE_COOKIE='__Secure-rb_zoho_mcp_state';
const RESULT_COOKIE='__Secure-rb_zoho_mcp_result';
const STATE_TTL_MS=5*60*1000;
const RESULT_TTL_MS=2*60*1000;
const PRODUCTION_ORIGIN='https://relationship-brain-seven.vercel.app';
const ACCOUNTS=Object.freeze({IN:'https://accounts.zoho.in',US:'https://accounts.zoho.com'});
const MCP_HOSTS=Object.freeze({IN:'https://mcp.zoho.in',US:'https://mcp.zoho.com'});
const STATUS=new Set(['verified','saved','reviewed','review_error','imported','import_error','unavailable','denied','error','state']);
const ROLE=new Set(['owner','admin']);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE43=/^[A-Za-z0-9_-]{43}$/;
const CODE=/^[A-Za-z0-9._~-]{1,4096}$/;
const random=()=>crypto.randomBytes(32).toString('base64url');

function availableZohoMcpRegions(env=process.env){
    if(env.ZOHO_MCP_ENABLED==='false')return [];
    try{
        const url=new URL(env.PUBLIC_BASE_URL);
        if(url.origin!==PRODUCTION_ORIGIN||url.pathname!=='/'||url.search||url.hash||url.username||url.password)return [];
        return Object.keys(ACCOUNTS);
    }catch(_){return [];}
}
function availableZohoMcpPersistenceRegions(env=process.env){
    return env.ZOHO_MCP_PERSISTENCE_ENABLED==='true'?availableZohoMcpRegions(env):[];
}
function scoped(pool,req){
    const current=pool.currentWorkspace?.();
    return !!current&&!!req.workspace&&UUID.test(req.workspace.id)&&
        current.id===req.workspace.id&&current.role===req.workspace.role&&ROLE.has(current.role);
}
function binding(cookies){
    const value=cookies.rb_employee_access||cookies.rb_session;
    return typeof value==='string'&&value.length>0&&value.length<=8192?
        crypto.createHash('sha256').update(value).digest('hex'):null;
}
function signature(sign,type,workspace,session,fields){
    return sign(JSON.stringify([type,workspace.id,workspace.role,session,...fields]));
}
function expiresIn(exp,now,ttl){
    return /^\d{13}$/.test(exp)&&Number.isSafeInteger(Number(exp))&&Number(exp)>now&&Number(exp)<=now+ttl;
}
function challenge(verifier){
    return crypto.createHash('sha256').update(verifier).digest('base64url');
}
function createState(workspace,session,dc,sign,now=Date.now(),mode='discover'){
    if(!session||!Object.hasOwn(ACCOUNTS,dc)||!['discover','persist'].includes(mode))throw Error('Invalid OAuth intent');
    const nonce=random(),verifier=random(),exp=String(now+STATE_TTL_MS);
    const fields=[dc,exp,nonce,verifier];
    if(mode==='persist')fields.push(mode);
    return {state:nonce,challenge:challenge(verifier),value:[...fields,signature(sign,'rb-zoho-mcp-state-v1',workspace,session,fields)].join('.')};
}
function readState(workspace,session,state,value,sign,safeEqual,now=Date.now()){
    if(!session||typeof state!=='string'||!SAFE43.test(state)||typeof value!=='string'||value.length>300)return null;
    const fields=value.split('.');
    if(fields.length!==5&&fields.length!==6)return null;
    const [dc,exp,nonce,verifier]=fields;
    const mode=fields.length===6?fields[4]:'discover',sig=fields.at(-1);
    if(fields.length===6&&mode!=='persist')return null;
    if(!Object.hasOwn(ACCOUNTS,dc)||!expiresIn(exp,now,STATE_TTL_MS)||!SAFE43.test(nonce)||!SAFE43.test(verifier)||!SAFE43.test(sig)||!safeEqual(state,nonce))return null;
    if(!safeEqual(sig,signature(sign,'rb-zoho-mcp-state-v1',workspace,session,fields.slice(0,-1))))return null;
    return {dc,verifier,mode};
}
function cookie(name,value,path,ttl){
    return name+'='+encodeURIComponent(value)+'; Path='+path+'; Secure; HttpOnly; SameSite=Lax; Max-Age='+Math.floor(ttl/1000);
}
function setStateCookie(res,value,ttl){res.append('Set-Cookie',cookie(STATE_COOKIE,value,CALLBACK,ttl));}
function setResultCookie(res,value,ttl){res.append('Set-Cookie',cookie(RESULT_COOKIE,value,'/connect',ttl));}
function resultFields(status,dc,toolCount,exp,nonce,diagnostic=null){
    if(!STATUS.has(status)||!(dc===null||Object.hasOwn(ACCOUNTS,dc)))return null;
    if(['verified','saved','reviewed','imported'].includes(status)&&(!dc||!Number.isSafeInteger(toolCount)||toolCount<0||toolCount>1000))return null;
    if(!['verified','saved','reviewed','imported'].includes(status)&&toolCount!==null)return null;
    const fields=[status,dc||'-',toolCount===null?'-':String(toolCount),exp,nonce];
    if(diagnostic!==null){
        const encoded=encodeDiagnostic(diagnostic);
        if(!['verified','saved','reviewed'].includes(status)||!encoded)return null;
        fields.push(encoded);
    }
    return fields;
}
function createResult(workspace,session,status,dc,toolCount,sign,now=Date.now(),diagnostic=null){
    if(!session)return null;
    const fields=resultFields(status,dc,toolCount,String(now+RESULT_TTL_MS),random(),diagnostic);
    if(!fields)return null;
    return [...fields,signature(sign,'rb-zoho-mcp-result-v1',workspace,session,fields)].join('.');
}
function readResult(workspace,session,value,sign,safeEqual,now=Date.now()){
    if(!session||typeof value!=='string'||value.length>3200)return null;
    const fields=value.split('.');
    if(fields.length!==6&&fields.length!==7)return null;
    const [status,rawDc,count,exp,nonce]=fields;
    const sig=fields.at(-1);
    const diagnostic=fields.length===7?decodeDiagnostic(fields[5]):null;
    if(fields.length===7&&!diagnostic)return null;
    const dc=rawDc==='-'?null:rawDc;
    const toolCount=count==='-'?null:/^(0|[1-9]\d{0,3})$/.test(count)?Number(count):NaN;
    if(!expiresIn(exp,now,RESULT_TTL_MS)||!SAFE43.test(nonce)||!SAFE43.test(sig)||!resultFields(status,dc,toolCount,exp,nonce,diagnostic))return null;
    if(!safeEqual(sig,signature(sign,'rb-zoho-mcp-result-v1',workspace,session,fields.slice(0,-1))))return null;
    return diagnostic?{status,dc,toolCount,diagnostic}:{status,dc,toolCount};
}
function safeHeaders(res){
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
}
function consumeZohoMcpResult(req,res,pool,auth=require('../security/auth'),env=process.env){
    try{
        const cookies=auth.parseCookies(req);
        if(cookies[RESULT_COOKIE]===undefined)return null;
        setResultCookie(res,'',0);
        safeHeaders(res);
        if(!availableZohoMcpRegions(env).length||(req.method&&req.method!=='GET')||!scoped(pool,req))return null;
        return readResult(req.workspace,binding(cookies),cookies[RESULT_COOKIE],auth.sign,auth.safeEqual);
    }catch(_){return null;}
}
function regionMatches(query,dc){
    // Provider callback hints can confirm the preselected region but cannot
    // choose credentials, endpoints or a different data center.
    if(query.location!==undefined&&(typeof query.location!=='string'||query.location.toUpperCase()!==dc))return false;
    if(query['accounts-server']!==undefined&&query['accounts-server']!==ACCOUNTS[dc]&&query['accounts-server']!==MCP_HOSTS[dc])return false;
    return true;
}

// This route is mounted after existing authentication, tenant scope and write
// origin middleware. Discovery never persists tokens; separately gated,
// explicit persistent consent can store a refresh-verified encrypted grant.
// No token is logged, placed in cookies, returned to the client or used to
// invoke tools.
async function listZohoMcpGrants(req,pool,env=process.env){
    if(!availableZohoMcpPersistenceRegions(env).length)return [];
    if(!scoped(pool,req))throw Error('Workspace administrator required');
    return require('../zoho/mcpGrants').createGrantStore(pool).list(req.workspace);
}
function mountZohoMcp(app,pool,{env=process.env,auth=require('../security/auth'),protocol=require('../zoho/mcp'),fetchImpl=fetch,
    grants=require('../zoho/mcpGrants').createGrantStore(pool)}={}){
    const {sign,safeEqual,parseCookies}=auth;
    function start(mode){return async(req,res)=>{
        safeHeaders(res);
        const available=mode==='persist'?availableZohoMcpPersistenceRegions(env):availableZohoMcpRegions(env);
        if(!available.length)return res.sendStatus(404);
        if(!scoped(pool,req)||req.get('origin')!==PRODUCTION_ORIGIN)return res.sendStatus(403);
        const session=binding(parseCookies(req));
        if(!session)return res.sendStatus(403);
        const dc=req.body?.dc;
        if(typeof dc!=='string'||!available.includes(dc))return res.sendStatus(400);
        if(mode==='persist'&&req.body?.consent!=='yes')return res.sendStatus(400);
        try{
            if(mode==='persist'){
                try{await grants.preflight(req.workspace);}catch(_){
                    setStateCookie(res,'',0);
                    setResultCookie(res,createResult(req.workspace,session,'unavailable',dc,null,sign)||'',RESULT_TTL_MS);
                    return res.redirect(303,'/connect?zoho_mcp=result');
                }
            }
            const intent=createState(req.workspace,session,dc,sign,Date.now(),mode);
            const url=protocol.createAuthorizationUrl(dc,{state:intent.state,challenge:intent.challenge});
            // Defense in depth: even a malformed provider response cannot cause
            // an arbitrary browser redirect outside the fixed Zoho host.
            const parsed=new URL(url);
            const endpoint=new URL(protocol.regions[dc].authorizationEndpoint);
            if(endpoint.origin!==MCP_HOSTS[dc]||parsed.origin!==endpoint.origin||
               parsed.pathname!==endpoint.pathname||parsed.username||parsed.password||parsed.hash)throw Error('Invalid authorization URL');
            if(mode==='persist')await grants.begin(req.workspace,dc,intent.state);
            setResultCookie(res,'',0);
            setStateCookie(res,intent.value,STATE_TTL_MS);
            return res.redirect(303,parsed.href);
        }catch(_){
            setStateCookie(res,'',0);
            setResultCookie(res,createResult(req.workspace,session,'error',dc,null,sign)||'',RESULT_TTL_MS);
            return res.redirect(303,'/connect?zoho_mcp=result');
        }
    };}
    app.post('/connect/zoho-mcp',start('discover'));
    app.post('/connect/zoho-mcp/persist',start('persist'));
    // Existing, explicitly saved authorization can be refreshed for a new
    // metadata-only diagnostic without forcing another provider consent.
    // The current workspace, admin role, same origin and session must all
    // match; the grant store then rechecks tenant/region scope under its lock.
    app.post('/connect/zoho-mcp/review',async(req,res)=>{
        safeHeaders(res);
        const available=availableZohoMcpPersistenceRegions(env);
        if(!available.length)return res.sendStatus(404);
        if(!scoped(pool,req)||req.get('origin')!==PRODUCTION_ORIGIN)return res.sendStatus(403);
        const session=binding(parseCookies(req));
        if(!session)return res.sendStatus(403);
        const dc=req.body?.dc;
        if(typeof dc!=='string'||!available.includes(dc))return res.sendStatus(400);
        setResultCookie(res,'',0);
        const finish=(status,toolCount=null,diagnostic=null)=>{
            const value=createResult(req.workspace,session,status,dc,toolCount,sign,Date.now(),diagnostic);
            if(value)setResultCookie(res,value,RESULT_TTL_MS);
            return res.redirect(303,'/connect?zoho_mcp=result');
        };
        try{
            const accessToken=await grants.refresh(req.workspace,dc,{fetchImpl,env});
            if(typeof accessToken!=='string'||!accessToken)return finish('review_error');
            const review=await protocol.discoverProgressiveProducts(dc,accessToken,{fetchImpl});
            const tools=review?.tools;
            if(!Array.isArray(tools)||tools.length>1000)return finish('review_error');
            const report=diagnoseImport(dc,tools,review.productReview);
            const encoded=encodeDiagnostic(report);
            if(!encoded)return finish('review_error');
            // The parent release will add the optional DB column/store API.
            // The passed value is the same bounded sanitized signed report.
            if(typeof grants.recordReview==='function')await grants.recordReview(req.workspace,dc,encoded);
            return finish('reviewed',tools.length,report);
        }catch(_){
            // No provider error, token or mailbox content leaves the server.
            return finish('review_error');
        }
    });
    // Separate explicit admin action: capped initial Inbox import, no mail
    // mutation, no background sync. Exact live schema fingerprints are
    // revalidated in the same MCP session before any read.
    app.post('/connect/zoho-mcp/import',async(req,res)=>{
        safeHeaders(res);
        if(!availableZohoMcpPersistenceRegions(env).includes('IN'))return res.sendStatus(404);
        if(!scoped(pool,req)||req.get('origin')!==PRODUCTION_ORIGIN)return res.sendStatus(403);
        const session=binding(parseCookies(req));
        if(!session)return res.sendStatus(403);
        if(req.body?.dc!=='IN')return res.sendStatus(400);
        setResultCookie(res,'',0);
        const finish=(status,count=null)=>{
            const value=createResult(req.workspace,session,status,'IN',count,sign);
            if(value)setResultCookie(res,value,RESULT_TTL_MS);
            return res.redirect(303,'/connect?zoho_mcp=result');
        };
        try{
            const accessToken=await grants.refresh(req.workspace,'IN',{fetchImpl,env});
            const result=await protocol.readZohoInbox('IN',accessToken,{fetchImpl});
            if(!Array.isArray(result?.readResult?.messages)||result.readResult.messages.length>5)return finish('import_error');
            if(!(await grants.list(req.workspace)).some(g=>g.region==='IN'&&g.status==='authorized'))return finish('import_error');
            const count=await require('../zoho/mcpRead').storeInbox(pool,req.workspace,'IN',result.readResult.messages);
            return finish('imported',count);
        }catch(err){
            console.info('Zoho read-only import stage',JSON.stringify({stage:typeof err.stage==='string'?err.stage:'storage_or_provider'}));
            return finish('import_error');
        }
    });
    app.post('/connect/zoho-mcp/disconnect',async(req,res)=>{
        safeHeaders(res);
        const available=availableZohoMcpPersistenceRegions(env);
        if(!available.length)return res.sendStatus(404);
        if(!scoped(pool,req)||req.get('origin')!==PRODUCTION_ORIGIN)return res.sendStatus(403);
        const cookies=parseCookies(req),session=binding(cookies);
        if(!session)return res.sendStatus(403);
        const dc=req.body?.dc;
        if(typeof dc!=='string'||!available.includes(dc))return res.sendStatus(400);
        try{
            await grants.clear(req.workspace,dc);
            setStateCookie(res,'',0);setResultCookie(res,'',0);
            return res.redirect(303,'/connect?zoho_mcp=disconnected');
        }catch(_){
            setResultCookie(res,createResult(req.workspace,session,'unavailable',dc,null,sign)||'',RESULT_TTL_MS);
            return res.redirect(303,'/connect?zoho_mcp=result');
        }
    });
    app.get(CALLBACK,async(req,res)=>{
        safeHeaders(res);
        setStateCookie(res,'',0);
        setResultCookie(res,'',0);
        const available=availableZohoMcpRegions(env);
        if(!available.length)return res.sendStatus(404);
        if(!scoped(pool,req))return res.sendStatus(403);
        const cookies=parseCookies(req),session=binding(cookies);
        if(!session)return res.sendStatus(403);
        const finish=(status,dc=null,toolCount=null,diagnostic=null)=>{
            const value=createResult(req.workspace,session,status,dc,toolCount,sign,Date.now(),diagnostic);
            if(value)setResultCookie(res,value,RESULT_TTL_MS);
            return res.redirect(303,'/connect?zoho_mcp=result');
        };
        let dc=null;
        try{
            const query=req.query||{};
            const intent=readState(req.workspace,session,query.state,cookies[STATE_COOKIE],sign,safeEqual);
            if(!intent||!available.includes(intent.dc)||!regionMatches(query,intent.dc))return finish('state');
            dc=intent.dc;
            if(intent.mode==='persist'&&!availableZohoMcpPersistenceRegions(env).includes(dc))return finish('unavailable',dc);
            if(query.error!==undefined)return finish('denied',dc);
            if(typeof query.code!=='string'||!CODE.test(query.code))return finish('state',dc);
            if(intent.mode==='persist'){
                try{
                    const tokens=await protocol.exchangeCode(dc,{code:query.code,verifier:intent.verifier,persist:true,fetchImpl});
                    if(typeof tokens?.refreshToken!=='string'||!tokens.refreshToken)return finish('unavailable',dc);
                    const renewed=await protocol.refreshAccessToken(dc,{refreshToken:tokens.refreshToken,fetchImpl});
                    if(typeof renewed?.accessToken!=='string'||!renewed.accessToken||
                        typeof renewed.refreshToken!=='string'||!renewed.refreshToken)return finish('unavailable',dc);
                    const tools=await protocol.discoverTools(dc,renewed.accessToken,{fetchImpl,includeSchemas:true});
                    if(!Array.isArray(tools)||tools.length>1000)return finish('unavailable',dc);
                    await grants.save(req.workspace,dc,renewed.refreshToken,query.state);
                    // This is only an OAuth grant; mailbox identity and safe
                    // import capability have not been verified.
                    return finish('saved',dc,tools.length,diagnoseImport(dc,tools));
                }catch(_){return finish('unavailable',dc);}
            }
            const tokens=await protocol.exchangeCode(dc,{code:query.code,verifier:intent.verifier,fetchImpl});
            if(typeof tokens?.accessToken!=='string'||!tokens.accessToken)return finish('error',dc);
            const tools=await protocol.discoverTools(dc,tokens.accessToken,{fetchImpl,includeSchemas:true});
            if(!Array.isArray(tools)||tools.length>1000)return finish('error',dc);
            // Only the bounded count and safe contract diagnostic are returned.
            // Raw tool definitions, arbitrary names, credentials and mail never leave the server.
            return finish('verified',dc,tools.length,diagnoseImport(dc,tools));
        }catch(_){
            return finish('error',dc);
        }
    });
}
module.exports={CALLBACK,STATE_COOKIE,RESULT_COOKIE,STATE_TTL_MS,RESULT_TTL_MS,availableZohoMcpRegions,availableZohoMcpPersistenceRegions,listZohoMcpGrants,createState,readState,createResult,readResult,consumeZohoMcpResult,mountZohoMcp};

