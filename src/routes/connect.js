// One-click "Connect Gmail" flow:  /connect  ->  Google consent  ->  /oauth2callback  ->  encrypted token saved.
const express = require('express');
const crypto = require('crypto');
const { google } = require('googleapis');
const pool = require('../db/pool');
const { encrypt, decrypt } = require('../security/crypto');
const { sign, safeEqual, parseCookies, cookieString, auditSecurityEvent } = require('../security/auth');
const {consumeZohoMcpResult,availableZohoMcpRegions,availableZohoMcpPersistenceRegions,listZohoMcpGrants}=require('./zoho-mcp');
const {encodeDiagnostic,decodeDiagnostic}=require('../zoho/mcpDiagnostic');

// Least privilege: read-only mail access. (No send, no modify, no calendar.)
const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
const STATE_COOKIE = 'rb_oauth_state';
const STATE_TTL_MS = 10 * 60 * 1000;

const MESSAGES = {
    ok: 'Gmail connected successfully. Your mailbox is ready to sync.',
    denied: 'Google access was not approved. Connect Gmail again when you are ready.',
    norefresh: 'Google did not provide ongoing access. Reconnect Gmail and approve read-only access.',
    state: 'The connection session expired or could not be verified. Start again.',
    error: 'Gmail could not be connected. Please try again.',
    removed: 'The Gmail mailbox was disconnected. Its imported emails are hidden from your dashboard.',
};

