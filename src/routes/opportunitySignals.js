'use strict';
const {allowedWorkspace}=require('../services/actionSignals');
const {loadOpportunitySignals}=require('../services/opportunitySignals');
const esc=value=>String(value??'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[character]);
const dt=value=>Number.isFinite(Date.parse(value))?new Date(value).toISOString().slice(0,16).replace('T',' ')+' UTC':'Unknown time';
function renderOpportunityPage(data){
    const categories=new Map(data.byCategory.map(c=>[c.key,c.label]));
    const cards=data.signals.length?data.signals.map(signal=>{
        const customer='/customer.html?id='+encodeURIComponent(signal.clientId);
        return `<article><header class="row"><div><a class="customer" href="${esc(customer)}">${esc(signal.clientName||'Linked customer')}</a><p class="small">${esc(signal.channel)} · ${esc(dt(signal.timestamp))}</p></div><span class="tag">${esc(categories.get(signal.category)||'Request')}</span></header>
          <p><strong>${esc(signal.subject||'(no subject)')}</strong></p><blockquote>${esc(signal.evidence)}</blockquote>
          <footer>${esc(signal.rule)} · Source message #${esc(signal.sourceMessageId)}</footer></article>`;
    }).join(''):'<p class="empty">No explicit requests matched in the scanned history. This does not mean no sales opportunities exist.</p>';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sales request signals | Relationship Brain</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f5f4ef;color:#26392e;font:15px/1.5 system-ui,sans-serif}main{width:min(1050px,100%);padding:24px;margin:auto}h1{font:normal 34px Georgia,serif;margin:12px 0}h2{font-size:20px;margin-top:28px}p{margin:6px 0}a{color:#23664d}.row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.small,footer{font-size:12px;color:#66776a}.links{display:flex;flex-wrap:wrap;gap:12px}.button{background:#fff;padding:9px 13px;border:1px solid #d5dbd3;border-radius:8px;text-decoration:none}.metrics,.categories{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:18px}.metric,article,.note,.categories>div{border:1px solid #d5dbd3;background:#fff;padding:16px;border-radius:12px;overflow-wrap:anywhere}.metric strong{font-size:30px;display:block;letter-spacing:-.02em}.metric span{color:#56695c}.categories strong{display:block;font-size:22px}.note{margin-top:18px;color:#54665b}.customer{font-weight:700}.tag{background:#e4eee4;border:1px solid #d8e5d8;color:#285b42;padding:5px 9px;font-size:12px;border-radius:7px}article{margin:12px 0}blockquote{margin:10px 0;background:#f5f7f3;border-left:3px solid #9aaf97;padding:14px;white-space:pre-wrap}.empty{border:1px dashed #bdc9bd;border-radius:8px;padding:20px;color:#66776a}@media(max-width:720px){main{padding:16px}.metrics,.categories{grid-template-columns:1fr}.row{align-items:flex-start}}</style>
</head><body><main><header class="row"><div><a href="/">← Dashboard</a><h1>Sales request signals</h1><p>Review explicit customer requests in imported communications.</p></div><nav class="links"><a class="button" href="/commitments">Commitments &amp; follow-ups</a><a class="button" href="/opportunities">Refresh</a></nav></header>
<div class="metrics"><div class="metric"><strong>${esc(data.matchedMessages)}</strong><span>Matched messages</span></div><div class="metric"><strong>${esc(data.distinctCustomers)}</strong><span>Linked customers in matches</span></div><div class="metric"><strong>${esc(data.inboundScanned)}</strong><span>Inbound messages scanned</span></div></div>
<div class="categories">${data.byCategory.map(c=>`<div><strong>${esc(c.count)}</strong>${esc(c.label)}</div>`).join('')}</div>
<div class="note"><strong>Evidence, not sales predictions.</strong><ul>${data.limitations.map(s=>`<li>${esc(s)}</li>`).join('')}</ul><p class="small">Updated ${esc(dt(data.asOf))}.</p></div>
<h2>Recent matching messages (${esc(data.signals.length)} shown)</h2>${cards}</main></body></html>`;
}
function mountOpportunitySignals(app,pool){
    async function handle(req,res,html){
        if(!allowedWorkspace(req.workspace))return res.status(403).json({error:'Workspace administrator required'});
        try{
            const data=await loadOpportunitySignals(pool,req.workspace);
            res.setHeader('Cache-Control','no-store');
            if(!html)return res.json(data);
            res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
            return res.type('html').send(renderOpportunityPage(data));
        }catch(err){
            if(err.code==='FORBIDDEN')return res.status(403).json({error:'Workspace administrator required'});
            console.error('[sales-signals] unavailable',err.code||'unknown');
            return res.status(503).json({error:'Could not load sales request signals'});
        }
    }
    app.get('/api/opportunity-signals',(req,res)=>handle(req,res,false));
    app.get('/opportunities',(req,res)=>handle(req,res,true));
}
module.exports={mountOpportunitySignals,renderOpportunityPage};
