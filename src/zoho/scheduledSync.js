'use strict';
const {timingSafeEqual}=require('node:crypto');
const {syncZohoAccount}=require('./sync');

// Claim one active Zoho mailbox per invocation across all workspaces. Rotate on
// attempts, not successful imports, so a provider failure cannot starve others.
// The 90-second cooldown spans the existing mailbox import lease and prevents
// parallel cron calls selecting the same account. Only server-created scope
// metadata leaves the system query; mailbox credentials never cross this boundary.
const CLAIM_SQL=`WITH candidate AS (
    SELECT a.id,a.organization_id
    FROM public.email_accounts a
    WHERE a.provider='zoho' AND a.status='active'
    AND a.dc=ANY($1::text[])
    AND (a.sync_lease_until IS NULL OR a.sync_lease_until<now())
    AND (a.zoho_last_worker_at IS NULL OR a.zoho_last_worker_at<now()-interval '90 seconds')
    ORDER BY a.zoho_last_worker_at ASC NULLS FIRST,a.id
    LIMIT 1 FOR UPDATE OF a SKIP LOCKED
), claimed AS (
    UPDATE public.email_accounts a SET zoho_last_worker_at=now()
    FROM candidate c WHERE a.id=c.id AND a.organization_id=c.organization_id
    RETURNING a.id,a.organization_id
)
SELECT c.id,c.organization_id,o.name,o.slug FROM claimed c
JOIN public.organizations o ON o.id=c.organization_id`;

const empty=configured=>({configured,accountsProcessed:0,fetched:0,imported:0,duplicates:0,skipped:0,errors:0,pending:0,busy:0});
async function runScheduledZohoSync(pool,deps={}){
    const env=deps.env||process.env;
    const oauth=deps.oauth||require('./oauth');
    if(env.ZOHO_BACKGROUND_SYNC_ENABLED!=='true')return empty(false);
    const configs=typeof oauth.zohoConfigs==='function'?oauth.zohoConfigs(env):[oauth.zohoConfig(env)].filter(Boolean);
    const regions=configs.map(c=>c.dc).filter(dc=>dc==='IN'||dc==='US');
    if(!regions.length)return empty(false);
    const result=empty(true);
    const {rows}=await pool.systemQuery(CLAIM_SQL,[regions]);
    if(!rows.length)return result;
    const row=rows[0];
    const workspace={id:row.organization_id,name:row.name,role:'owner',legacy:row.slug==='default'};
    // Same bounded, read-only, tenant-scoped import as the manual connector.
    // The account-level import lease still prevents overlap with manual imports.
    try{
        const stats=await pool.runInWorkspace(workspace,()=>(deps.syncAccount||syncZohoAccount)(pool,workspace,row.id,deps));
        result.accountsProcessed=1;
        for(const key of ['fetched','imported','duplicates','skipped','errors'])result[key]=stats[key]||0;
        result.pending=stats.pending?1:0;
    }catch(err){
        if(err?.code==='ZOHO_BUSY')result.busy=1;
        else result.errors=1;
    }
    return result;
}

function authorized(header,secret){
    if(typeof header!=='string'||typeof secret!=='string'||secret.length<16)return false;
    const expected=Buffer.from('Bearer '+secret),given=Buffer.from(header);
    return expected.length===given.length&&timingSafeEqual(expected,given);
}

// Mounted before interactive authentication; no browser cookie is required.
// Neither request body nor query string can choose an organization/account.
function mountZohoScheduledSync(app,pool,deps={}){
    app.get('/api/cron/zoho',async(req,res)=>{
        res.set('Cache-Control','private, no-store');
        if(!authorized(req.headers?.authorization,(deps.env||process.env).CRON_SECRET))return res.status(401).json({error:'Unauthorized'});
        try{
            const result=await runScheduledZohoSync(pool,deps);
            return res.status(result.errors?502:200).json({ok:result.errors===0,...result});
        }catch(_){return res.status(503).json({error:'Zoho scheduled sync unavailable'});}
    });
}
module.exports={runScheduledZohoSync,CLAIM_SQL,mountZohoScheduledSync};
