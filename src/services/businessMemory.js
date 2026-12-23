'use strict';

const STOP = new Set('a an the to for of in on at from and or is are was were be have has had do does did it its this that with we us our me i you your what which who when where why how can could should would tell show give please about all any my business customer customers company latest recent list find'.split(' '));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_ROLES = new Set(['owner','admin']);
class MemoryInputError extends Error {}

function dateValue(value) {
    if (value == null || value === '') return null;
    if(typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new MemoryInputError('Use YYYY-MM-DD dates.');
    const d = new Date(value+'T00:00:00.000Z');
    if(!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10)!==value) throw new MemoryInputError('Invalid date.');
    return value;
}

function validateSearch(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new MemoryInputError('Invalid search.');
    const question = body.question;
    if(typeof question !== 'string' || !question.trim() || question.length>500) throw new MemoryInputError('Enter a question or keywords (1–500 characters).');
    const tokens = question.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
    const terms = [...new Set(tokens.filter(x=>!STOP.has(x)))].slice(0,10);
    const from = dateValue(body.from), to = dateValue(body.to);
    if(from&&to&&from>to) throw new MemoryInputError('Start date must not be after end date.');
    let customerId=null;
    if(body.customerId != null && body.customerId !== '') {
        customerId=Number(body.customerId);
        if(!Number.isSafeInteger(customerId)||customerId<=0||customerId>2147483647||
            !['number','string'].includes(typeof body.customerId)||
            (typeof body.customerId==='string'&&!/^\d+$/.test(body.customerId))) throw new MemoryInputError('Invalid customer.');
    }
    const channel=body.channel==null||body.channel===''?null:body.channel;
    if(channel!==null&&!['gmail','zoho','whatsapp'].includes(channel))throw new MemoryInputError('Invalid channel.');
    if (!terms.length && !customerId && !from && !to) throw new MemoryInputError('Enter specific keywords or a date range.');
    return {question:question.trim(),terms,from,to,customerId,channel};
}

// Tenant role + explicit organization filters are required together. Full corpus
// is eligible across dates; result count and exposed excerpts are strictly bounded.
const SEARCH_SQL = "SELECT m.id,m.client_id,m.channel,m.direction,m.message_ts,"+
    "LEFT(COALESCE(m.subject,''),300) AS subject,LEFT(COALESCE(c.name,''),160) AS customer,"+
    "LEFT(COALESCE(m.sender_email,''),254) AS sender,"+
    "SUBSTRING(COALESCE(m.raw_text,'') FROM GREATEST(1,COALESCE(r.first_match,1)-140) FOR 900) AS excerpt,"+
    "r.score FROM messages m LEFT JOIN clients c ON c.id=m.client_id AND c.organization_id=m.organization_id "+
    "CROSS JOIN LATERAL (SELECT COUNT(*) FILTER (WHERE strpos(LOWER(COALESCE(m.subject,'')||' '||COALESCE(m.raw_text,'')||' '||COALESCE(c.name,'')||' '||COALESCE(m.sender_email,'')),term)>0)::int AS score,"+
    "MIN(NULLIF(strpos(LOWER(COALESCE(m.raw_text,'')),term),0)) AS first_match FROM unnest($2::text[]) AS t(term)) r "+
    "WHERE m.organization_id=$1::uuid "+
    "AND ($3::date IS NULL OR m.message_ts >= ($3::date::timestamp AT TIME ZONE 'UTC')) "+
    "AND ($4::date IS NULL OR m.message_ts < (($4::date+1)::timestamp AT TIME ZONE 'UTC')) "+
    "AND ($5::integer IS NULL OR m.client_id=$5) "+
    "AND ($6::text IS NULL OR m.channel=$6) "+
    "AND (cardinality($2::text[])=0 OR r.score>0) "+
    "AND (m.channel<>'whatsapp' OR COALESCE(m.sender_email,'') NOT LIKE '%@g.us' AND COALESCE(m.sender_email,'') NOT LIKE '%@newsletter' AND COALESCE(m.sender_email,'') NOT LIKE '%status@broadcast%') "+
    "ORDER BY r.score DESC,m.message_ts DESC NULLS LAST,m.id DESC LIMIT 12";
const SOURCE_SQL = "SELECT m.id,m.channel,m.direction,m.message_ts,LEFT(COALESCE(m.subject,''),300) AS subject,"+
    "LEFT(COALESCE(m.sender_email,''),254) AS sender,LEFT(COALESCE(c.name,''),160) AS customer,"+
    "LEFT(COALESCE(m.raw_text,''),20000) AS text FROM messages m LEFT JOIN clients c "+
    "ON c.id=m.client_id AND c.organization_id=m.organization_id "+
    "WHERE m.organization_id=$1::uuid AND m.id=$2::integer "+
    "AND (m.channel<>'whatsapp' OR COALESCE(m.sender_email,'') NOT LIKE '%@g.us' AND COALESCE(m.sender_email,'') NOT LIKE '%@newsletter' AND COALESCE(m.sender_email,'') NOT LIKE '%status@broadcast%')";

function canRead(workspace, current) {
    return !!workspace && !!current && UUID.test(workspace.id||'') && workspace.id===current.id &&
        workspace.role===current.role && (workspace.legacy===true)===(current.legacy===true) && (workspace.legacy!==true||workspace.role==='owner') && ALLOWED_ROLES.has(workspace.role);
}

async function searchMemory(pool,workspace,body) {
    if(!canRead(workspace,pool.currentWorkspace())) throw new Error('Workspace context required');
    const input=validateSearch(body);
    const {rows}=await pool.query(SEARCH_SQL,[workspace.id,input.terms,input.from,input.to,input.customerId,input.channel]);
    return {
        mode:'evidence-only',question:input.question,terms:input.terms,filters:{from:input.from,to:input.to,customerId:input.customerId,channel:input.channel},
        note:'Ranked keyword matches only; no model-generated conclusions. Evidence may be incomplete.',
        sources:rows.map(row=>({citation:'M'+row.id,messageId:row.id,customerId:row.client_id,
            channel:row.channel,direction:row.direction,timestamp:row.message_ts,
            subject:row.subject,customer:row.customer,sender:row.sender,excerpt:row.excerpt,
            matchedTerms:row.score,sourceUrl:'/api/memory/sources/'+row.id}))
    };
}

module.exports={validateSearch,searchMemory,canRead,MemoryInputError,SEARCH_SQL,SOURCE_SQL};
