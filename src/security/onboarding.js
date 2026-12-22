const crypto=require('node:crypto');
const pool=require('../db/pool');
const {manualEnabled,invitationMaterial,mountManualInviteRoutes}=require('./manualInvites');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const emailOf=value=>String(value||'').trim().toLowerCase();
const validEmail=email=>email.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const enabled=()=>process.env.WORKSPACE_ONBOARDING_ENABLED==='true';

async function verifiedIdentity(cfg,email,password) {
    const tokenResponse=await fetch(cfg.base+'/auth/v1/token?grant_type=password',{
        method:'POST',headers:{apikey:cfg.key,'Content-Type':'application/json'},
        body:JSON.stringify({email,password}),signal:AbortSignal.timeout(8000)
    });
    if(!tokenResponse.ok)return null;
    const token=await tokenResponse.json();
    if(!token.access_token)return null;
    const userResponse=await fetch(cfg.base+'/auth/v1/user',{
        headers:{apikey:cfg.key,Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(8000)
    });
    if(!userResponse.ok)return null;
    const user=await userResponse.json();
    if(!user.id||!user.email_confirmed_at||emailOf(user.email)!==email)return null;
    return {issuer:cfg.issuer,subject:user.id,email};
}

async function enroll(identity,company,inviteCode) {
    return pool.systemTransaction(async db=>{
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[identity.issuer+':'+identity.subject]);
        const membership=await db.query('SELECT organization_id FROM rb_private.organization_members WHERE identity_issuer=$1 AND identity_subject=$2',[identity.issuer,identity.subject]);
        if(membership.rows.length) return {existing:true};
        let org,role='owner';
        if(inviteCode) {
            const {rows}=await db.query('SELECT id,organization_id,role FROM rb_private.workspace_invitations WHERE token_hash=$1 AND email=$2 AND accepted_at IS NULL AND expires_at>now() FOR UPDATE',[digest(inviteCode),identity.email]);
            if(!rows.length)return {invalidInvite:true};
            org=rows[0].organization_id;role=rows[0].role;
            await db.query('UPDATE rb_private.workspace_invitations SET accepted_at=now() WHERE id=$1',[rows[0].id]);
        } else {
            const slug='company-'+crypto.randomUUID();
            const {rows}=await db.query('INSERT INTO organizations(slug,name) VALUES($1,$2) RETURNING id',[slug,company]);
            org=rows[0].id;
        }
        await db.query('INSERT INTO rb_private.organization_members(organization_id,identity_issuer,identity_subject,role) VALUES($1,$2,$3,$4)',[org,identity.issuer,identity.subject,role]);
        return {created:true};
    });
}
const page=(title,body)=>'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><style>body{font:16px system-ui;background:#f4f5f7;margin:0;min-height:100vh;display:grid;place-items:center}main{background:white;padding:30px;border-radius:12px;width:min(380px,85vw)}label{display:block;margin:12px 0}input,button{box-sizing:border-box;width:100%;padding:10px;font:inherit}button{background:#1a73e8;color:white;border:0;border-radius:6px}a{color:#1a73e8}</style><main><h1>'+title+'</h1>'+body+'</main></html>';
const fields='<label>Email<input type="email" name="email" autocomplete="username" required></label><label>Password<input type="password" name="password" autocomplete="current-password" minlength="10" required></label>';

