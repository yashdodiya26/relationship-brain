'use strict';
const crypto=require('node:crypto');
const {hasTenantReadScope}=require('../services/tenantReadScope');

const LIMIT=10;
const REQUEST_TIMEOUT_MS=6000;
const TOTAL_SYNC_MS=39000;
const HISTORY_RESERVE_MS=12000;
const LATEST_TARGET_MS=24000;
const MAX_PAGE_START=100000;
const MAX_RESPONSE_BYTES=2*1024*1024;
const MAX_TEXT=100000;
const BASES={IN:'https://mail.zoho.in',US:'https://mail.zoho.com'};
class ZohoSyncError extends Error {
    constructor(status,message,code='ZOHO_SYNC_ERROR'){super(message);this.status=status;this.code=code;}
}
const numericId=v=>typeof v==='string'&&/^[1-9]\d{0,39}$/.test(v)?v:null;
const boundedId=v=>Number.isSafeInteger(v)&&v>0&&v<=2147483647?v:null;
function checkScope(pool,workspace){
    if(!hasTenantReadScope(pool,workspace))throw new ZohoSyncError(403,'Workspace administrator required');
}
function safeToken(token){return typeof token==='string'&&token.length>0&&token.length<=8192&&!/[\r\n]/.test(token);}
async function responseJSON(response){
    const declared=Number(response.headers?.get?.('content-length')||0);
    if(declared>MAX_RESPONSE_BYTES)throw new ZohoSyncError(502,'Zoho response too large');
    let bytes=0;const chunks=[];const reader=response.body?.getReader?.();
    if(!reader)throw new ZohoSyncError(502,'Invalid Zoho response');
    try{
        while(true){
            const {done,value}=await reader.read();
            if(done)break;
            bytes+=value.byteLength;
            if(bytes>MAX_RESPONSE_BYTES){await reader.cancel();throw new ZohoSyncError(502,'Zoho response too large');}
            chunks.push(Buffer.from(value));
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }catch(err){if(err instanceof ZohoSyncError)throw err;throw new ZohoSyncError(502,'Invalid Zoho response');}
}
async function getData(base,token,path,query={},fetchImpl=fetch,timeoutMs=REQUEST_TIMEOUT_MS){
    if(!Object.values(BASES).includes(base)||!safeToken(token)||!/^\/api\/accounts\/\d+(?:\/[a-z\d]+)*$/.test(path))
        throw new ZohoSyncError(502,'Invalid Zoho API configuration');
    const url=new URL(path,base);
    for(const [key,value] of Object.entries(query))url.searchParams.set(key,String(value));
    const timeout=Math.min(REQUEST_TIMEOUT_MS,Math.floor(timeoutMs));
    if(!Number.isFinite(timeout)||timeout<1)throw new ZohoSyncError(503,'Zoho page time budget exhausted','ZOHO_PAGE_BUDGET');
    const signal=AbortSignal.timeout(timeout);
    let res,parsed;
    try{
        res=await fetchImpl(url,{method:'GET',headers:{Accept:'application/json',Authorization:'Zoho-oauthtoken '+token},redirect:'error',signal});
        if(res.status===401)throw new ZohoSyncError(502,'Zoho rejected the access token; retry or reconnect');
        if(!res.ok)throw new ZohoSyncError(502,'Zoho request failed');
        parsed=await responseJSON(res);
    }catch(err){
        if(signal.aborted&&timeout<REQUEST_TIMEOUT_MS)throw new ZohoSyncError(503,'Zoho page time budget exhausted','ZOHO_PAGE_BUDGET');
        if(err instanceof ZohoSyncError)throw err;
        throw new ZohoSyncError(502,'Zoho request failed');
    }
    if(Number(parsed?.status?.code)!==200||parsed.data==null)throw new ZohoSyncError(502,'Zoho returned an invalid result');
    return parsed.data;
}
function foldersToSync(folders){
    if(!Array.isArray(folders))throw new ZohoSyncError(502,'Invalid Zoho folder list');
    // FolderType Inbox may describe custom folders. Restrict to exact system paths.
    const result=[];
    for(const [name,direction] of [['Inbox','inbound'],['Sent','outbound']]){
        const matches=folders.filter(f=>f?.folderType===name&&f.path==='/'+name&&numericId(f.folderId));
        if(matches.length!==1)throw new ZohoSyncError(502,'Zoho system Inbox or Sent is unavailable');
        result.push({folderId:matches[0].folderId,direction,name});
    }
    return result;
}
function plainText(value,max=MAX_TEXT){
    if(typeof value!=='string')return '';
    const str=value.slice(0,MAX_RESPONSE_BYTES)
        .replace(/<!--[^]*?-->/g,' ')
        .replace(/<(script|style|head|iframe|object|svg)\b[^>]*>[^]*?<\/\1\s*>/gi,' ')
        .replace(/<br\s*\/?\s*>|<\/(?:p|div|li|tr|blockquote|h[1-6])\s*>/gi,'\n')
        .replace(/<[^>]*>/g,' ')
        .replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi,(_,e)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ','#39':"'",'#x27':"'"})[e.toLowerCase()])
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,' ')
        .replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
    return str.slice(0,max);
}
function extractAddresses(v){
    if(typeof v!=='string')return [];
    const decoded=v.slice(0,2000).replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi,x=>plainText(x,10));
    return [...new Set((decoded.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}/gi)||[]).map(x=>x.toLowerCase()).filter(x=>x.length<=254))];
}
function normalizeMessage(row,folder,mailboxEmail,content){
    if(!row||row.folderId!==folder.folderId||!numericId(row.messageId)||typeof content!=='string')return null;
    const millis=Number(folder.direction==='outbound'?(row.sentDateInGMT||row.receivedTime):(row.receivedTime||row.sentDateInGMT));
    if(!Number.isSafeInteger(millis)||millis<946684800000||millis>Date.now()+86400000)return null;
    const from=extractAddresses(row.fromAddress);
    const peers=folder.direction==='outbound'?extractAddresses(row.toAddress).filter(x=>x!==mailboxEmail.toLowerCase()):from.filter(x=>x!==mailboxEmail.toLowerCase());
    return {
        remoteId:row.messageId,direction:folder.direction,messageTs:new Date(millis).toISOString(),
        subject:plainText(row.subject,500),text:plainText(content),sender:from.length===1?from[0]:null,
        // Do not guess the intended client if there are multiple recipients or self mail.
        peer:peers.length===1?peers[0]:null
    };
}
function externalId(workspaceId,account,remoteId){
    return 'zoho:'+crypto.createHash('sha256').update(JSON.stringify([workspaceId,account.dc,account.provider_account_id,remoteId])).digest('hex');
}
const INSERT_SQL=`WITH held AS MATERIALIZED (
 SELECT id FROM email_accounts WHERE organization_id=$1 AND provider='zoho' AND id=$2 AND status='active'
 AND sync_lease_id=$3 AND sync_lease_until>now() FOR UPDATE
), eligible AS (
 SELECT id FROM held WHERE NOT EXISTS(SELECT 1 FROM messages WHERE organization_id=$1 AND channel='zoho' AND external_id=$4)
), existing AS (
 SELECT c.id FROM clients c JOIN eligible ON true WHERE c.organization_id=$1 AND $10::text IS NOT NULL AND lower(c.email)=$10
), new_client AS (
 INSERT INTO clients(organization_id,name,email)
 SELECT $1,split_part($10,'@',1),$10 FROM eligible WHERE $10 IS NOT NULL AND NOT EXISTS(SELECT 1 FROM existing)
 ON CONFLICT DO NOTHING RETURNING id
), chosen AS (
 SELECT id FROM existing WHERE (SELECT count(*) FROM existing)=1
 UNION ALL SELECT id FROM new_client
), added AS (
 INSERT INTO messages(organization_id,client_id,channel,direction,external_id,raw_text,subject,message_ts,sender_email,email_account_id,gmail_mailbox_key)
 SELECT $1,(SELECT id FROM chosen LIMIT 1),'zoho',$5,$4,$6,$7,$8,$9,id,'zoho:account:'||id::text FROM eligible
 ON CONFLICT DO NOTHING RETURNING id
)
SELECT EXISTS(SELECT 1 FROM held) AS held, EXISTS(SELECT 1 FROM added) AS imported`;
async function persistMessage(pool,workspace,account,lease,msg){
    const {rows}=await pool.query(INSERT_SQL,[workspace.id,account.id,lease,externalId(workspace.id,account,msg.remoteId),
        msg.direction,msg.text,msg.subject,msg.messageTs,msg.sender,msg.peer]);
    if(rows[0]?.held!==true)throw new ZohoSyncError(409,'Zoho sync interrupted by account change or expired lease','ZOHO_BUSY');
    return rows[0].imported===true;
}
function pageOffset(state,folder){
    const value=state?.zoho?.[folder.name]?.start;
    const previousId=state?.zoho?.[folder.name]?.folderId;
    return previousId===folder.folderId&&Number.isSafeInteger(value)&&value>=1&&value<=MAX_PAGE_START?value:1;
}
// Every sync revisits each folder's first page. A separate history cursor is
// advanced only after its whole page has been considered; offset-based provider
// pagination can shift as mail arrives, so completion is never a whole-mailbox claim.
function nextPageStart(dataLength,start){
    return dataLength===LIMIT&&start+LIMIT<=MAX_PAGE_START?start+LIMIT:1;
}
function splitDeadline(deadline,now,remainingPages){
    return now()+Math.max(0,Math.floor((deadline-now())/remainingPages));
}
async function readFolderPage({folder,start,deadline,now,call,pool,workspace,account,lease,result}){
    const budgetCall=(path,params)=>call(path,params,deadline-now());
    if(now()>=deadline)return {complete:false,next:start};
    let data;
    try{
        data=await budgetCall('/messages/view',{folderId:folder.folderId,start,limit:LIMIT,includeto:true,sortBy:'date',sortorder:false,includesent:folder.name==='Sent'});
        if(!Array.isArray(data)||data.length>LIMIT)throw new ZohoSyncError(502,'Invalid Zoho mail list');
        for(const row of data){
            if(now()>=deadline)return {complete:false,next:start};
            result.fetched++;
            if(!numericId(row?.messageId)||row.folderId!==folder.folderId){result.skipped++;continue;}
            const known=await pool.query("SELECT 1 FROM messages WHERE organization_id=$1 AND channel='zoho' AND external_id=$2",[workspace.id,externalId(workspace.id,account,row.messageId)]);
            if(known.rows.length){result.duplicates++;continue;}
            if(now()>=deadline)return {complete:false,next:start};
            const body=await budgetCall('/folders/'+folder.folderId+'/messages/'+row.messageId+'/content',{includeBlockContent:false});
            const msg=normalizeMessage(row,folder,account.email,body?.content);
            if(!msg){result.skipped++;continue;}
            // A completed body fetch may cross the deadline by milliseconds;
            // do not give one folder an unbounded sequence of DB writes after it.
            if(now()>=deadline)return {complete:false,next:start};
            if(await persistMessage(pool,workspace,account,lease,msg))result.imported++;else result.duplicates++;
        }
    }catch(err){
        if(err?.code==='ZOHO_PAGE_BUDGET')return {complete:false,next:start};
        throw err;
    }
    return {complete:true,next:nextPageStart(data.length,start)};
}
async function syncZohoAccount(pool,workspace,id,deps={}){
    checkScope(pool,workspace);
    if(!boundedId(id))throw new ZohoSyncError(400,'Invalid Zoho account');
    const {zohoConfig,getZohoAccessToken}=deps.oauth||require('./oauth');
    const fallback=zohoConfig(deps.env);
    if(!fallback||!Object.values(BASES).includes(fallback.mailBase))throw new ZohoSyncError(503,'Zoho Mail is not configured');
    const now=typeof deps.now==='function'?deps.now:Date.now;
    const lease=crypto.randomUUID(),deadline=now()+TOTAL_SYNC_MS;
    const claim=await pool.query(`UPDATE email_accounts SET sync_lease_id=$3,sync_lease_until=now()+interval '90 seconds'
        WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND status='active'
        AND (sync_lease_until IS NULL OR sync_lease_until<now())
        RETURNING id,email,provider,dc,provider_account_id,refresh_token_enc,sync_state`,[workspace.id,id,lease]);
    if(claim.rows.length!==1)throw new ZohoSyncError(409,'Zoho account unavailable, requires reconnect, or is already syncing','ZOHO_BUSY');
    const account=claim.rows[0];
    const result={fetched:0,imported:0,duplicates:0,skipped:0,errors:0,pending:false,window:'recent_inbox_sent'};
    try{
        if(!numericId(account.provider_account_id)||!Object.hasOwn(BASES,account.dc))
            throw new ZohoSyncError(409,'Zoho account requires reconnect','ZOHO_RECONNECT');
        const config=zohoConfig(deps.env,account.dc);
        if(!config||config.dc!==account.dc||BASES[account.dc]!==config.mailBase)
            throw new ZohoSyncError(503,'Zoho Mail is not configured for this region','ZOHO_REGION_CONFIG');
        const token=await getZohoAccessToken(account,{env:deps.env,fetchImpl:deps.fetchImpl});
        const api='/api/accounts/'+account.provider_account_id;
        const call=(path,params,timeout)=>getData(config.mailBase,token,api+path,params,deps.fetchImpl||fetch,timeout);
        const folders=foldersToSync(await call('/folders',{},deadline-now()));
        const state={zoho:{}};
        const historical=folders.filter(folder=>pageOffset(account.sync_state,folder)>1);
        const remaining=Math.max(0,deadline-now());
        // Keep a fair portion of the deadline for existing history cursors, but
        // leave at least two-thirds for the newest Inbox/Sent pages first.
        const reserved=historical.length?Math.min(HISTORY_RESERVE_MS,Math.floor(remaining/3),Math.max(0,remaining-LATEST_TARGET_MS)):0;
        const latestDeadline=deadline-reserved;
        let firstError=null;
        const readPage=(folder,start,until)=>readFolderPage({folder,start,deadline:until,now,call,pool,workspace,account,lease,result});
        // Latest pages always run, even while an older history cursor is pending.
        for(let index=0;index<folders.length;index++){
            const folder=folders[index],previous=pageOffset(account.sync_state,folder);
            state.zoho[folder.name]={start:previous,folderId:folder.folderId};
            const until=splitDeadline(latestDeadline,now,folders.length-index);
            try{
                const page=await readPage(folder,1,until);
                if(!page.complete)result.pending=true;
                else if(previous===1)state.zoho[folder.name].start=page.next;
            }catch(err){
                // A failed Inbox provider request must not suppress the Sent
                // attempt. A lost lease, however, invalidates the entire sync.
                if(err?.status===409)throw err;
                firstError ||=err;
            }
        }
        // If there was a real provider failure, keep the prior state so the
        // retry re-reads the same bounded pages without losing earlier rows.
        if(firstError)throw firstError;
        // One history page per invocation leaves room for real progress rather
        // than splitting the residual deadline into tiny slices. Rotate the
        // preferred folder across repeated calls, even if a page times out.
        const selected=historical.find(folder=>folder.name===account.sync_state?.zoho?.nextHistoryFolder)||historical[0];
        if(selected){
            state.zoho.nextHistoryFolder=selected.name==='Inbox'?'Sent':'Inbox';
            const start=pageOffset(account.sync_state,selected);
            try{
                const page=await readPage(selected,start,deadline);
                if(page.complete)state.zoho[selected.name].start=page.next;
                else result.pending=true;
            }catch(err){
                if(err?.status===409)throw err;
                // Recent pages already succeeded. Preserve the history cursor
                // and report a partial sync, allowing the alternate folder to
                // make progress on the next request.
                result.errors++;
                result.pending=true;
            }
        }else{
            state.zoho.nextHistoryFolder=account.sync_state?.zoho?.nextHistoryFolder==='Sent'?'Sent':'Inbox';
        }
        if(folders.some(folder=>state.zoho[folder.name].start!==1))result.pending=true;
        const finalized=await pool.query("UPDATE email_accounts SET sync_state=$4,last_sync_at=now(),sync_error=$5 WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND sync_lease_id=$3 AND sync_lease_until>now() RETURNING id",[workspace.id,id,lease,state,result.errors?'Zoho history page interrupted; some messages were saved and the cursor was retained. Retry to continue.':null]);
        if(!finalized.rows.length)throw new ZohoSyncError(409,'Zoho sync interrupted by account change or expired lease','ZOHO_BUSY');
        return result;
    }catch(err){
        const reconnect=err?.code==='ZOHO_RECONNECT';
        await pool.query("UPDATE email_accounts SET sync_error=$4,status=CASE WHEN $5::boolean THEN 'needs_reconnect' ELSE status END WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND sync_lease_id=$3",[workspace.id,id,lease,reconnect?'Zoho authorization expired. Reconnect required.':err?.code==='ZOHO_REGION_CONFIG'?'Zoho Mail is not configured for this mailbox region. Contact your application administrator.':'Zoho sync interrupted; retry will re-read the current page. Some messages may already be saved.',reconnect]);
        if(reconnect)throw new ZohoSyncError(409,'Zoho account requires reconnect','ZOHO_RECONNECT');
        if(err instanceof ZohoSyncError)throw err;
        throw new ZohoSyncError(502,'Zoho sync interrupted; retry later');
    }finally{
        await pool.query("UPDATE email_accounts SET sync_lease_id=NULL,sync_lease_until=NULL WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND sync_lease_id=$3",[workspace.id,id,lease]);
    }
}
async function zohoStatus(pool,workspace,deps={}){
    checkScope(pool,workspace);
    const oauth=deps.oauth||require('./oauth');
    const configs=typeof oauth.zohoConfigs==='function'?oauth.zohoConfigs(deps.env):[oauth.zohoConfig(deps.env)].filter(Boolean);
    const regions=configs.map(c=>c.dc).filter(dc=>Object.hasOwn(BASES,dc));
    const inConfig=configs.find(c=>c.dc==='IN'),usConfig=configs.find(c=>c.dc==='US');
    const autoConnect=!!(inConfig?.clientId&&usConfig?.clientId&&inConfig.clientId===usConfig.clientId);
    const {rows}=await pool.query("SELECT id,email,status,dc,last_sync_at,sync_error,COALESCE(sync_lease_until>now(),false) AS busy FROM email_accounts WHERE organization_id=$1 AND provider='zoho' ORDER BY id",[workspace.id]);
    return {configured:regions.length>0,regions,autoConnect,accounts:rows};
}
module.exports={ZohoSyncError,syncZohoAccount,zohoStatus,foldersToSync,normalizeMessage,externalId,plainText,extractAddresses,getData,INSERT_SQL,pageOffset,nextPageStart,splitDeadline};
