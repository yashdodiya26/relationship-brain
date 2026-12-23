const crypto=require('node:crypto');
const pool=require('../db/pool');
const {manualEnabled,invitationMaterial,mountManualInviteRoutes,canonicalOrigin}=require('./manualInvites');
const {sendAuthPage}=require('./authPages');
const emailOf=value=>String(value||'').trim().toLowerCase();
const validEmail=email=>email.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const enabled=()=>process.env.WORKSPACE_ONBOARDING_ENABLED==='true';
// The shared Resend testing sender is suitable for one approved recipient only.
const testRegistration=()=>process.env.WORKSPACE_REGISTRATION_MODE==='test';
const testRecipient=()=>emailOf(process.env.WORKSPACE_REGISTRATION_TEST_EMAIL);
const registrationEnabled=()=>enabled()&&process.env.WORKSPACE_REGISTRATION_ENABLED==='true'
    &&!!canonicalOrigin(process.env.PUBLIC_BASE_URL)
    &&(process.env.WORKSPACE_REGISTRATION_MODE==='public'||(testRegistration()&&validEmail(testRecipient())));
const registrationRecipientAllowed=email=>!testRegistration()||(validEmail(testRecipient())&&emailOf(email)===testRecipient());

async function verifiedUser(cfg,token) {
    if(typeof token!=='string'||!token||token.length>8192)return null;
    const response=await fetch(cfg.base+'/auth/v1/user',{
        headers:{apikey:cfg.key,Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)
    });
    if(!response.ok)return null;
    const user=await response.json();
    if(!user.id||!user.email_confirmed_at||!validEmail(emailOf(user.email)))return null;
    return user;
}

async function verifiedIdentity(cfg,email,password) {
    const tokenResponse=await fetch(cfg.base+'/auth/v1/token?grant_type=password',{
        method:'POST',headers:{apikey:cfg.key,'Content-Type':'application/json'},
        body:JSON.stringify({email,password}),signal:AbortSignal.timeout(8000)
    });
    if(!tokenResponse.ok)return null;
    const token=await tokenResponse.json();
    const user=await verifiedUser(cfg,token.access_token);
    if(!user||emailOf(user.email)!==email)return null;
    return {issuer:cfg.issuer,subject:user.id,email};
}

