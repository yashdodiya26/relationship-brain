'use strict';

const {createHash,randomBytes}=require('node:crypto');
const activeRole = role => role === 'admin'; // Manager/employee assignment isolation is not implemented.
const validToken = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const normalizedEmail = value => typeof value==='string' ? value.trim().toLowerCase() : '';
const validEmail = email => email.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

// A separate hash namespace means an old disabled draft is never silently
// promoted to a redeemable manual link when the feature flag turns on.
function manualDigest(token) {
    if(!validToken(token)) throw new TypeError('Invalid invitation token');
    return createHash('sha256').update('rb-manual-invite-v1:'+token,'utf8').digest('hex');
}
function canonicalOrigin(value) {
    try {
        const url=new URL(value);
        if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return null;
        return url.origin;
    } catch(_) {return null;}
}
function manualEnabled(env=process.env) {
    return env.WORKSPACE_MANUAL_INVITES_ENABLED==='true' &&
        env.EMPLOYEE_AUTH_ENABLED==='true' &&
        !!canonicalOrigin(env.PUBLIC_BASE_URL) &&
        !!canonicalOrigin(env.SUPABASE_URL) &&
        typeof env.SUPABASE_PUBLISHABLE_KEY==='string' && env.SUPABASE_PUBLISHABLE_KEY.trim().length>0;
}
function invitationMaterial(role, env=process.env) {
    const token=randomBytes(32).toString('hex');
    if(manualEnabled(env)&&activeRole(role)){
        return {tokenHash:manualDigest(token),inviteLink:canonicalOrigin(env.PUBLIC_BASE_URL)+'/join#invite='+token};
    }
    // Drafts get an unredeemable hash, without exposing a raw token.
    // Existing legacy /onboard uses a different digest from this namespace.
    return {tokenHash:createHash('sha256').update('rb-invite-draft-v1:'+token).digest('hex'),inviteLink:null};
}

// Caller obtains the identity from Supabase server-side password verification.
// Require an already verified account; this flow must never create an identity.
async function acceptManualInvitation(pool, identity, token) {
    if(!validToken(token) || !identity || !validEmail(normalizedEmail(identity.email)) ||
       typeof identity.subject!=='string' || !identity.subject ||
       typeof identity.issuer!=='string' || !identity.issuer) return false;
    return pool.systemTransaction(async db=>{
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[identity.issuer+':'+identity.subject]);
        const membership=await db.query('SELECT organization_id FROM rb_private.organization_members WHERE identity_issuer=$1 AND identity_subject=$2',[identity.issuer,identity.subject]);
        if(membership.rows.length)return false;
        const {rows}=await db.query("SELECT id,organization_id,role FROM rb_private.workspace_invitations WHERE token_hash=$1 AND email=$2 AND accepted_at IS NULL AND expires_at > clock_timestamp() AND role='admin' FOR UPDATE",[manualDigest(token),normalizedEmail(identity.email)]);
        if(rows.length!==1||!activeRole(rows[0].role))return false;
        const invite=rows[0];
        // Recheck validity when consuming. Mutation and membership creation are
        // in the same transaction; a failed insert rolls back acceptance.
        const updated=await db.query('UPDATE rb_private.workspace_invitations SET accepted_at=now() WHERE id=$1 AND accepted_at IS NULL AND expires_at > clock_timestamp()',[invite.id]);
        if(updated.rowCount!==1)return false;
        await db.query('INSERT INTO rb_private.organization_members(organization_id,identity_issuer,identity_subject,role) VALUES($1,$2,$3,$4)',[invite.organization_id,identity.issuer,identity.subject,invite.role]);
        return true;
    });
}

function joinHtml(nonce) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Join workspace | Relationship Brain</title>
<style nonce="${nonce}">*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;background:#f5f4ef;color:#24372d;min-height:100vh;margin:0;display:grid;place-items:center;padding:20px}main{max-width:450px;width:100%;border:1px solid #d6e1d9;background:#fff;border-radius:15px;padding:26px}h1{font:normal 30px Georgia,serif;margin-top:0}label{display:block;margin:14px 0}input,button{font:inherit;width:100%;padding:10px;border:1px solid #c2d2c6;border-radius:8px;margin-top:4px}button{background:#23664d;color:white;cursor:pointer}p,a{font-size:14px;color:#496451}form[hidden]{display:none}</style>
</head><body><main><h1>Join a workspace</h1><p id="status" role="status">Open a valid invitation link to continue.</p>
<form method="post" action="/join" id="join-form" hidden><input type="hidden" name="invite" id="invite" value="">
<label>Verified account email<input type="email" name="email" autocomplete="username" maxlength="254" required></label>
<label>Account password<input type="password" name="password" autocomplete="current-password" maxlength="128" required></label><button type="submit">Accept invitation</button></form>
<p>Already a member? <a href="/employee/login">Sign in</a>.</p></main><script nonce="${nonce}">
(function(){
const token=new URLSearchParams(location.hash.slice(1)).get('invite');
history.replaceState(null,'',location.pathname);
if(!token||!/^[a-f0-9]{64}$/.test(token))return;
document.getElementById('invite').value=token;
document.getElementById('status').textContent='Sign in with the existing, verified account matching your invitation email. If you do not have one, contact your workspace owner. The link does not create an account.';
document.getElementById('join-form').hidden=false;
})();
</script></body></html>`;
}

function mountManualInviteRoutes(app,express,{pool,employeeConfig,verifiedIdentity,countAttempt,loginBucket}) {
    const config=()=>manualEnabled()?employeeConfig():null;
    app.get('/join',(req,res)=>{
        if(!config())return res.sendStatus(404);
        const nonce=randomBytes(18).toString('base64');
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
        return res.type('html').send(joinHtml(nonce));
    });
    app.post('/join',express.urlencoded({extended:false,limit:'5kb'}),async(req,res)=>{
        const cfg=config();
        if(!cfg)return res.sendStatus(404);
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Referrer-Policy','no-referrer');
        const email=normalizedEmail(req.body?.email), password=req.body?.password,token=req.body?.invite;
        if(!validEmail(email)||typeof password!=='string'||!password.length||password.length>128||!validToken(token)){
            return res.status(400).send('Invalid details. Open your original invitation link and try again.');
        }
        try {
            if(await countAttempt(loginBucket(req.ip))>5)return res.sendStatus(429);
            const identity=await verifiedIdentity(cfg,email,password);
            if(!identity || normalizedEmail(identity.email)!==email || identity.issuer!==cfg.issuer) return res.status(401).send('Verified account and correct password required. Open your original link to retry.');
            if(!await acceptManualInvitation(pool,identity,token))return res.status(403).send('Invitation unavailable or account already enrolled. Ask the workspace owner to review.');
            return res.redirect(303,'/employee/login');
        }catch(_){return res.status(503).send('Enrollment temporarily unavailable. Try the original invitation link later.');}
    });
}
module.exports={activeRole,manualDigest,manualEnabled,canonicalOrigin,invitationMaterial,acceptManualInvitation,mountManualInviteRoutes,joinHtml};
