'use strict';
const {hasTenantReadScope}=require('./tenantReadScope');
const {visibleText}=require('./actionSignals');
const WINDOW_DAYS=30;
const SCAN_LIMIT=500;
const DISPLAY_LIMIT=30;
const INBOUND=new Set(['inbound','incoming']);
const CATEGORIES=[
    {key:'quotation',label:'Quotation or pricing request',rule:'Explicit request for a quotation or pricing'},
    {key:'order',label:'Purchase interest',rule:'Explicit intent to order, buy or purchase'},
    {key:'evaluation',label:'Sample or demo request',rule:'Explicit request to evaluate a sample or demo'}
];
const OPPORTUNITIES_SQL=`
SELECT m.id,m.client_id,c.name AS client_name,m.channel,m.direction,m.subject,m.message_ts,
       left(m.raw_text,8000) AS raw_text
FROM messages m
JOIN clients c ON c.id=m.client_id AND c.organization_id=m.organization_id
WHERE m.organization_id=$1 AND m.message_ts >= $2 AND m.message_ts <= $3
 AND m.direction IN ('inbound','incoming') AND m.channel IN ('gmail','zoho','whatsapp')
 AND COALESCE(m.sender_email,'') !~* '(@g[.]us|@broadcast|@newsletter)$'
 AND m.raw_text IS NOT NULL
ORDER BY m.message_ts DESC,m.id DESC LIMIT $4`;

// Match explicit first-person intent or a direct recipient request, not
// keyword mentions in arbitrary sentences. Never infer amount, deal stage,
// or likelihood. This is intentionally a limited English-language rule set.
const intent=/^(?:i|we)\s+(?:would like|want|need|intend|plan)\s+to\s+(?:place\s+(?:an?\s+)?(?:purchase\s+)?order|purchase|buy|order)\b/i;
const request=/^(?:(?:please|kindly)\s+(?:send|share|provide|prepare|issue|arrange|schedule|email)|(?:can|could|would)\s+you\s+(?:please\s+)?(?:send|share|provide|prepare|issue|arrange|schedule|email)|(?:i|we)\s+(?:need|want|would like|request))\b/i;
const quote=/\b(?:quotation(?:s)?|quote(?:s)?|pricing|price\s+list|pro\s*forma\s+invoice)\b/i;
const demo=/\b(?:sample(?:s)?|demo(?:s|nstration)?|trial)\b/i;
const negated=/\b(?:not|no longer|cancel(?:led|ed)?|never|don't|don’t|do not|without)\b/i;

function extractOpportunity(row){
    if(!row || row.id==null || row.client_id==null || !INBOUND.has(row.direction) ||
       !['gmail','zoho','whatsapp'].includes(row.channel)) return null;
    for(const sentence of visibleText(row.raw_text).split(/\n+|(?<=[.!?])\s+/)){
        const evidence=sentence.trim().replace(/\s+/g,' ');
        if(!evidence || negated.test(evidence))continue;
        let category=null;
        if(intent.test(evidence))category='order';
        else if(request.test(evidence)&&quote.test(evidence))category='quotation';
        else if(request.test(evidence)&&demo.test(evidence))category='evaluation';
        if(!category)continue;
        const meta=CATEGORIES.find(c=>c.key===category);
        // Include the matching phrase itself, not a fabricated summary.
        // If a very long sentence would hide the target phrase, omit it.
        if(evidence.length>240)continue;
        return {
            sourceMessageId:String(row.id),clientId:String(row.client_id),
            clientName:row.client_name||null,channel:row.channel,subject:row.subject||null,
            timestamp:row.message_ts,category,rule:meta.rule,evidence,status:'review_request_signal'
        };
    }
    return null;
}

async function loadOpportunitySignals(pool,workspace,now=new Date()){
    if(!hasTenantReadScope(pool,workspace)){
        const e=new Error('Workspace administrator required');e.code='FORBIDDEN';throw e;
    }
    const asOf=new Date(now);
    if(!Number.isFinite(asOf.getTime()))throw new TypeError('Invalid time');
    const since=new Date(asOf.getTime()-WINDOW_DAYS*86_400_000);
    const {rows}=await pool.query(OPPORTUNITIES_SQL,[workspace.id,since,asOf,SCAN_LIMIT]);
    const matches=[];const seen=new Set();
    for(const row of rows){
        const signal=extractOpportunity(row);
        if(signal&&!seen.has(signal.sourceMessageId)){seen.add(signal.sourceMessageId);matches.push(signal);}
    }
    const byCategory=CATEGORIES.map(c=>({key:c.key,label:c.label,count:matches.filter(m=>m.category===c.key).length}));
    return {
        asOf:asOf.toISOString(),windowDays:WINDOW_DAYS,inboundScanned:rows.length,maxInboundScanned:SCAN_LIMIT,
        matchedMessages:matches.length,distinctCustomers:new Set(matches.map(m=>m.clientId)).size,
        byCategory,displayLimit:DISPLAY_LIMIT,signals:matches.slice(0,DISPLAY_LIMIT),
        limitations:[
            'Counts describe matched imported messages, not deals, leads, outstanding requests or revenue.',
            'Signals are English-language rules over available inbound Gmail and WhatsApp messages with linked customers. Review original context and later replies.',
            'Results scan at most the newest 500 inbound messages in the last 30 days and show up to 30 matches. Multiple messages can refer to the same request.'
        ]
    };
}
module.exports={extractOpportunity,loadOpportunitySignals,OPPORTUNITIES_SQL};