// Self-service organization creation is separate from invitation redemption.
// Legacy invitation codes are no longer accepted here: only /join can consume
// a domain-separated, manual invitation with its own release gate.
async function enroll(identity,company,inviteCode) {
    if(inviteCode) return {invalidInvite:true};
    return pool.systemTransaction(async db=>{
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[identity.issuer+':'+identity.subject]);
        const membership=await db.query('SELECT organization_id FROM rb_private.organization_members WHERE identity_issuer=$1 AND identity_subject=$2',[identity.issuer,identity.subject]);
        if(membership.rows.length) return {existing:true};
        const slug='company-'+crypto.randomUUID();
        const {rows}=await db.query('INSERT INTO organizations(slug,name) VALUES($1,$2) RETURNING id',[slug,company]);
        await db.query('INSERT INTO rb_private.organization_members(organization_id,identity_issuer,identity_subject,role) VALUES($1,$2,$3,$4)',[rows[0].id,identity.issuer,identity.subject,'owner']);
        return {created:true};
    });
}
function mountOnboardingRoutes(app,express,{employeeConfig,countAttempt,loginBucket}) {
    mountManualInviteRoutes(app,express,{pool,employeeConfig,verifiedIdentity,countAttempt,loginBucket});
    const config=()=>enabled()?employeeConfig():null;
    const form=express.urlencoded({extended:false,limit:'5kb'});
    const json=express.json({limit:'2kb'});
    app.get('/register',(req,res)=>config()&&registrationEnabled()?sendAuthPage(res,'register',{testRegistration:testRegistration()}):res.sendStatus(404));
    app.post('/register',form,async(req,res)=>{
        const cfg=config();if(!cfg||!registrationEnabled())return res.sendStatus(404);
        const email=emailOf(req.body?.email),company=String(req.body?.company||'').trim();
        const password=typeof req.body?.password==='string'?req.body.password:'';
        const failed=(status,error)=>sendAuthPage(res,'register',{status,error,email:email.length<=254?email:'',company:company.length<=120?company:'',testRegistration:testRegistration()});
        if(!validEmail(email)||!company||company.length>120||password.length<12||Buffer.byteLength(password,'utf8')>72)return failed(400,'Enter a company name, valid email and password meeting the requirements.');
        if(!registrationRecipientAllowed(email))return failed(403,'Registration is limited to the approved test email address.');
        try {
            if(await countAttempt(loginBucket('register-ip:'+req.ip))>5||await countAttempt(loginBucket('register-email:'+email))>3)return failed(429,'Too many attempts. Please wait before trying again.');
            const url=new URL(cfg.base+'/auth/v1/signup');
            url.searchParams.set('redirect_to',canonicalOrigin(process.env.PUBLIC_BASE_URL)+'/onboard/confirm');
            const response=await fetch(url,{method:'POST',headers:{apikey:cfg.key,'Content-Type':'application/json'},body:JSON.stringify({email,password,data:{rb_company_name:company}}),signal:AbortSignal.timeout(8000)});
            if(!response.ok)return failed(400,'Registration unavailable. Check your details or contact the administrator.');
            const result=await response.json();
            // A signup that immediately issues a session signals misconfigured provider-side email confirmation.
            if(result?.access_token||result?.session||result?.user?.email_confirmed_at||result?.email_confirmed_at){
                console.warn('[onboarding] provider email confirmation must be required');
                return failed(503,'Registration unavailable. Contact the administrator.');
            }
            return sendAuthPage(res,'verify');
        }catch(err){console.error('[onboarding] signup unavailable:',err.code||'unknown');return failed(503,'Registration temporarily unavailable.');}
    });
    app.get('/onboard/confirm',(req,res)=>config()&&registrationEnabled()?sendAuthPage(res,'confirm'):res.sendStatus(404));
    app.post('/onboard/confirm',json,async(req,res)=>{
        const cfg=config();if(!cfg||!registrationEnabled())return res.sendStatus(404);
        const token=(req.get('authorization')||'').match(/^Bearer ([A-Za-z0-9._-]{1,8192})$/)?.[1];
        if(!token)return res.sendStatus(401);
        try {
            if(await countAttempt(loginBucket('confirm-ip:'+req.ip))>5)return res.sendStatus(429);
            const user=await verifiedUser(cfg,token);
            if(!user||!registrationRecipientAllowed(user.email))return res.sendStatus(403);
            const company=typeof user.user_metadata?.rb_company_name==='string'?user.user_metadata.rb_company_name.trim():'';
            if(!company||company.length>120)return res.sendStatus(400);
            // The authenticated user may choose their own new company name only.
            // enroll() is idempotent and cannot change an existing membership or redeem invitation codes.
            await enroll({issuer:cfg.issuer,subject:user.id,email:emailOf(user.email)},company,'');
            return res.json({ok:true});
        }catch(err){console.error('[onboarding] verification unavailable:',err.code||'unknown');return res.sendStatus(503);}
    });
    app.get('/onboard',(req,res)=>config()?sendAuthPage(res,'onboard',{registrationEnabled:registrationEnabled()}):res.sendStatus(404));
    app.post('/onboard',form,async(req,res)=>{
        const cfg=config();if(!cfg)return res.sendStatus(404);
        const email=emailOf(req.body?.email),password=String(req.body?.password||''),company=String(req.body?.company||'').trim(),invite=String(req.body?.invite||'').trim();
        const failed=(status,error)=>sendAuthPage(res,'onboard',{status,error,email:email.length<=254?email:'',company:company.length<=120?company:'',registrationEnabled:registrationEnabled()});
        if(invite)return failed(410,'Invitation codes are retired. Ask your workspace owner for a secure invitation link.');
        if(!validEmail(email)||password.length<1||password.length>128||!company||company.length>120)return failed(400,'Invalid company details.');
        try {
            if(await countAttempt(loginBucket('setup-ip:'+req.ip))>5)return failed(429,'Too many attempts. Try again in 15 minutes.');
            const identity=await verifiedIdentity(cfg,email,password);
            if(!identity)return failed(401,'Verified email and correct password required.');
            if(!registrationRecipientAllowed(identity.email))return failed(403,'Company setup is limited to the approved test account.');
            const result=await enroll(identity,company,invite);
            if(result.invalidInvite)return failed(403,'Invitation invalid, expired or already used.');
            return res.redirect('/employee/login?registered=1');
        }catch(err){console.error('[onboarding] enrollment unavailable:',err.code||'unknown');return failed(503,'Company setup not available yet.');}
    });
}