const REGION_LABELS=Object.freeze({IN:'India',US:'United States'});
function renderZohoImportDiagnostic(report){
    const safe=decodeDiagnostic(encodeDiagnostic(report));
    if(!safe)return '';
    if(safe.state==='PROGRESSIVE_REVIEW_REQUIRED'){
        const product=safe.productReview?{
            mail_found:`<p>Mail product service name confirmed: <strong>${esc(safe.productReview.serviceName)}</strong>. Specific read tools still need review.</p>`,
            not_confirmed:'<p>Product listing returned no unambiguous recognized Mail service name.</p>',
            schema_unverified:'<p>Product listing requires schema review before the first metadata call.</p>',
            unavailable:'<p>Product metadata listing was unavailable. No mailbox calls were attempted.</p>'
        }[safe.productReview.state]:'';
        const mail=safe.productReview?.mailReview;
        const stage=mail?{
            features_unverified:'Feature wrapper arguments still need review.',
            tools_unverified:'Tool-list wrapper arguments still need review.',
            tools_incomplete:'Not all required read tools were returned by the reviewed metadata request.',
            schemas_unverified:'Specific read schemas still need verification.',
            schemas_discovered:'All five documented read tool schemas discovered. Response contracts and import are not yet verified.',
            metadata_error:'A metadata-only request was unavailable; no mailbox operation was attempted.'
        }[mail.stage]:'';
        const listing=mail?`<p>${esc(stage)}${mail.tools.length?' Read names found: '+mail.tools.map(esc).join(', ')+'.':''}</p>`:'';
        const rows=mail?.schemas?.length?`<details open><summary>Mail read-tool schema review</summary><ul>${mail.schemas.map(([name,hash,fields,hidden])=>`<li><strong>${esc(name)}</strong><br>${fields.map(([key,type,required])=>esc(key)+' ('+esc(type)+(required?', required':', optional')+')').join(', ')||'No recognized top-level fields'}${hidden?'; '+hidden+' other field(s) withheld.':''}<br><code style="overflow-wrap:anywhere">Schema SHA-256: ${esc(hash)}</code></li>`).join('')}</ul></details>`:'';
        const entries=safe.wrappers.map(([name,hash,fields,hidden])=>{
            const structure=fields.length?fields.map(([key,type,required])=>esc(key)+' ('+esc(type)+(required?', required':', optional')+')').join(', '):'No recognized top-level fields';
            return `<li><strong>${esc(name)}</strong><br>${structure}${hidden?`; ${hidden} other field(s) withheld.`:''}<br>${hash?`<code style="overflow-wrap:anywhere">Schema SHA-256: ${esc(hash)}</code>`:'Schema unavailable'}</li>`;
        }).join('');
        return `<div class="notice warning" role="status"><strong>Zoho email import: not enabled</strong><p>Progressive Zoho MCP wrapper tools detected. The connector must discover the Mail product and review the specific read-only tool contracts before any email import is safe.</p>${product}${listing}${rows}<details open><summary>Progressive wrapper schema review</summary><ul>${entries}</ul></details><p>Only tool metadata was checked. No mailbox calls were made.</p></div>`;
    }
    const explanation={
        INVALID_DISCOVERY:'The provider metadata could not be validated.',
        MISSING_READ_TOOLS:'The required read tool names were not all found. The provider contract still needs review.',
        UNVERIFIED_SCHEMAS:'The read tool names were found, but their schemas could not be verified.',
        REVIEW_REQUIRED:'All required documented read tool names and schemas were discovered. Engineering review of the contract and response fixtures is still required.',
        CONTRACT_MATCHED:'The tool metadata matches the reviewed contract. Mailbox identity and import implementation still need verification.'
    }[safe.state];
    const missing=safe.missing.length?`<p>Expected read tools not confirmed: ${safe.missing.map(esc).join(', ')}.</p>`:'';
    const fingerprints=Object.entries(safe.schemaFingerprints).map(([name,hash])=>`<li><strong>${esc(name)}</strong>: <code style="overflow-wrap:anywhere">${esc(hash)}</code></li>`).join('');
    return `<div class="notice warning" role="status"><strong>Zoho email import: not enabled</strong><p>${explanation}</p>${missing}${fingerprints?`<details><summary>Read tool schema fingerprints for engineering review</summary><ul>${fingerprints}</ul></details>`:''}<p>Only tool metadata was checked. No mailbox calls were made.</p></div>`;
}
function renderZohoMcpResult(result){
    if(!result)return '';
    const region=Object.hasOwn(REGION_LABELS,result.dc)?REGION_LABELS[result.dc]:null;
    if(result.status==='verified'&&region){
        const count=Number.isSafeInteger(result.toolCount)&&result.toolCount>=0?result.toolCount:null;
        const detail=count===null?'':` Discovered ${count} available MCP tool${count===1?'':'s'}.`;
        return `<div class="notice success" role="status"><strong>Zoho Mail MCP consent verified · ${region}</strong><p>Capability discovery completed.${detail} No mailbox content was imported and no persistent connection was saved.</p></div>${renderZohoImportDiagnostic(result.diagnostic)}`;
    }
    if(result.status==='saved'&&region){
        return `<div class="notice success" role="status"><strong>Ongoing authorization saved · ${region}</strong><p>Token refresh verified. Mailbox identity, email import and automatic sync are not enabled yet.</p></div>${renderZohoImportDiagnostic(result.diagnostic)}`;
    }
    if(result.status==='reviewed'&&region){
        return `<div class="notice success" role="status"><strong>Saved Zoho authorization reviewed · ${region}</strong><p>Token refresh and metadata discovery completed. No mailbox content was imported.</p></div>${renderZohoImportDiagnostic(result.diagnostic)}`;
    }
    if(result.status==='imported'&&region)return `<div class="notice success" role="status"><strong>Zoho Inbox read completed · ${region}</strong><p>New messages imported: ${Number.isSafeInteger(result.toolCount)?result.toolCount:0}. Open Zoho Mail in the dashboard; existing messages are not duplicated.</p></div>`;
    const messages={import_error:'The read-only Inbox import could not be completed. No successful import is claimed.',review_error:'Saved access could not be reviewed. Retry or remove stored access and reconnect if necessary.',unavailable:'Ongoing authorization could not be verified or saved. No new authorization was stored.',denied:'Consent was not approved.',state:'The secure consent session expired or could not be verified.',error:'Zoho Mail MCP verification could not be completed.'};
    const message=Object.hasOwn(messages,result.status)?messages[result.status]:null;
    return message?`<div class="notice warning" role="status"><strong>Zoho Mail MCP${region?' · '+region:''}</strong><p>${message} Start again when ready.</p></div>`:'';
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function baseUrl() {
    const url = process.env.PUBLIC_BASE_URL;
    if (!url) throw new Error('PUBLIC_BASE_URL is not set (e.g. https://app.yourdomain.com).');
    return url.replace(/\/$/, '');
}

function oauthClient() {
    return new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, `${baseUrl()}/oauth2callback`);
}

