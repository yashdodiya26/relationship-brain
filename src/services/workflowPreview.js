'use strict';
const {hasTenantReadScope}=require('./tenantReadScope');
const {loadActionSignals}=require('./actionSignals');
const {loadOpportunitySignals}=require('./opportunitySignals');

const RULES=[
    {id:'followup_review',name:'Review a possible unanswered thread',condition:'Known Gmail thread: latest imported message is inbound and at least three days old.',action:'Check for a later reply or an offline response. If still needed, prepare a human-reviewed follow-up.'},
    {id:'commitment_review',name:'Review a possible commitment',condition:'Recent outbound message contains an explicit first-person promise plus an action.',action:'Verify the original promise, confirm completion and due date, and decide whether an internal task is needed.'},
    {id:'sales_review',name:'Review a purchase enquiry',condition:'Inbound message contains an explicit quotation, purchasing, sample or demonstration request.',action:'Check existing replies and customer context. Decide whether to draft a response or assign a sales task.'}
];
const MAX_PER_RULE=30;

// A preview derived only from existing bounded read-only signal loaders. One
// notification per source message, multiple matched rules grouped together.
// No execution, approval record, assignment, scheduling, or message sending.
function buildWorkflowPreview(actions,opportunities,asOf){
    const batches=[
        [RULES[0],actions.followups],
        [RULES[1],actions.commitments],
        [RULES[2],opportunities.signals]
    ];
    const byMessage=new Map(),ruleCounts={};
    for(const [rule,rows] of batches){
        ruleCounts[rule.id]=0;
        const seen=new Set();
        for(const row of rows.slice(0,MAX_PER_RULE)){
            if(row.sourceMessageId==null)continue;
            const key=String(row.sourceMessageId);
            if(seen.has(key))continue;
            seen.add(key);
            ruleCounts[rule.id]++;
            const match={
                ruleId:rule.id,name:rule.name,condition:rule.condition,proposedAction:rule.action,
                evidence:String(row.evidence||'').slice(0,240)
            };
            if(!byMessage.has(key)){
                byMessage.set(key,{
                    sourceMessageId:key,clientId:row.clientId==null?null:String(row.clientId),clientName:row.clientName||null,
                    channel:row.channel,subject:row.subject||null,timestamp:row.timestamp,matches:[],
                    state:'review_suggestion'
                });
            }
            byMessage.get(key).matches.push(match);
        }
    }
    const notifications=[...byMessage.values()].sort((a,b)=>(Date.parse(b.timestamp)||0)-(Date.parse(a.timestamp)||0)||a.sourceMessageId.localeCompare(b.sourceMessageId));
    return {
        mode:'read_only_preview',asOf:asOf.toISOString(),
        uniqueSourceMessages:notifications.length,ruleMatches:Object.values(ruleCounts).reduce((sum,n)=>sum+n,0),
        rules:RULES.map(r=>({...r,previewCount:ruleCounts[r.id]})),notifications,
        limits:{
            maxPerRule:MAX_PER_RULE,actionWindowDays:actions.lookbackDays,salesWindowDays:opportunities.windowDays,
            outboundScanned:actions.outboundScanned,inboundScanned:opportunities.inboundScanned
        },
        limitations:[
            'Read-only preview from already imported data. No workflow is running; no actions, approvals, notifications or sends are persisted.',
            'Rule matches are suggestions, not verified outstanding requests, deadlines or deal status. An external or later reply can supersede a signal.',
            'Only the first 30 surfaced source messages per existing rule are shown. More history or matches may exist.'
        ]
    };
}

async function loadWorkflowPreview(pool,workspace,now=new Date()){
    if(!hasTenantReadScope(pool,workspace)){
        const e=new Error('Workspace administrator required');e.code='FORBIDDEN';throw e;
    }
    const asOf=new Date(now);
    if(!Number.isFinite(asOf.getTime()))throw new TypeError('Invalid time');
    const [actions,opportunities]=await Promise.all([
        loadActionSignals(pool,workspace,asOf),loadOpportunitySignals(pool,workspace,asOf)
    ]);
    return buildWorkflowPreview(actions,opportunities,asOf);
}
module.exports={buildWorkflowPreview,loadWorkflowPreview};
