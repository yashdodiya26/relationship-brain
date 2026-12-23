'use strict';
const crypto=require('../security/crypto');
const {createHash}=require('node:crypto');
const NONCE=/^[A-Za-z0-9_-]{43}$/;
function nonceHash(nonce){if(typeof nonce!=='string'||!NONCE.test(nonce))throw Error('Invalid OAuth intent');return createHash('sha256').update(nonce).digest('hex');}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES=new Set(['owner','admin']);
const REGIONS=new Set(['IN','US']);
const TOKEN=/^[A-Za-z0-9._~-]{1,4096}$/;
function workspaceId(pool,workspace){
    const current=pool.currentWorkspace?.();
    if(!workspace||typeof workspace.id!=='string'||!UUID.test(workspace.id)||
        !current||current.id!==workspace.id||current.role!==workspace.role||!ROLES.has(workspace.role))
        throw Error('Workspace authorization required');
    return workspace.id;
}
function validateRegion(region){if(!REGIONS.has(region))throw Error('Invalid grant region');}
function validateToken(refreshToken){if(typeof refreshToken!=='string'||!TOKEN.test(refreshToken))throw Error('Invalid OAuth grant');}
function createGrantStore(pool,{cipher=crypto}={}){
    async function preflight(workspace){
        const id=workspaceId(pool,workspace);
        // Reject missing migrations, inaccessible private storage or encryption key
        // before sending the administrator through a persistent consent flow.
        if(cipher.decrypt(cipher.encrypt('rb-mcp-grant-key-check'))!=='rb-mcp-grant-key-check')throw Error('Grant storage unavailable');
        await pool.systemQuery('SELECT region FROM rb_private.zoho_mcp_grants WHERE organization_id=$1 LIMIT 1',[id]);
    }
    async function begin(workspace,region,nonce){
        const id=workspaceId(pool,workspace);validateRegion(region);
        await pool.systemQuery(
            `INSERT INTO rb_private.zoho_mcp_grants (organization_id,region,consent_nonce_hash,consent_expires_at)
               VALUES ($1,$2,$3,now()+interval '5 minutes')
               ON CONFLICT (organization_id,region) DO UPDATE
               SET consent_nonce_hash=EXCLUDED.consent_nonce_hash,consent_expires_at=EXCLUDED.consent_expires_at`,[id,region,nonceHash(nonce)]);
    }
    function seal(id,region,refreshToken){
        validateToken(refreshToken);
        const encrypted=cipher.encrypt(JSON.stringify({version:1,organizationId:id,region,refreshToken}));
        if(typeof encrypted!=='string'||!encrypted||encrypted===refreshToken)throw Error('Grant encryption unavailable');
        return encrypted;
    }
    function unseal(id,region,encrypted){
        let data;try{data=JSON.parse(cipher.decrypt(encrypted));}catch(_){throw Error('Grant unavailable');}
        if(data?.version!==1||data.organizationId!==id||data.region!==region)throw Error('Grant binding invalid');
        validateToken(data.refreshToken);return data.refreshToken;
    }
    async function save(workspace,region,refreshToken,nonce){
        const id=workspaceId(pool,workspace);
        validateRegion(region);validateToken(refreshToken);
        // Including both binding values inside the authenticated ciphertext
        // prevents use of a token swapped between organizations or regions.
        const encrypted=seal(id,region,refreshToken);
        // Compare-and-set consumes this consent and does not resurrect an
        // authorization removed by a concurrent disconnect or newer consent.
        const result=await pool.systemQuery(
            `UPDATE rb_private.zoho_mcp_grants
               SET refresh_token_enc=$3,refresh_verified_at=now(),consent_nonce_hash=NULL,consent_expires_at=NULL,review_report=NULL,reviewed_at=NULL
               WHERE organization_id=$1 AND region=$2 AND consent_nonce_hash=$4 AND consent_expires_at>now()`,
            [id,region,encrypted,nonceHash(nonce)]);
        if(result.rowCount!==1)throw Error('Grant intent expired or revoked');
    }
    // Internal-only access-token refresh. No web route exposes credentials;
    // a future authorized importer must use the fixed Zoho protocol function.
    // The DB row lock serializes refresh-token rotation and local removal.
    async function refresh(workspace,region,{fetchImpl=fetch,env=process.env}={}){
        if(env.ZOHO_MCP_PERSISTENCE_ENABLED!=='true')throw Error('Grant use disabled');
        const id=workspaceId(pool,workspace);validateRegion(region);
        return pool.systemTransaction(async client=>{
            const result=await client.query(`SELECT refresh_token_enc FROM rb_private.zoho_mcp_grants
                WHERE organization_id=$1 AND region=$2 AND refresh_token_enc IS NOT NULL FOR UPDATE`,[id,region]);
            if(result.rows.length!==1)throw Error('Grant authorization required');
            const token=unseal(id,region,result.rows[0].refresh_token_enc);
            const next=await require('./mcp').refreshAccessToken(region,{refreshToken:token,fetchImpl});
            const update=await client.query(`UPDATE rb_private.zoho_mcp_grants SET refresh_token_enc=$3,refresh_verified_at=now()
                WHERE organization_id=$1 AND region=$2`,[id,region,seal(id,region,next.refreshToken)]);
            if(update.rowCount!==1)throw Error('Grant removed');
            return next.accessToken;
        });
    }
    // Metadata-only engineering review, never token, mailbox identity or content.
    async function recordReview(workspace,region,encodedReport){
        const id=workspaceId(pool,workspace);validateRegion(region);
        const {decodeDiagnostic,encodeDiagnostic}=require('./mcpDiagnostic');
        if(typeof encodedReport!=='string'||encodedReport.length>3500||!encodedReport||
            encodeDiagnostic(decodeDiagnostic(encodedReport))!==encodedReport)throw Error('Invalid review report');
        const result=await pool.systemQuery(
            `UPDATE rb_private.zoho_mcp_grants SET review_report=$3,reviewed_at=now()
               WHERE organization_id=$1 AND region=$2 AND refresh_token_enc IS NOT NULL`,[id,region,encodedReport]);
        if(result.rowCount!==1)throw Error('Grant removed');
    }
    async function list(workspace){
        const id=workspaceId(pool,workspace);
        const {rows}=await pool.systemQuery(
            'SELECT region,refresh_verified_at FROM rb_private.zoho_mcp_grants WHERE organization_id=$1 AND refresh_token_enc IS NOT NULL ORDER BY region',[id]);
        return rows.filter(row=>REGIONS.has(row.region)).map(row=>({region:row.region,status:'authorized',refresh_verified_at:row.refresh_verified_at}));
    }
    async function clear(workspace,region){
        const id=workspaceId(pool,workspace);validateRegion(region);
        await pool.systemQuery('DELETE FROM rb_private.zoho_mcp_grants WHERE organization_id=$1 AND region=$2',[id,region]);
    }
    return {preflight,begin,save,list,clear,refresh,recordReview};
}
module.exports={createGrantStore};
