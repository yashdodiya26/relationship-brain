const crypto=require('node:crypto');
const pool=require('../db/pool');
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

function mountInviteRoutes(app) {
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
