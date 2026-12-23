'use strict';
const {allowedWorkspace,loadActionSignals}=require('../services/actionSignals');
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
})[char]);
const fmtTime = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0,16).replace('T',' ')+' UTC' : 'Unknown time';
function renderPage(data) {
    function cards(rows,followup) {
        if (!rows.length) return '<p class="empty">No signals found in the imported history for this review window.</p>';
        return rows.map(row=>`<article>
          <div class="row"><strong>${escapeHtml(row.clientName||'Unknown customer')}</strong><span class="tag">${escapeHtml(followup ? row.waitingDays+' days' : row.action)}</span></div>
          <p class="subject">${escapeHtml(row.subject||'(no subject)')}</p>
          <blockquote>${escapeHtml(row.evidence||'No message preview')}</blockquote>
          <footer>${escapeHtml(row.channel)} · Message #${escapeHtml(row.sourceMessageId)} · ${escapeHtml(fmtTime(row.timestamp))}</footer>
        </article>`).join('');
    }
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Business commitments & follow-ups</title>
    <style>*{box-sizing:border-box}body{font:15px/1.55 system-ui,sans-serif;margin:0;color:#26352c;background:#f5f4ef}main{max-width:1180px;margin:0 auto;padding:24px}header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}h1{font:normal 34px Georgia,serif;letter-spacing:-.03em;margin:12px 0}h2{font-size:20px;margin:0}p{margin:8px 0}.links{display:flex;gap:10px;flex-wrap:wrap}a{color:#23664d}a.button{padding:10px;border:1px solid #d5dbd3;border-radius:8px;text-decoration:none;background:#fff}section{min-width:0}.grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:24px}.note{padding:16px;border:1px solid #d5dbd3;border-radius:12px;background:white;margin-top:16px;color:#54665b}.muted,footer{color:#65746b;font-size:12px}article{background:#fff;border:1px solid #d5dbd3;border-radius:12px;padding:16px;margin:12px 0;overflow-wrap:anywhere}.row{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap}.tag{background:#e8efe6;color:#285b42;padding:3px 8px;border-radius:7px;font-size:12px;font-weight:600}.subject{font-size:13px}blockquote{margin:12px 0;padding:9px 12px;border-left:3px solid #9eaf9c;background:#f5f7f3;white-space:pre-wrap}footer{margin-top:10px}.empty{border:1px dashed #c1cbbf;padding:20px;border-radius:8px;color:#65746b}@media(max-width:760px){main{padding:16px}.grid{grid-template-columns:1fr}}</style>
    </head><body><main><header><div><a href="/">← Dashboard</a><h1>Commitments & follow-ups</h1><p>Review opportunities from imported business messages.</p></div><div class="links"><a class="button" href="/opportunities">Sales request signals</a><a class="button" href="/workflows">Workflow preview</a><a class="button" href="/commitments">Refresh signals</a></div></header>
    <div class="note"><strong>Review required.</strong> These are rule-based signals, not confirmed commitments or completion statuses. Data window: ${escapeHtml(data.lookbackDays)} days; scanned ${escapeHtml(data.outboundScanned)} recent outbound messages (max ${escapeHtml(data.maxOutboundScanned)}). Up to ${escapeHtml(data.maxResultsPerCategory)} results per list. Updated ${escapeHtml(fmtTime(data.asOf))}.</div>
    <div class="grid"><section><h2>Commitment candidates</h2><p class="muted">Possible promises from outbound Gmail, Zoho Mail and WhatsApp text. Verify source message.</p>${cards(data.commitments,false)}</section>
    <section><h2>Follow-up review</h2><p class="muted">Known Gmail threads whose latest imported message is inbound, at least ${escapeHtml(data.waitDays)} days old. A reply may exist elsewhere.</p>${cards(data.followups,true)}</section></div>
    </main></body></html>`;
}
function mountActionSignals(app,pool) {
    async function handle(req,res,html) {
        if(!allowedWorkspace(req.workspace)) return res.status(403).json({error:'Workspace administrator required'});
        try {
            const data=await loadActionSignals(pool,req.workspace);
            res.setHeader('Cache-Control','no-store');
            if(!html) return res.json(data);
            res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
            return res.type('html').send(renderPage(data));
        }catch(err){
            if(err.code==='FORBIDDEN')return res.status(403).json({error:'Workspace administrator required'});
            console.error('[action-signals] unavailable',err.code||'unknown');
            return res.status(503).json({error:'Could not load business signals'});
        }
    }
    app.get('/api/action-signals',(req,res)=>handle(req,res,false));
    app.get('/commitments',(req,res)=>handle(req,res,true));
}
module.exports={mountActionSignals,renderPage};
