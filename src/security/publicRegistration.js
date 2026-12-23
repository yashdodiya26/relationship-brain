'use strict';
const crypto=require('node:crypto');
const {sendAuthPage}=require('./authPages');
const emailOf=value=>typeof value==='string'?value.trim().toLowerCase():'';
const validEmail=email=>email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const companyOf=value=>typeof value==='string'?value.trim():'';
const validCompany=company=>company.length>0&&company.length<=120&&!/[\u0000-\u001f\u007f]/.test(company);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TOKEN=/^[A-Za-z0-9._-]{1,8192}$/;
const MAX_INTENT_AGE=7*86400000;
const requiredFlags=['EMPLOYEE_AUTH_ENABLED','WORKSPACE_ONBOARDING_ENABLED','NEW_COMPANY_SIGNUP_ENABLED','REGISTRATION_SMTP_VERIFIED','MULTI_TENANT_RELEASE_VERIFIED'];
function registrationConfigured(env=process.env){
    if(!requiredFlags.every(key=>env[key]==='true'))return false;
    try{
        const url=new URL(env.PUBLIC_BASE_URL);
        return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/'
            &&typeof env.SESSION_SECRET==='string'&&env.SESSION_SECRET.length>=32;
    }catch(_){return false;}
}
// This preflight is a second barrier, not a substitute for a multi-company ingestion audit.
const PREFLIGHT_SQL=`SELECT
    NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.organizations'::regclass AND conname='organizations_single_workspace_guard') AND
    NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname IN ('clients_email_key','messages_channel_external_id_key','email_accounts_provider_email_key') AND connamespace='public'::regnamespace) AND
    (SELECT count(*)=3 FROM pg_constraint WHERE conname IN ('clients_org_email_key','messages_org_mailbox_external_key','email_accounts_org_provider_email_key') AND connamespace='public'::regnamespace) AND
    (SELECT count(*)=6 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('organizations','clients','messages','tasks','meetings','email_accounts') AND c.relrowsecurity) AND
    EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rb_app_tenant' AND NOT rolbypassrls AND NOT rolsuper) AND
    NOT EXISTS(
        SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
        JOIN pg_class c ON c.oid=d.adrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname IN ('clients','messages','tasks','meetings','email_accounts') AND a.attname='organization_id'
        AND pg_get_expr(d.adbin,d.adrelid) ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
    ) AS ready`;