function mountOnboardingRoutes(app,express,{employeeConfig,countAttempt,loginBucket}) {
    mountManualInviteRoutes(app,express,{pool,employeeConfig,verifiedIdentity,countAttempt,loginBucket});
    const config=()=>enabled()?employeeConfig():null;
    const form=express.urlencoded({extended:false,limit:'5kb'});
    app.get('/register',(req,res)=>config()?res.type('html').send(page('Create an account','<form method="post">'+fields+'<button>Create account</button></form><p>Verify your email, then create or join a company.</p><a href="/onboard">Already verified?</a>')):res.sendStatus(404));
    app.post('/register',form,async(req,res)=>{
        const cfg=config();if(!cfg)return res.sendStatus(404);
        const email=emailOf(req.body.email),password=String(req.body.password||'');
        if(!validEmail(email)||password.length<10||password.length>128)return res.status(400).send('Invalid email or password.');
        try {
            if(await countAttempt(loginBucket(req.ip))>5)return res.sendStatus(429);
            const url=new URL(cfg.base+'/auth/v1/signup');
            const publicBase=String(process.env.PUBLIC_BASE_URL||'').replace(/\/+$/,'');
            if(!publicBase.startsWith('https://'))return res.sendStatus(503);
            url.searchParams.set('redirect_to',publicBase+'/onboard');
            const response=await fetch(url,{method:'POST',headers:{apikey:cfg.key,'Content-Type':'application/json'},body:JSON.stringify({email,password}),signal:AbortSignal.timeout(8000)});
            if(!response.ok)return res.status(400).send('Registration unavailable. Check your details or sign in.');
            return res.type('html').send(page('Verify your email','<p>Check your inbox for the verification email. After verification, continue to company setup.</p><a href="/onboard">Continue</a>'));
        }catch(err){console.error('[onboarding] signup unavailable:',err.code||'unknown');return res.sendStatus(503);}
    });
    app.get('/onboard',(req,res)=>config()?res.type('html').send(page('Create or join a company','<form method="post">'+fields+'<label>New company name<input name="company" maxlength="120"></label><label>Invitation code (if joining)<input name="invite" maxlength="64" autocomplete="off"></label><button>Continue</button></form>')):res.sendStatus(404));
    app.post('/onboard',form,async(req,res)=>{
        const cfg=config();if(!cfg)return res.sendStatus(404);
        const email=emailOf(req.body.email),password=String(req.body.password||''),company=String(req.body.company||'').trim(),invite=String(req.body.invite||'').trim();
        if(!validEmail(email)||password.length<1||password.length>128||(!invite&&(!company||company.length>120))||(invite&&!/^[a-f0-9]{64}$/.test(invite)))return res.status(400).send('Invalid company or invitation details.');
        try {
            if(await countAttempt(loginBucket(req.ip))>5)return res.sendStatus(429);
            const identity=await verifiedIdentity(cfg,email,password);
            if(!identity)return res.status(401).send('Verified email and correct password required.');
            const result=await enroll(identity,company,invite);
            if(result.invalidInvite)return res.status(403).send('Invitation invalid, expired or already used.');
            return res.redirect('/employee/login');
        }catch(err){console.error('[onboarding] enrollment unavailable:',err.code||'unknown');return res.status(503).send('Company setup not available yet.');}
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
    app.post('/api/workspace/invitations',async(req,res)=>{
        if(!enabled())return res.sendStatus(404);
        const w=req.workspace;
        if(!w||w.legacy||!['owner','admin'].includes(w.role))return res.sendStatus(403);
        const email=emailOf(req.body.email),role=String(req.body.role||'employee');
        if(!validEmail(email)||!['admin','manager','employee'].includes(role)||(role==='admin'&&w.role!=='owner'))return res.sendStatus(400);
        const code=crypto.randomBytes(32).toString('hex');
        try {
            const {rows}=await pool.systemQuery('INSERT INTO rb_private.workspace_invitations(organization_id,email,role,token_hash) VALUES($1,$2,$3,$4) RETURNING expires_at',[w.id,email,role,digest(code)]);
            // Code is returned only to the authorized issuer once. SMTP delivery is a separate pending integration.
            res.status(201).json({code,expiresAt:rows[0].expires_at,delivery:'manual'});
        }catch(err){console.error('[onboarding] invitation unavailable:',err.code||'unknown');res.sendStatus(503);}
    });
}
module.exports={mountOnboardingRoutes,mountInviteRoutes,verifiedIdentity,enroll};
