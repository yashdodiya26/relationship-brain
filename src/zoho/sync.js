'use strict';
const crypto=require('node:crypto');
const {hasTenantReadScope}=require('../services/tenantReadScope');

const LIMIT=10;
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
async function getData(base,token,path,query={},fetchImpl=fetch){
    if(!Object.values(BASES).includes(base)||!safeToken(token)||!/^\/api\/accounts\/\d+(?:\/[a-z\d]+)*$/.test(path))
        throw new ZohoSyncError(502,'Invalid Zoho API configuration');
    const url=new URL(path,base);
    for(const [key,value] of Object.entries(query))url.searchParams.set(key,String(value));
    let res;
    try{res=await fetchImpl(url,{method:'GET',headers:{Accept:'application/json',Authorization:'Zoho-oauthtoken '+token},redirect:'error',signal:AbortSignal.timeout(6000)});}
    catch(_){throw new ZohoSyncError(502,'Zoho request failed');}
    if(res.status===401)throw new ZohoSyncError(502,'Zoho rejected the access token; retry or reconnect');
    if(!res.ok)throw new ZohoSyncError(502,'Zoho request failed');
    const parsed=await responseJSON(res);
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
    if(rows[0]?.held!==true)throw new ZohoSyncError(409,'Zoho sync interrupted by account change or expired lease');
    return rows[0].imported===true;
}
function pageOffset(state,folder){
    const value=state?.zoho?.[folder.name]?.start;
    const previousId=state?.zoho?.[folder.name]?.folderId;
    return previousId===folder.folderId&&Number.isSafeInteger(value)&&value>=1&&value<=100000?value:1;
}
async function syncZohoAccount(pool,workspace,id,deps={}){
    checkScope(pool,workspace);
    if(!boundedId(id))throw new ZohoSyncError(400,'Invalid Zoho account');
    const {zohoConfig,getZohoAccessToken}=deps.oauth||require('./oauth');
    const config=zohoConfig(deps.env);
    if(!config||!Object.values(BASES).includes(config.mailBase))throw new ZohoSyncError(503,'Zoho Mail is not configured');
    const lease=crypto.randomUUID(),deadline=Date.now()+39000;
    const claim=await pool.query(`UPDATE email_accounts SET sync_lease_id=$3,sync_lease_until=now()+interval '90 seconds'
        WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND status='active'
        AND (sync_lease_until IS NULL OR sync_lease_until<now())
        RETURNING id,email,provider,dc,provider_account_id,refresh_token_enc,sync_state`,[workspace.id,id,lease]);
    if(claim.rows.length!==1)throw new ZohoSyncError(409,'Zoho account unavailable, requires reconnect, or is already syncing');
    const account=claim.rows[0];
    const result={fetched:0,imported:0,duplicates:0,skipped:0,errors:0,pending:false,window:'recent_inbox_sent'};
    try{
        if(!numericId(account.provider_account_id)||account.dc!==config.dc||BASES[account.dc]!==config.mailBase)
            throw new ZohoSyncError(409,'Zoho account requires reconnect');
        const token=await getZohoAccessToken(account,{env:deps.env,fetchImpl:deps.fetchImpl});
        const api='/api/accounts/'+account.provider_account_id;
        const call=(path,params)=>getData(config.mailBase,token,path,params,deps.fetchImpl||fetch);
        const folders=foldersToSync(await call(api+'/folders'));
        const state={zoho:{}};
        for(const folder of folders){
            const start=pageOffset(account.sync_state,folder);
            state.zoho[folder.name]={start,folderId:folder.folderId};
            if(Date.now()>=deadline){result.pending=true;continue;}
            const data=await call(api+'/messages/view',{folderId:folder.folderId,start,limit:LIMIT,includeto:true,sortBy:'date',sortorder:false,includesent:folder.name==='Sent'});
            if(!Array.isArray(data)||data.length>LIMIT)throw new ZohoSyncError(502,'Invalid Zoho mail list');
            let complete=true;
            for(const row of data){
                if(Date.now()>=deadline){complete=false;result.pending=true;break;}
                result.fetched++;
                if(!numericId(row?.messageId)||row.folderId!==folder.folderId){result.skipped++;continue;}
                // Skip known imports before fetching their bodies. The insert repeats the lease and dedup guards.
                const known=await pool.query("SELECT 1 FROM messages WHERE organization_id=$1 AND channel='zoho' AND external_id=$2",[workspace.id,externalId(workspace.id,account,row.messageId)]);
                if(known.rows.length){result.duplicates++;continue;}
                const body=await call(api+'/folders/'+folder.folderId+'/messages/'+row.messageId+'/content',{includeBlockContent:false});
                const msg=normalizeMessage(row,folder,account.email,body?.content);
                if(!msg){result.skipped++;continue;}
                if(await persistMessage(pool,workspace,account,lease,msg))result.imported++;else result.duplicates++;
            }
            if(complete)state.zoho[folder.name].start=data.length===LIMIT&&start+LIMIT<=100000?start+LIMIT:1;
            if(state.zoho[folder.name].start!==1)result.pending=true;
        }
        const finalized=await pool.query("UPDATE email_accounts SET sync_state=$4,last_sync_at=now(),sync_error=NULL WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND sync_lease_id=$3 AND sync_lease_until>now() RETURNING id",[workspace.id,id,lease,state]);
        if(!finalized.rows.length)throw new ZohoSyncError(409,'Zoho sync interrupted by account change or expired lease');
        return result;
    }catch(err){
        const reconnect=err?.code==='ZOHO_RECONNECT';
        await pool.query("UPDATE email_accounts SET sync_error=$4,status=CASE WHEN $5::boolean THEN 'needs_reconnect' ELSE status END WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND sync_lease_id=$3",[workspace.id,id,lease,reconnect?'Zoho authorization expired. Reconnect required.':'Zoho sync interrupted; retry will re-read the current page. Some messages may already be saved.',reconnect]);
        if(reconnect)throw new ZohoSyncError(409,'Zoho account requires reconnect');
        if(err instanceof ZohoSyncError)throw err;
        throw new ZohoSyncError(502,'Zoho sync interrupted; retry later');
    }finally{
        await pool.query("UPDATE email_accounts SET sync_lease_id=NULL,sync_lease_until=NULL WHERE organization_id=$1 AND id=$2 AND provider='zoho' AND sync_lease_id=$3",[workspace.id,id,lease]);
    }
}
async function zohoStatus(pool,workspace,deps={}){
    checkScope(pool,workspace);
    const oauth=deps.oauth||require('./oauth');
    const configured=!!oauth.zohoConfig(deps.env);
    const {rows}=await pool.query("SELECT id,email,status,last_sync_at,sync_error,COALESCE(sync_lease_until>now(),false) AS busy FROM email_accounts WHERE organization_id=$1 AND provider='zoho' ORDER BY id",[workspace.id]);
    return {configured,accounts:rows};
}
module.exports={ZohoSyncError,syncZohoAccount,zohoStatus,foldersToSync,normalizeMessage,externalId,plainText,extractAddresses,getData,INSERT_SQL,pageOffset};
