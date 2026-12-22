'use strict';
const {createHash}=require('node:crypto');
const {verifySignature,verifyChallenge,normalizeTextEvents}=require('./metaWebhook');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const numericId=/^\d{5,32}$/;
class WebhookError extends Error {constructor(status){super('Webhook rejected');this.status=status;}}
function config(env=process.env){
  if(env.META_WHATSAPP_ENABLED!=='true'||!UUID.test(env.META_WHATSAPP_WORKSPACE_ID||'')||
     !numericId.test(env.META_WHATSAPP_WABA_ID||'')||!numericId.test(env.META_WHATSAPP_PHONE_NUMBER_ID||'')||
     typeof env.META_APP_SECRET!=='string'||env.META_APP_SECRET.length<32||
     typeof env.META_WEBHOOK_VERIFY_TOKEN!=='string'||env.META_WEBHOOK_VERIFY_TOKEN.length<32)return null;
  // Stage 2 supports a single administrator-provisioned, verified account.
  // Never derive the tenant from a webhook or an unverified browser input.
  return {workspaceId:env.META_WHATSAPP_WORKSPACE_ID,wabaId:env.META_WHATSAPP_WABA_ID,phoneId:env.META_WHATSAPP_PHONE_NUMBER_ID,secret:env.META_APP_SECRET,verifyToken:env.META_WEBHOOK_VERIFY_TOKEN};
}
function routeEvents(cfg,payload){
  const events=normalizeTextEvents(payload).filter(e=>e.wabaId===cfg.wabaId&&e.phoneNumberId===cfg.phoneId);
  if(events.length>500)throw new WebhookError(413);
  return events.map(e=>{
    const contactPhone=e.contactPhone?.replace(/\D/g,'')||null;
    const externalId='meta-wa:'+createHash('sha256').update(JSON.stringify([cfg.workspaceId,cfg.wabaId,cfg.phoneId,e.externalId])).digest('hex');
    return {external_id:externalId,direction:e.direction,raw_text:e.text,message_ts:e.timestamp,
      phone:contactPhone,sender_email:'meta:'+(contactPhone||e.contactUserId)};
  });
}
// Use the existing tenant role with explicit organization predicates. Link an
// existing client only on an exact, unambiguous normalized phone match. Unknown
// and ambiguous identities remain unlinked; do not create or merge customers.
const INSERT_SQL="INSERT INTO messages(organization_id,client_id,channel,direction,external_id,raw_text,subject,message_ts,sender_email) "+
"SELECT $1,matched_client.id,'whatsapp',r.direction,r.external_id,r.raw_text,'WhatsApp Business message',r.message_ts,r.sender_email "+
"FROM jsonb_to_recordset($2::jsonb) AS r(external_id text,direction text,raw_text text,message_ts timestamptz,phone text,sender_email text) "+
"LEFT JOIN LATERAL (SELECT CASE WHEN COUNT(*)=1 THEN MIN(c.id) END AS id FROM clients c WHERE c.organization_id=$1 AND r.phone IS NOT NULL AND regexp_replace(c.phone,'[^0-9]','','g')=r.phone) matched_client ON true "+
"ON CONFLICT DO NOTHING RETURNING id";
async function receiveWebhook(pool,cfg,raw,signature){
  if(!cfg)throw new WebhookError(404);
  if(!verifySignature(raw,signature,cfg.secret))throw new WebhookError(403);
  let payload;try{payload=JSON.parse(raw.toString('utf8'));}catch(_){throw new WebhookError(400);}
  if(payload?.object!=='whatsapp_business_account'||!Array.isArray(payload.entry))throw new WebhookError(400);
  const records=routeEvents(cfg,payload);
  if(!records.length)return {received:0,inserted:0};
  return pool.runInWorkspace({id:cfg.workspaceId,role:'owner',legacy:false},async()=>{
    const result=await pool.query(INSERT_SQL,[cfg.workspaceId,JSON.stringify(records)]);
    return {received:records.length,inserted:result.rowCount};
  });
}
function mountMetaWebhook(app,express,pool){
  const path='/api/webhooks/whatsapp/meta';
  app.get(path,(req,res)=>{
    const cfg=config();if(!cfg)return res.sendStatus(404);
    const challenge=verifyChallenge(req.query,cfg.verifyToken);
    return challenge===null?res.sendStatus(403):res.type('text/plain').send(challenge);
  });
  app.post(path,(req,res,next)=>config()?next():res.sendStatus(404),
    express.raw({type:'application/json',limit:'256kb',inflate:false}),async(req,res)=>{
      try{
        await receiveWebhook(pool,config(),req.body,req.get('x-hub-signature-256'));
        // Acknowledge only once supported events are durably inserted/deduped.
        return res.sendStatus(200);
      }catch(e){
        if(e instanceof WebhookError)return res.sendStatus(e.status);
        // Never log raw event bodies, identities or authorization headers.
        return res.sendStatus(503);
      }
    });
}
module.exports={config,routeEvents,receiveWebhook,mountMetaWebhook,INSERT_SQL,WebhookError};
