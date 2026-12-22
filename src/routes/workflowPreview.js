'use strict';
const {allowedWorkspace}=require('../services/actionSignals');
const {loadWorkflowPreview}=require('../services/workflowPreview');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const time=v=>Number.isFinite(Date.parse(v))?new Date(v).toISOString().slice(0,16).replace('T',' ')+' UTC':'Unknown time';
function renderWorkflowPage(data){
    const rules=data.rules.map(rule=>`<article class="rule"><div class="rulehead"><h3>${esc(rule.name)}</h3><strong>${esc(rule.previewCount)} matches</strong></div><div class="step"><span>When</span><p>${esc(rule.condition)}</p></div><div class="step"><span>Propose</span><p>${esc(rule.action)}</p></div><div class="step"><span>Approval</span><p>Human reviews before any action. No execution in this preview.</p></div></article>`).join('');
    const queue=data.notifications.length?data.notifications.map(item=>{
        const customer=item.clientId==null?'':`<a href="/customer.html?id=${esc(encodeURIComponent(item.clientId))}">Open Customer 360</a>`;
        return `<article class="notification"><header><div><h3>${esc(item.clientName||'Unknown customer')}</h3><p class="muted">${esc(item.channel)} · ${esc(item.subject||'(no subject)')} · ${esc(time(item.timestamp))} · Source message #${esc(item.sourceMessageId)}</p></div><span class="badge">Review suggestion</span></header>${item.matches.map(match=>`<div class="match"><strong>${esc(match.name)}</strong><blockquote>${esc(match.evidence||'No message preview')}</blockquote><p>${esc(match.proposedAction)}</p></div>`).join('')}<footer>${customer}</footer></article>`;
    }).join(''):'<p class="empty">No matching source messages in the bounded preview. This does not indicate that all work is complete.</p>';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Workflow review preview | Relationship Brain</title>
<style>*{box-sizing:border-box}body{font:15px/1.5 system-ui,sans-serif;color:#273b2f;background:#f5f4ef;margin:0}main{max-width:1160px;margin:0 auto;padding:24px}h1{font:normal 34px Georgia,serif;margin:10px 0}h2{font-size:21px;margin-top:28px}h3{font-size:16px;margin:0}p{margin:6px 0}a{color:#23664d}header{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.links{display:flex;gap:10px;flex-wrap:wrap}.button{padding:9px 12px;background:#fff;border:1px solid #d4ded4;border-radius:8px;text-decoration:none}.note,.rule,.notification,.metric{background:white;border:1px solid #d5ded3;padding:16px;border-radius:12px;overflow-wrap:anywhere}.note{margin:18px 0;color:#52685b}.metrics,.rules{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:18px 0}.metric strong{font-size:29px;display:block}.metric span{color:#617568}.rulehead{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}.rulehead strong{font-size:12px;color:#23664d}.step{padding:10px 0;border-top:1px solid #e0e7df}.step:first-of-type{margin-top:9px}.step span{display:block;font-size:11px;font-weight:700;text-transform:uppercase;color:#63776a}.badge{font-size:12px;border:1px solid #cbded0;background:#e9f0e7;padding:5px 8px;border-radius:7px;color:#285b41}.notification{margin:12px 0}.match{border-top:1px solid #e0e7df;margin-top:12px;padding-top:12px}.muted,footer{color:#64756a;font-size:12px}blockquote{border-left:3px solid #9aae9c;background:#f6f8f4;margin:9px 0;padding:11px;white-space:pre-wrap}footer{margin-top:12px}.empty{padding:20px;border:1px dashed #c3d0c3;border-radius:10px;color:#607367}@media(max-width:760px){main{padding:15px}.metrics,.rules{grid-template-columns:1fr}}</style></head>
<body><main><header><div><a href="/">← Dashboard</a><h1>Workflow review preview</h1><p>Preview evidence-based business rules and human-reviewed next steps.</p></div><nav class="links"><a class="button" href="/workflows">Refresh preview</a><a class="button" href="/commitments">Commitments</a><a class="button" href="/opportunities">Sales signals</a></nav></header>
<div class="note"><strong>Read-only preview — no automation is running.</strong><p>Nothing is sent, scheduled, assigned or approved by this page. Review source evidence before taking any action.</p></div>
<div class="metrics"><div class="metric"><strong>${esc(data.rules.length)}</strong><span>Workflow rules previewed</span></div><div class="metric"><strong>${esc(data.uniqueSourceMessages)}</strong><span>Distinct source messages shown</span></div><div class="metric"><strong>${esc(data.ruleMatches)}</strong><span>Rule matches shown</span></div></div>
<h2>How each rule works</h2><div class="rules">${rules}</div>
<div class="note"><ul>${data.limitations.map(l=>`<li>${esc(l)}</li>`).join('')}</ul><p class="muted">Signal history windows: ${esc(data.limits.actionWindowDays)} days for action signals, ${esc(data.limits.salesWindowDays)} days for sales signals. Updated ${esc(time(data.asOf))}.</p></div>
<h2>Review suggestions</h2>${queue}</main></body></html>`;
}
function mountWorkflowPreview(app,pool){
    async function handler(req,res,html){
        if(!allowedWorkspace(req.workspace))return res.status(403).json({error:'Workspace administrator required'});
        try{
            const data=await loadWorkflowPreview(pool,req.workspace);
            res.setHeader('Cache-Control','no-store');
            if(!html)return res.json(data);
            res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
            return res.type('html').send(renderWorkflowPage(data));
        }catch(err){
            if(err.code==='FORBIDDEN')return res.status(403).json({error:'Workspace administrator required'});
            console.warn('[workflow-preview] unavailable',err.code||'unknown');
            return res.status(503).json({error:'Could not load workflow preview'});
        }
    }
    app.get('/api/workflow-preview',(req,res)=>handler(req,res,false));
    app.get('/workflows',(req,res)=>handler(req,res,true));
}
module.exports={mountWorkflowPreview,renderWorkflowPage};