const teamEnabled=()=>process.env.EMPLOYEE_AUTH_ENABLED==='true';
const ownerOnly=(req,res,next)=>{
    if(!teamEnabled())return res.sendStatus(404);
    if(!req.workspace||req.workspace.legacy||req.workspace.role!=='owner')return res.sendStatus(403);
    return next();
};
const teamHtml=(nonce)=>`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Team | Relationship Brain</title><style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#101014;color:#f5f5f7;font:15px system-ui,sans-serif}main{max-width:960px;margin:auto;padding:30px 18px}a{color:#84b9ff;text-decoration:none}header{display:flex;justify-content:space-between;align-items:center;gap:12px}h1{font-size:28px;margin:12px 0}h2{font-size:18px}section{background:#1c1c21;border:1px solid #303038;border-radius:14px;padding:20px;margin-top:18px}p{color:#c0c0c9;line-height:1.5}label{display:block;color:#bbb;margin-bottom:6px}input,select,button{font:inherit;padding:10px;border-radius:8px;border:1px solid #41414b;color:#fff;background:#141419}button{background:#1769ce;border-color:#1769ce;cursor:pointer}button.secondary{background:#303038;border-color:#41414b}button:disabled{opacity:.5}form{display:flex;gap:12px;align-items:end;flex-wrap:wrap}form>div:first-child{flex:1;min-width:230px}input[type=email]{width:100%}table{width:100%;border-collapse:collapse;text-align:left}th,td{padding:12px 8px;border-bottom:1px solid #303038;overflow-wrap:anywhere}th{font-size:12px;color:#b5b5c0}.scroll{overflow-x:auto}#code{width:100%;font-family:monospace}#status{min-height:20px;color:#a5d2ff}small{color:#a5a5ae}
</style></head><body><main><header><div><a href="/">← Dashboard</a><h1>Team management</h1></div><small>Owner access</small></header><section><h2>Workspace members</h2><div class="scroll"><table><thead><tr><th>Email</th><th>Role</th><th>Joined</th></tr></thead><tbody id="members"></tbody></table></div></section><section><h2>Prepare invitation</h2><p>Share a manual link only if one is generated. Admin access is workspace-wide and requires a pre-existing verified account. Manager and employee invitations remain drafts until assigned-client permissions are enforced. No automatic email delivery.</p><form id="invite"><div><label for="email">Employee email</label><input id="email" type="email" maxlength="254" required></div><div><label for="role">Role</label><select id="role"><option value="employee">Employee</option><option value="manager">Manager</option><option value="admin">Admin</option></select></div><button>Prepare invitation</button></form><div id="code-container" hidden><p>Private invitation link. Expires in 24 hours. Share only with the intended recipient.</p><input id="code" readonly><p><button id="copy" class="secondary">Copy invitation link</button></p></div><p id="status" role="status"></p></section><section><h2>Invitation history</h2><div class="scroll"><table><thead><tr><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody id="invitations"></tbody></table></div></section></main><script nonce="${nonce}">
const by=id=>document.getElementById(id);
const status=by('status');
const fmt=value=>value?new Date(value).toLocaleString():'—';
function row(parent,values){const tr=document.createElement('tr');for(const value of values){const td=document.createElement('td');td.textContent=value;tr.append(td)}parent.append(tr);return tr}
async function load(){try{const r=await fetch('/api/workspace/team',{cache:'no-store'});if(!r.ok)throw Error();const d=await r.json();by('members').replaceChildren();by('invitations').replaceChildren();for(const m of d.members)row(by('members'),[m.email||'Unavailable',m.role,fmt(m.created_at)]);if(!d.invitations.length)row(by('invitations'),['No invitations','—','—','']);for(const i of d.invitations){const active=!i.accepted_at&&Date.parse(i.expires_at)>Date.now();const tr=row(by('invitations'),[i.email,i.role,i.accepted_at?'Accepted':active?'Unused':'Expired / cancelled']);if(active){const td=document.createElement('td');const b=document.createElement('button');b.textContent='Cancel';b.className='secondary';b.addEventListener('click',async()=>{if(!confirm('Cancel this invitation?'))return;b.disabled=true;try{const r=await fetch('/api/workspace/team/invitations/'+encodeURIComponent(i.id)+'/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!r.ok)throw Error();status.textContent='Invitation cancelled.';by('code-container').hidden=true;by('code').value='';await load()}catch(_){status.textContent='Could not cancel invitation.';b.disabled=false}});td.append(b);tr.append(td)}}}catch(_){status.textContent='Could not load team. Check your owner login.'}}
by('invite').addEventListener('submit',async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button');button.disabled=true;by('code').value='';by('code-container').hidden=true;try{const r=await fetch('/api/workspace/team/invitations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:by('email').value,role:by('role').value})});if(!r.ok){status.textContent=r.status===409?'An active invitation or member already exists.':'Could not prepare invitation.';return}const d=await r.json();by('code').value=d.inviteLink||'';by('code-container').hidden=!d.inviteLink;status.textContent=d.enrollmentEnabled?'Link ready. Recipient must accept using their verified email account.':'Draft saved. No access granted or redeemable link created.';by('email').value='';await load()}catch(_){status.textContent='Could not prepare invitation.'}finally{button.disabled=false}});
by('copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(by('code').value);status.textContent='Invitation link copied.'}catch(_){by('code').select();status.textContent='Select and copy the invitation link.'}});
load();
</script></body></html>`;
function mountTeamRoutes(app) {
    app.get('/team',ownerOnly,(req,res)=>{
        const nonce=crypto.randomBytes(18).toString('base64');
        res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
        return res.type('html').send(teamHtml(nonce));
    });
    app.get('/api/workspace/team',ownerOnly,async(req,res)=>{
        try {
            const issuer=(process.env.SUPABASE_URL||'').replace(/\/+$/,'')+'/auth/v1';
            const [members,invites]=await Promise.all([
                pool.systemQuery('SELECT u.email,m.role,m.created_at FROM rb_private.organization_members m LEFT JOIN auth.users u ON m.identity_subject=u.id::text AND m.identity_issuer=$2 WHERE m.organization_id=$1 ORDER BY m.created_at',[req.workspace.id,issuer]),
                pool.systemQuery('SELECT id,email,role,created_at,expires_at,accepted_at FROM rb_private.workspace_invitations WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100',[req.workspace.id])
            ]);
            return res.json({members:members.rows,invitations:invites.rows,enrollmentEnabled:manualEnabled(),redeemableRoles:manualEnabled()?['admin']:[]});
        }catch(_){console.warn('[team] list unavailable');return res.sendStatus(503);}
    });
    app.post('/api/workspace/team/invitations',ownerOnly,async(req,res)=>{
        const email=emailOf(req.body?.email),role=String(req.body?.role||'employee');
        if(!validEmail(email)||!['admin','manager','employee'].includes(role))return res.sendStatus(400);
        const material=invitationMaterial(role);
        try {
            const result=await pool.systemTransaction(async db=>{
                await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.workspace.id+':'+email]);
                const {rows}=await db.query('SELECT 1 FROM rb_private.organization_members m JOIN auth.users u ON u.id::text=m.identity_subject WHERE m.organization_id=$1 AND m.identity_issuer=$2 AND lower(u.email)=$3 UNION ALL SELECT 1 FROM rb_private.workspace_invitations WHERE organization_id=$1 AND email=$3 AND accepted_at IS NULL AND expires_at>now() LIMIT 1',[req.workspace.id,(process.env.SUPABASE_URL||'').replace(/\/+$/,'')+'/auth/v1',email]);
                if(rows.length)return null;
                const inserted=await db.query('INSERT INTO rb_private.workspace_invitations(organization_id,email,role,token_hash,expires_at) VALUES($1,$2,$3,$4,now()+interval \'24 hours\') RETURNING expires_at',[req.workspace.id,email,role,material.tokenHash]);
                return inserted.rows[0];
            });
            if(!result)return res.sendStatus(409);
            res.setHeader('Cache-Control','no-store');
            return res.status(201).json({inviteLink:material.inviteLink,expiresAt:result.expires_at,delivery:material.inviteLink?'manual':'none',enrollmentEnabled:!!material.inviteLink});
        }catch(_){console.warn('[team] invitation preparation unavailable');return res.sendStatus(503);}
    });
    app.post('/api/workspace/team/invitations/:id/cancel',ownerOnly,async(req,res)=>{
        const id=req.params.id;
        if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return res.sendStatus(400);
        try{
            const {rowCount}=await pool.systemQuery('UPDATE rb_private.workspace_invitations SET expires_at=now() WHERE id=$1 AND organization_id=$2 AND accepted_at IS NULL AND expires_at>now()',[id,req.workspace.id]);
            return rowCount===1?res.json({ok:true}):res.sendStatus(404);
        }catch(_){console.warn('[team] cancellation unavailable');return res.sendStatus(503);}
    });
}

function mountInviteRoutes(app) {
    mountTeamRoutes(app);
    // Retain an explicit retired endpoint (behind normal authentication) for
    // older clients. Never mint raw legacy codes or bypass manual invite flags.
    app.post('/api/workspace/invitations',(req,res)=>res.status(410).json({error:'Invitation codes are retired. Use secure links from Team management.'}));
}
module.exports={mountOnboardingRoutes,mountInviteRoutes,verifiedIdentity,enroll,registrationEnabled};