async function ready(cfg,pool,env=process.env,fetcher=fetch){
    if(!cfg||!registrationConfigured(env))return false;
    try{
        const {rows}=await pool.systemQuery(PREFLIGHT_SQL);
        if(rows.length!==1||rows[0].ready!==true)return false;
        const response=await fetcher(cfg.base+'/auth/v1/settings',{headers:{apikey:cfg.key},signal:AbortSignal.timeout(5000)});
        if(!response.ok)return false;
        const settings=await response.json();
        return settings?.disable_signup===false&&settings?.external?.email===true&&settings?.mailer_autoconfirm===false;
    }catch(_){return false;}
}
function intentSignature(secret,encoded){
    return crypto.createHmac('sha256',secret).update('rb-public-registration-v1:'+encoded).digest('base64url');
}
function createIntent(email,company,issuer,secret,now=Date.now()){
    const encoded=Buffer.from(JSON.stringify({email,company,issuer,created:now})).toString('base64url');
    return encoded+'.'+intentSignature(secret,encoded);
}
function readIntent(value,identity,secret,now=Date.now()){
    if(typeof value!=='string'||value.length>2048||typeof secret!=='string'||secret.length<32)return null;
    const match=value.match(/^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/);
    if(!match)return null;
    const actual=Buffer.from(match[2]);const expected=Buffer.from(intentSignature(secret,match[1]));
    if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return null;
    try{
        const data=JSON.parse(Buffer.from(match[1],'base64url').toString('utf8'));
        if(data.email!==identity.email||data.issuer!==identity.issuer||!validCompany(data.company)||!Number.isSafeInteger(data.created)||data.created>now||now-data.created>MAX_INTENT_AGE)return null;
        return data.company;
    }catch(_){return null;}
}
async function verifiedIdentity(cfg,token,fetcher=fetch){
    if(typeof token!=='string'||!TOKEN.test(token))return null;
    const response=await fetcher(cfg.base+'/auth/v1/user',{headers:{apikey:cfg.key,Authorization:'Bearer '+token},signal:AbortSignal.timeout(6000)});
    if(!response.ok)return null;
    const user=await response.json();const email=emailOf(user.email);
    if(!UUID.test(user.id||'')||!user.email_confirmed_at||!validEmail(email))return null;
    return {issuer:cfg.issuer,subject:user.id,email,registrationIntent:user.user_metadata?.rb_registration_intent};
}
async function finishRegistration(cfg,token,pool,enroll,env=process.env,fetcher=fetch){
    if(!await ready(cfg,pool,env,fetcher))return {status:503};
    const identity=await verifiedIdentity(cfg,token,fetcher);
    if(!identity)return {status:401};
    const company=readIntent(identity.registrationIntent,identity,env.SESSION_SECRET);
    if(!company)return {status:403};
    const result=await enroll(identity,company,'');
    return result?.created||result?.existing?{status:200}:{status:503};
}
function mountPublicRegistration(app,express,{employeeConfig,countAttempt,loginBucket,pool,enroll}){
    const form=express.urlencoded({extended:false,limit:'5kb'});
    const json=express.json({limit:'1kb'});
    const pending=(res,status=200)=>sendAuthPage(res,'registration-pending',{status});
    app.get('/register',async(req,res)=>{
        return await ready(employeeConfig(),pool)?sendAuthPage(res,'register'):pending(res);
    });
    app.post('/register',form,async(req,res)=>{
        const cfg=employeeConfig();
        if(!await ready(cfg,pool))return pending(res,503);
        const email=emailOf(req.body?.email),company=companyOf(req.body?.company),password=req.body?.password;
        if(!validEmail(email)||!validCompany(company)||typeof password!=='string'||password.length<12||Buffer.byteLength(password,'utf8')>72)return sendAuthPage(res,'register',{status:400,error:'Enter a valid company, email and password.'});
        try{
            if(await countAttempt(loginBucket(req.ip))>5)return sendAuthPage(res,'register',{status:429,error:'Too many attempts. Try again later.'});
            const url=new URL(cfg.base+'/auth/v1/signup');
            url.searchParams.set('redirect_to',new URL('/onboard/confirm',process.env.PUBLIC_BASE_URL).href);
            const intent=createIntent(email,company,cfg.issuer,process.env.SESSION_SECRET);
            const response=await fetch(url,{method:'POST',headers:{apikey:cfg.key,'Content-Type':'application/json'},body:JSON.stringify({email,password,data:{rb_registration_intent:intent}}),signal:AbortSignal.timeout(8000)});
            if(!response.ok)return sendAuthPage(res,'message',{status:503,title:'Registration unavailable',body:'Registration could not be completed. Try again later or sign in.'});
            const result=await response.json();
            // An access token/confirmed timestamp in response means confirmation was skipped.
            if(result.access_token||result.session||result.email_confirmed_at||result.user?.email_confirmed_at)return pending(res,503);
            return sendAuthPage(res,'verify');
        }catch(_){return pending(res,503);}
    });
    app.get('/onboard/confirm',async(req,res)=>{
        return await ready(employeeConfig(),pool)?sendAuthPage(res,'confirm'):pending(res,503);
    });
    app.post('/onboard/confirm',json,async(req,res)=>{
        const cfg=employeeConfig();
        const token=(req.get('authorization')||'').match(/^Bearer ([A-Za-z0-9._-]{1,8192})$/)?.[1];
        if(!token)return res.sendStatus(401);
        try{
            if(!registrationConfigured())return res.sendStatus(503);
            if(await countAttempt(loginBucket(req.ip))>5)return res.sendStatus(429);
            const result=await finishRegistration(cfg,token,pool,enroll);
            return result.status===200?res.json({ok:true}):res.sendStatus(result.status);
        }catch(_){return res.sendStatus(503);}
    });
}
module.exports={registrationConfigured,ready,createIntent,readIntent,verifiedIdentity,finishRegistration,mountPublicRegistration,PREFLIGHT_SQL};