function createConnectRouter() {
    const router = express.Router();

    router.get('/connect', async (req, res) => {
        res.setHeader('Cache-Control','private, no-store');
        let mcpResult=null;
        try{mcpResult=await consumeZohoMcpResult(req,res,pool);}catch(_){/* No signed result; never infer consent from the URL. */}
        const regions=availableZohoMcpRegions(process.env).filter(dc=>Object.hasOwn(REGION_LABELS,dc));
        const mcpNotice=renderZohoMcpResult(mcpResult);
        const mcpActions=regions.map(dc=>`<form method="post" action="/connect/zoho-mcp"><button class="button primary" type="submit" name="dc" value="${dc}">Connect Zoho Mail · ${REGION_LABELS[dc]} <span aria-hidden="true">→</span></button></form>`).join('');
        const persistenceRegions=(availableZohoMcpPersistenceRegions?.(process.env)||[]).filter(dc=>Object.hasOwn(REGION_LABELS,dc));
        let grants=[], grantsAvailable=true;
        if(persistenceRegions.length){
            try{grants=await listZohoMcpGrants(req,pool,process.env);}catch(_){grantsAvailable=false;}
        }
        const authorized=new Set(grants.filter(g=>g.status==='authorized'&&persistenceRegions.includes(g.region)).map(g=>g.region));
        const persistentActions=persistenceRegions.map(dc=>authorized.has(dc)?
            `<article class="mcp-grant"><div><strong>${REGION_LABELS[dc]}</strong><span>Ongoing authorization saved · Manual import available for India</span></div><form method="post" action="/connect/zoho-mcp/review"><button class="button small" type="submit" name="dc" value="${dc}">Review saved Zoho authorization</button></form>${dc==='IN'?'<form method="post" action="/connect/zoho-mcp/import"><button class="button primary" type="submit" name="dc" value="IN">Import latest Zoho Inbox emails</button></form>':''}<form method="post" action="/connect/zoho-mcp/disconnect"><button class="button small" type="submit" name="dc" value="${dc}">Remove stored access</button></form></article>`:
            `<form class="mcp-grant-form" method="post" action="/connect/zoho-mcp/persist"><label><input type="checkbox" name="consent" value="yes" required> Allow Relationship Brain to securely retain ongoing Zoho authorization. This does not enable mailbox import yet.</label><button class="button primary" type="submit" name="dc" value="${dc}">Authorize ongoing access · ${REGION_LABELS[dc]}</button></form>`).join('');
        const persistencePanel=!persistenceRegions.length?'':`<div class="mcp-persistence"><h3>Ongoing authorization</h3><p class="mcp-copy">Zoho may grant broader access than reading email. The saved authorization permits a separately triggered bounded read-only Inbox import in India. No sending, deletion, marking read, or background sync is enabled. Removing it here stops local access; revoke access in Zoho as well.</p>${grantsAvailable?persistentActions:'<div class="notice warning" role="alert">Saved authorization status could not be loaded. Try refreshing the page.</div>'}</div>`;
        let rows;
        try {
            ({ rows } = await pool.query(
                `SELECT id, email, status, last_sync_at FROM email_accounts WHERE provider = 'gmail' ORDER BY id`
            ));
        } catch (err) {
            console.error('[connect] list failed:', err.message);
            rows = null;
        }
        const accounts = rows || [];
        const active = accounts.filter(a => a.status === 'active').length;
        const attention = accounts.length - active;
        const messageKey = typeof req.query.m === 'string' && Object.hasOwn(MESSAGES, req.query.m) ? req.query.m : '';
        const note = !rows ? '<div class="notice warning" role="alert">Mailbox settings could not be loaded. Refresh the page to try again.</div>' :
            messageKey ? `<div class="notice ${['ok', 'removed'].includes(messageKey) ? 'success' : 'warning'}" role="status">${esc(MESSAGES[messageKey])}</div>` : '';
        const dateLabel = value => {
            if (!value || !Number.isFinite(Date.parse(value))) return 'Not synced yet';
            return new Date(value).toLocaleString('en-IN', {timeZone:'Asia/Kolkata', day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}) + ' IST';
        };
        const gmailIcon = '<span class="gmail-icon" aria-hidden="true">M</span>';
        const list = !rows ? '<div class="empty">Account list unavailable.</div>' : accounts.length ?
            accounts.map(a => `<article class="account-row">
                <div class="account-identity"><span class="mail-avatar" aria-hidden="true">@</span><div class="account-text"><strong>${esc(a.email)}</strong><span>Gmail mailbox</span></div></div>
                <div class="account-status"><span class="status ${a.status === 'active' ? 'connected' : 'needs-attention'}"><span></span>${a.status === 'active' ? 'Connected' : 'Reconnect needed'}</span></div>
                <div class="sync-date"><span class="mobile-label">Last sync</span>${esc(dateLabel(a.last_sync_at))}</div>
                <div class="account-actions">${a.status !== 'active' ? '<a class="button small" href="/connect/google">Reconnect</a>' : ''}
                <details class="account-menu"><summary class="button small">Manage <span aria-hidden="true">⌄</span></summary><div class="menu-body"><a class="menu-link" href="/connect/google">Reconnect with Google</a>
                <form method="post" action="/connect/disconnect/${Number(a.id)}" onsubmit="return confirm('Disconnect this Gmail mailbox? Its imported emails will be hidden and new mail will stop syncing. Your original emails remain in Gmail.');"><button class="menu-link danger" type="submit">Disconnect mailbox</button></form></div></details></div>
            </article>`).join('') : '<div class="empty"><strong>No connected mailboxes</strong><p>Connect your first Gmail account to import email conversations.</p><a class="button primary" href="/connect/google">Connect Gmail</a></div>';
        const role = String(req.workspace?.role || 'admin');
        res.status(rows ? 200 : 500).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Integration Settings | Relationship Brain</title><style>
:root{color-scheme:light;--bg:#f5f4ef;--surface:#fff;--edge:#e0e3da;--ink:#202d26;--muted:#66736b;--accent:#23664d}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-size:14px;min-height:100vh}
a,button,summary{font:inherit}a{color:inherit;text-decoration:none}button{cursor:pointer}a:focus-visible,button:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.shell{display:flex;min-height:100vh}.sidebar{width:252px;flex-shrink:0;background:white;border-right:1px solid var(--edge);display:flex;flex-direction:column;padding:25px 14px;position:sticky;top:0;height:100vh}.brand{display:flex;align-items:center;gap:10px;margin:0 2px 30px}.logo{width:37px;height:37px;display:grid;place-items:center;color:white;background:#1d5942;border-radius:12px;font-weight:800;font-size:17px;flex-shrink:0}.brand strong{display:block;font-size:15px;letter-spacing:-.035em;color:#233c30}.brand small{display:block;font-size:10px;color:var(--muted);margin-top:3px}.side-label{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:#78847b;padding:12px 10px}.side-link{display:flex;align-items:center;gap:10px;padding:12px;border-radius:9px;font-size:13px;color:#536159;margin:2px 0}.side-link:hover{background:#f1f4ed}.side-link.active{background:#e5efe6;color:#1c523b;font-weight:650}.side-bottom{margin-top:auto;padding-top:15px;border-top:1px solid var(--edge);font-size:11px;color:#65736a}.workspace{display:block;overflow-wrap:anywhere;font-weight:650;color:#34493b;margin-top:6px}
.main{flex:1;min-width:0}.topbar{height:70px;background:white;border-bottom:1px solid var(--edge);padding:0 30px;display:flex;align-items:center;justify-content:space-between;gap:14px}.crumb{font-size:11px;color:#6f7b70;margin-bottom:3px}.top-title{font-size:16px;font-weight:650;color:#273a2e}.role{display:flex;align-items:center;gap:9px;font-size:12px;font-weight:650;text-transform:capitalize}.role-icon{border:1px solid #d8e3d7;border-radius:10px;background:#e7eee5;color:#285b42;display:grid;place-items:center;width:34px;height:34px}
.content{max-width:1260px;margin:0 auto;padding:36px clamp(16px,3vw,44px) 48px}.page-heading{display:flex;align-items:end;justify-content:space-between;gap:20px;margin-bottom:27px}h1,h2,p{margin:0}h1{font-family:Georgia,"Times New Roman",serif;font-size:38px;font-weight:500;letter-spacing:-.045em;line-height:1.1;color:#18392a}h2{font-size:16px;color:#243c2f;font-weight:650}.sub{font-size:13px;color:var(--muted);line-height:1.55;margin-top:8px}.button{display:inline-flex;justify-content:center;align-items:center;gap:8px;padding:10px 14px;border:1px solid #d9e0d6;color:#2c5540;background:#fff;border-radius:8px;font-size:12px;font-weight:650;white-space:nowrap}.button:hover{background:#edf2e9;border-color:#a9bbab}.button.primary{background:var(--accent);border-color:var(--accent);color:white}.button.primary:hover{background:#184d38}.button.small{padding:8px 10px;font-size:11px}.notice{padding:13px 15px;border:1px solid #d1e0d2;background:#edf5ed;color:#275b3e;border-radius:10px;margin:0 0 18px;font-size:13px;line-height:1.45}.notice.warning{background:#fff7e7;border-color:#e6d8b9;color:#785b23}
.grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,.55fr);gap:18px;align-items:start;margin-bottom:20px}.card{background:white;border:1px solid var(--edge);border-radius:12px;box-shadow:0 2px 3px #26372605;padding:22px;min-width:0}.provider-heading{display:flex;align-items:center;gap:15px;margin-bottom:18px}.gmail-icon{display:grid;place-items:center;width:52px;height:52px;border:1px solid #e3e7de;border-radius:13px;font-size:27px;font-weight:800;color:#b54338;background:#fff;flex-shrink:0}.provider-heading h2{font-size:19px;letter-spacing:-.025em}.provider-label{font-size:12px;color:#65736a;margin-top:4px}.provider-copy{font-size:13px;line-height:1.65;color:#54685b;margin:0 0 22px}.provider-bottom{border-top:1px solid #e6eae3;padding-top:16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.provider-bottom span{font-size:11px;line-height:1.5;color:var(--muted)}.status-grid{display:grid;gap:18px;margin-top:18px}.status-line{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:14px;border-bottom:1px solid #edf0ea}.status-line:last-child{border-bottom:0;padding-bottom:0}.status-line span{font-size:12px;color:#65736a}.status-line strong{font-size:26px;font-weight:650;color:#214a34;letter-spacing:-.04em}.status-line:last-child strong{color:#8f641e}
.accounts{padding:0}.card-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:20px 22px}.account-count{font-size:12px;color:var(--muted)}.account-table-head,.account-row{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(125px,.7fr) minmax(135px,.9fr) minmax(100px,auto);gap:14px;align-items:center;padding:15px 22px}.account-table-head{background:#f7f8f4;border-top:1px solid var(--edge);font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:#718074;font-weight:700}.account-row{border-top:1px solid #edf0ea;min-height:87px}.account-identity{display:flex;gap:11px;min-width:0;align-items:center}.mail-avatar{display:grid;place-items:center;width:37px;height:37px;border-radius:10px;background:#e5efe6;color:#23664d;font-size:17px;font-weight:650;flex-shrink:0}.account-text{min-width:0}.account-text strong{display:block;font-size:13px;overflow-wrap:anywhere}.account-text span{display:block;margin-top:5px;font-size:11px;color:#77847b}.status{display:inline-flex;gap:6px;align-items:center;padding:6px 8px;border-radius:6px;font-size:10px;font-weight:650;white-space:nowrap}.status span{width:6px;height:6px;border-radius:50%;background:currentColor}.status.connected{background:#e4f1e7;color:#24694c}.status.needs-attention{background:#fff0d9;color:#80591e}.sync-date{font-size:11px;color:#53685b;line-height:1.5}.account-actions{display:flex;gap:6px;justify-content:flex-end;align-items:center;flex-wrap:wrap}.account-menu{position:relative}.account-menu summary{list-style:none;cursor:pointer}.account-menu summary::-webkit-details-marker{display:none}.menu-body{position:absolute;right:0;top:calc(100% + 6px);z-index:5;min-width:185px;padding:5px;background:#fff;border:1px solid #d6dfd4;border-radius:9px;box-shadow:0 6px 24px #1a30241c}.menu-link{display:block;width:100%;padding:10px;border:0;border-radius:5px;background:none;text-align:left;font-size:12px;color:#335c43;cursor:pointer;white-space:nowrap}.menu-link:hover{background:#edf2e9}.menu-link.danger{color:#a63c33}.menu-link.danger:hover{background:#fcefea}.mobile-label{display:none}.empty{padding:30px 20px;text-align:center;color:var(--muted);border-top:1px solid var(--edge)}.empty strong{color:#2e4838;display:block;margin-bottom:6px}.empty p{font-size:12px;margin-bottom:16px}
.provider-stack{display:flex;flex-direction:column;gap:18px}.zoho-icon{display:grid;place-items:center;width:52px;height:52px;border:1px solid #e3e7de;border-radius:13px;font-size:27px;font-weight:800;color:#245eae;background:#fff;flex-shrink:0}.mcp-copy{font-size:12px;line-height:1.6;color:#54685b;margin:0 0 15px}.mcp-actions{display:flex;flex-wrap:wrap;gap:8px}.mcp-persistence{border-top:1px solid #e6eae3;margin-top:20px;padding-top:16px}.mcp-persistence h3{font-size:14px;margin:0 0 8px;color:#243c2f}.mcp-grant,.mcp-grant-form{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-top:12px;padding:12px;background:#f7f8f4;border:1px solid #e0e3da;border-radius:8px}.mcp-grant strong,.mcp-grant span{display:block}.mcp-grant span,.mcp-grant-form label{font-size:12px;line-height:1.5;color:#53685b}.mcp-grant-form label{max-width:360px}.mcp-grant-form input{accent-color:#23664d}.mcp-actions .button{white-space:normal;text-align:center;min-height:43px}.notice p{margin-top:4px}.permissions{display:flex;gap:12px;align-items:start;margin-top:20px;background:#ebf1e9;border:1px solid #d9e3d6;border-radius:11px;padding:17px 19px}.permission-icon{display:grid;place-items:center;flex-shrink:0;width:31px;height:31px;border-radius:8px;background:#dce9dc;color:#37654a;font-size:16px}.permissions strong{font-size:12px;color:#284c37}.permissions p{font-size:12px;color:#53685b;line-height:1.65;margin-top:4px}
@media(max-width:1050px){.sidebar{width:210px}.content{padding:25px 22px}.grid{grid-template-columns:1fr}.status-grid{grid-template-columns:1fr 1fr}.status-line{border-bottom:0;padding:0}.account-table-head,.account-row{grid-template-columns:minmax(0,1.3fr) minmax(110px,.7fr) minmax(100px,.7fr) auto;gap:8px;padding:14px 16px}}
@media(max-width:760px){.shell{display:block}.sidebar{display:none}.topbar{height:62px;padding:0 16px}.content{padding:22px 14px 40px}.page-heading{align-items:start;flex-direction:column;gap:15px}h1{font-size:31px}.account-table-head{display:none}.account-row{grid-template-columns:minmax(0,1fr) auto;gap:13px;padding:16px}.account-actions{justify-content:flex-end}.mobile-label{display:block;font-size:10px;color:#78847b}.card{padding:17px}.accounts{padding:0}.card-header{padding:17px}.role{font-size:11px}}
@media(max-width:360px){.account-row{grid-template-columns:1fr}.account-actions{justify-content:flex-start}.page-heading h1{font-size:27px}}
</style></head><body><div class="shell"><aside class="sidebar" aria-label="Settings navigation">
<a class="brand" href="/"><span class="logo">rb</span><span><strong>Relationship Brain</strong><small>Business memory</small></span></a>
<div class="side-label">Workspace</div><a class="side-link" href="/"><span aria-hidden="true">←</span> Dashboard overview</a>
<div class="side-label">Administration</div><a class="side-link active" href="/connect" aria-current="page"><span aria-hidden="true">⚙</span> Integration settings</a>
${role === 'owner' && req.workspace?.legacy === false ? '<a class="side-link" href="/team"><span aria-hidden="true">♙</span> Team &amp; access</a>' : ''}
<div class="side-bottom">Current workspace<span class="workspace">${esc(req.workspace?.name || 'Workspace')}</span></div></aside>
<main class="main"><header class="topbar"><div><div class="crumb">Workspace / Administration</div><div class="top-title">Integration settings</div></div><div class="role"><span class="role-icon" aria-hidden="true">●</span>${esc(role)}</div></header>
<div class="content"><div class="page-heading"><div><h1>Connected services</h1><p class="sub">Manage mailbox integrations and verify new provider connections.</p></div><a class="button" href="/">← Back to dashboard</a></div>${note}
<div class="grid"><div class="provider-stack"><section class="card"><div class="provider-heading">${gmailIcon}<div><h2>Gmail</h2><p class="provider-label">Email integration</p></div></div><p class="provider-copy">Connect your Google account to import email threads and keep your customer communication history up to date.</p><div class="provider-bottom"><span>Read-only Google authorization</span><a class="button primary" href="/connect/google">+ Connect Gmail</a></div></section>
<section class="card" id="zoho-mail-mcp"><div class="provider-heading"><span class="zoho-icon" aria-hidden="true">Z</span><div><h2>Zoho Mail MCP</h2><p class="provider-label">Consent &amp; capability discovery</p></div></div>
<p class="provider-copy">Choose your Zoho account region and approve access in Zoho’s sign-in page. Relationship Brain will verify authorization and discover available MCP tools.</p>
<p class="mcp-copy">Zoho’s consent screen may grant broader capabilities. This verification does not call mailbox tools, read or modify email, save a persistent connection, or enable inbox imports and background sync.</p>
${mcpNotice}
<div class="provider-bottom"><span>${regions.length?'Select the data center where your Zoho account is hosted':'Verification not available yet · contact your administrator'}</span>${regions.length?`<div class="mcp-actions">${mcpActions}</div>`:''}</div>
${persistencePanel}
</section></div>
<section class="card"><h2>Gmail mailbox status</h2><div class="status-grid"><div class="status-line"><span>Connected</span><strong>${rows ? active : '—'}</strong></div><div class="status-line"><span>Needs attention</span><strong>${rows ? attention : '—'}</strong></div></div></section></div>
<section class="card accounts"><div class="card-header"><div><h2>Connected Gmail accounts</h2><p class="sub">Review account health and the last successful sync.</p></div><span class="account-count">${rows ? accounts.length + ' account' + (accounts.length === 1 ? '' : 's') : 'Unavailable'}</span></div><div class="account-table-head"><span>Mailbox</span><span>Status</span><span>Last sync (IST)</span><span>Actions</span></div>${list}</section>
<section class="permissions"><span class="permission-icon" aria-hidden="true">✓</span><div><strong>Gmail read-only mailbox access</strong><p>Relationship Brain reads email data using Google's read-only permission. It cannot send, modify or delete email in your Gmail account. You can disconnect your mailbox at any time.</p></div></section>
</div></main></div></body></html>`);
    });

    router.get('/connect/google', (req, res) => {
        const nonce = crypto.randomBytes(16).toString('base64url');
        const exp = Date.now() + STATE_TTL_MS;
        const state = `${nonce}.${exp}.${sign('o' + nonce + exp + req.workspace.id)}`;
        res.append('Set-Cookie', cookieString(STATE_COOKIE, state, STATE_TTL_MS));
        const url = oauthClient().generateAuthUrl({
            access_type: 'offline',
            prompt: 'consent',           // forces a refresh_token every time
            scope: GMAIL_SCOPES,
            include_granted_scopes: false,
            state,
        });
        res.redirect(url);
    });

    router.get('/oauth2callback', async (req, res) => {
        try {
            const { code, state, error } = req.query;
            if (error) return res.redirect('/connect?m=denied');

            const cookieState = parseCookies(req)[STATE_COOKIE];
            const [nonce, exp, sig] = String(state || '').split('.');
            const valid = cookieState && state && safeEqual(cookieState, state) && nonce && exp && sig &&
                Number(exp) > Date.now() && safeEqual(sig, sign('o' + nonce + exp + req.workspace.id));
            res.append('Set-Cookie', cookieString(STATE_COOKIE, '', 0));
            if (!valid || !code) return res.redirect('/connect?m=state');

            const client = oauthClient();
            const { tokens } = await client.getToken(String(code));
            if (!tokens.refresh_token) return res.redirect('/connect?m=norefresh');

            client.setCredentials(tokens);
            const profile = await google.gmail({ version: 'v1', auth: client }).users.getProfile({ userId: 'me' });
            const email = String(profile.data.emailAddress || '').toLowerCase();
            if (!email) return res.redirect('/connect?m=error');

            await pool.query(
                `INSERT INTO email_accounts (provider, email, refresh_token_enc, status)
                 VALUES ('gmail', $1, $2, 'active')
                 ON CONFLICT (organization_id, provider, email) DO UPDATE SET refresh_token_enc = EXCLUDED.refresh_token_enc, status = 'active'`,
                [email, encrypt(tokens.refresh_token)]
            );
            await auditSecurityEvent('gmail_connected');
            return res.redirect('/connect?m=ok');
        } catch (err) {
            console.error('[connect] callback failed:', err.message); // never log tokens/codes
            return res.redirect('/connect?m=error');
        }
    });

    router.post('/connect/disconnect/:id', async (req, res) => {
        const rawId = req.params.id;
        if (typeof rawId !== 'string' || !/^[1-9][0-9]*$/.test(rawId)) return res.sendStatus(400);
        const id = Number(rawId);
        if (!Number.isSafeInteger(id) || id > 2147483647) return res.sendStatus(400);
        try {
            // Delete only this workspace's Gmail account; message rows remain
            // but their mailbox link is cleared atomically by the FK.
            const removed = await pool.query(
                `DELETE FROM email_accounts WHERE id = $1 AND provider = 'gmail' RETURNING refresh_token_enc`, [id]);
            if (!removed.rowCount) return res.sendStatus(404);
            try {
                const token = decrypt(removed.rows[0].refresh_token_enc);
                await oauthClient().revokeToken(token); // best effort, never deletes Gmail mail
            } catch (_) { /* local unlink already committed */ }
            await auditSecurityEvent('gmail_disconnected');
            return res.redirect('/connect?m=removed');
        } catch (_) {
            return res.redirect('/connect?m=error');
        }
    });

    return router;
}

module.exports = { createConnectRouter };
