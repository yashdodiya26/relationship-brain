'use strict';

const {canUseTenantRole}=require('../security/workspaceAccess');
const MAX_ID=2147483647;
class InboxError extends Error {constructor(status,message){super(message);this.status=status;}}
const CHANNELS=new Set(['gmail','whatsapp']);
function positiveInt(value,max=MAX_ID){
    if(typeof value!=='string'||!/^[1-9]\d*$/.test(value))return null;
    const n=Number(value);return Number.isSafeInteger(n)&&n<=max?n:null;
}
function parseQuery(query={}){
    const channel=query.channel===undefined||query.channel===''?null:query.channel;
    if(channel!==null&&!CHANNELS.has(channel))throw new InboxError(400,'Invalid channel');
    const search=query.q===undefined?'':query.q;
    if(typeof search!=='string'||search.length>160||/[\u0000-\u001f]/.test(search))throw new InboxError(400,'Search must be at most 160 characters');
    const before=query.before===undefined?null:positiveInt(query.before);
    if(query.before!==undefined&&!before)throw new InboxError(400,'Invalid message cursor');
    const limit=query.limit===undefined?25:positiveInt(query.limit,50);
    if(!limit)throw new InboxError(400,'Limit must be 1–50');
    return {channel,search:search.trim(),before,limit};
}
function gate(pool,workspace){
    const current=pool.currentWorkspace();
    if(!canUseTenantRole(workspace)||!canUseTenantRole(current)||current.id!==workspace.id||current.role!==workspace.role)
        throw new InboxError(403,'Workspace administrator required');
}
// Skip group and broadcast records, including imported WhatsApp identifiers.
// All values from the caller use bound parameters. Never return HTML bodies,
// email credentials, or attachments through this read-only view.
const VISIBLE="m.channel IN ('gmail','whatsapp') AND (m.channel<>'whatsapp' OR COALESCE(m.sender_email,'') !~* '(@g[.]us|@broadcast|@newsletter)$')";
const JOIN=' LEFT JOIN clients c ON c.id=m.client_id AND c.organization_id=m.organization_id ';
const SEARCH="($2::text IS NULL OR m.channel=$2) AND ($3::text='' OR strpos(lower(concat_ws(' ',c.name,m.sender_email,m.subject,left(m.raw_text,20000))),lower($3))>0)";
const TIME="COALESCE(m.message_ts,m.created_at,'-infinity'::timestamptz)";
const FIELDS="m.id,m.client_id,m.channel,m.direction,LEFT(m.subject,500) AS subject,LEFT(c.name,160) AS customer,LEFT(m.sender_email,254) AS sender,COALESCE(m.message_ts,m.created_at) AS event_at";
async function listInbox(pool,workspace,query){
    gate(pool,workspace);
    const {channel,search,before,limit}=parseQuery(query);
    const scope=[workspace.id,channel,search];
    const where='m.organization_id=$1 AND '+VISIBLE+' AND '+SEARCH;
    if(before!==null){
        const anchor=await pool.query('SELECT m.id FROM messages m'+JOIN+'WHERE '+where+' AND m.id=$4',[...scope,before]);
        if(!anchor.rows.length)throw new InboxError(400,'Invalid message cursor for current filter');
    }
    const {rows}=await pool.query(
        'SELECT '+FIELDS+',LEFT(m.raw_text,400) AS preview FROM messages m'+JOIN+'WHERE '+where+
        ' AND ($4::integer IS NULL OR ('+TIME+',m.id)<(SELECT COALESCE(a.message_ts,a.created_at,\'-infinity\'::timestamptz),a.id FROM messages a WHERE a.organization_id=$1 AND a.id=$4))'+
        ' ORDER BY '+TIME+' DESC,m.id DESC LIMIT $5',[...scope,before,limit+1]);
    const items=rows.slice(0,limit);
    return {items,next_before:rows.length>limit?items.at(-1).id:null};
}
async function readInboxMessage(pool,workspace,rawId){
    gate(pool,workspace);
    const id=positiveInt(rawId);
    if(!id)throw new InboxError(400,'Invalid message ID');
    const {rows}=await pool.query(
        'SELECT '+FIELDS+',LEFT(m.raw_text,20000) AS text,COALESCE(char_length(m.raw_text)>20000,false) AS text_truncated'+
        ' FROM messages m'+JOIN+'WHERE m.organization_id=$1 AND m.id=$2 AND '+VISIBLE,[workspace.id,id]);
    if(rows.length!==1)throw new InboxError(404,'Message not found');
    return rows[0];
}
function mountUnifiedInbox(app,pool){
    async function handle(req,res,read){
        res.set('Cache-Control','private, no-store');
        try{
            res.json(read?await readInboxMessage(pool,req.workspace,req.params.id):await listInbox(pool,req.workspace,req.query));
        }catch(err){
            if(err instanceof InboxError)return res.status(err.status).json({error:err.message});
            return res.status(503).json({error:'Unified inbox unavailable'});
        }
    }
    app.get('/api/inbox',(req,res)=>handle(req,res,false));
    app.get('/api/inbox/:id',(req,res)=>handle(req,res,true));
}
module.exports={parseQuery,listInbox,readInboxMessage,mountUnifiedInbox};
