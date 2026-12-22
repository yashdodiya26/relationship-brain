// Minimal, dependency-free login for the dashboard: one shared password -> signed, expiring session cookie.
const crypto = require('crypto');
const pool = require('../db/pool');

const COOKIE = 'rb_session';
const EMPLOYEE_COOKIE = 'rb_employee_access';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function secret() {
    const s = process.env.SESSION_SECRET;
    if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set to a random string of 32+ characters.');
    return s;
}

function sign(value) {
    return crypto.createHmac('sha256', secret()).update(value).digest('base64url');
}

function safeEqual(a, b) {
    const ha = crypto.createHash('sha256').update(String(a)).digest();
    const hb = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(req) {
    const out = Object.create(null);
    for (const part of (req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) {
            try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { /* Ignore malformed cookies. */ }
        }
    }
    return out;
}

function cookieString(name, value, maxAgeMs) {
    const secure = (process.env.VERCEL || (process.env.PUBLIC_BASE_URL || '').startsWith('https://')) ? '; Secure' : '';
    return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`;
}

function issueSession(res) {
    const exp = Date.now() + SESSION_TTL_MS;
    res.append('Set-Cookie', cookieString(COOKIE, `${exp}.${sign('s' + exp)}`, SESSION_TTL_MS));
}

function hasSession(req) {
    const raw = parseCookies(req)[COOKIE];
    if (!raw) return false;
    const [exp, sig] = raw.split('.');
    const expires = Number(exp);
    if (!exp || !sig || !Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now()+SESSION_TTL_MS+60000) return false;
    return safeEqual(sig, sign('s' + exp));
}

function securityHeaders(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    // Keep same-origin form POST Origin intact; never send referrers to other origins.
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    if ((process.env.PUBLIC_BASE_URL || '').startsWith('https://')) {
        res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    }
    next();
}

const PUBLIC_PATHS = new Set(['/login', '/healthz']);

function employeeConfig() {
    if(process.env.EMPLOYEE_AUTH_ENABLED!=='true') return null;
    const base=(process.env.SUPABASE_URL||'').replace(/\/+$/,'');
    const key=process.env.SUPABASE_PUBLISHABLE_KEY;
    if(!base.startsWith('https://')||!key) return null;
    return {base,key,issuer:base+'/auth/v1'};
}
async function verifiedMembership(token) {
    const cfg=employeeConfig();
    if(!cfg || !token || token.length>8192) return null;
    const response=await fetch(cfg.base+'/auth/v1/user',{headers:{apikey:cfg.key,Authorization:'Bearer '+token},signal:AbortSignal.timeout(6000)});
    if(!response.ok) return null;
    const user=await response.json();
    if(!user.id||!user.email_confirmed_at) return null;
    const {rows}=await pool.systemQuery(
        'SELECT o.id,o.name,m.role FROM rb_private.organization_members m JOIN public.organizations o ON o.id=m.organization_id WHERE m.identity_issuer=$1 AND m.identity_subject=$2',
        [cfg.issuer,user.id]);
    // Until workspace selection is implemented, ambiguous or absent membership is denied.
    return rows.length===1 ? {...rows[0],legacy:false} : null;
}
async function requireAuth(req,res,next) {
    if(PUBLIC_PATHS.has(req.path)) return next();
    try {
        const employeeToken=parseCookies(req)[EMPLOYEE_COOKIE];
        const workspace=employeeToken ? await verifiedMembership(employeeToken) : hasSession(req) ? await pool.defaultWorkspace() : null;
        if(workspace) {
            req.workspace=workspace;
            return pool.runInWorkspace(workspace,next);
        }
    } catch(err) {console.error('[security] identity verification unavailable:',err.code||'unknown');return res.status(503).json({error:'Authentication temporarily unavailable'});}
    if(req.path.startsWith('/api/'))return res.status(401).json({error:'Login required'});
    return res.redirect('/login');
}

// --- login / logout routes -------------------------------------------------
// Persist counters across serverless instances. The bucket is an HMAC, not a raw IP.
function loginBucket(ip) { return sign('login-rate:' + String(ip || 'unknown')); }

async function countAttempt(bucket) {
    const {rows} = await pool.systemQuery(
        "INSERT INTO rb_private.login_attempts(bucket,attempts,reset_at) VALUES($1,1,now()+interval '15 minutes') ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN login_attempts.reset_at<=now() THEN 1 ELSE LEAST(login_attempts.attempts+1,6) END, reset_at=CASE WHEN login_attempts.reset_at<=now() THEN now()+interval '15 minutes' ELSE login_attempts.reset_at END RETURNING attempts",
        [bucket]);
    return Number(rows[0].attempts);
}

async function auditSecurityEvent(event) {
    try { await pool.systemQuery('INSERT INTO rb_private.security_events(event_type) VALUES($1)',[event]); }
    catch (err) { console.warn('[security] audit write failed:',err.code || 'unknown'); }
}

// Reject browser cross-origin writes before any state-changing routes run.
function requireSameOriginForWrites(req,res,next) {
    if (['GET','HEAD','OPTIONS'].includes(req.method)) return next();
    const origin=req.get('origin');
    const site=req.get('sec-fetch-site');
    const reject=(reason,message='Cross-origin request denied')=>{
        // Log only a fixed reason code, never credentials, tokens or header values.
        console.warn('[security] origin denied:',reason);
        return res.status(403).json({error:message});
    };
    if(site==='cross-site') return reject('cross_site');
    if(origin==='null') return reject('opaque_origin');
    if(origin) {
        try {
            const url=new URL(origin);
            const configured=String(process.env.PUBLIC_BASE_URL||'').trim();
            const httpsRequired=!!process.env.VERCEL || configured.startsWith('https://');
            if(origin!==url.origin || (httpsRequired?url.protocol!=='https:':!['http:','https:'].includes(url.protocol))) return reject('invalid_origin');
            // Vercel/proxies may rewrite the Host header. Match the exact, server-
            // configured public origin when available rather than trusting forwarded headers.
            if(configured) {
                const canonical=new URL(configured);
                if(!['http:','https:'].includes(canonical.protocol) || (httpsRequired && canonical.protocol!=='https:')) return reject('invalid_public_base');
                if(url.origin===canonical.origin) return next();
                return reject('origin_mismatch');
            }
            // Local/development fallback when no canonical public URL is configured.
            if(url.host===req.get('host')) return next();
        } catch (_) {return reject('malformed_origin');}
        return reject('origin_mismatch');
    }
    if(site==='same-origin') return next();
    return reject('missing_origin','Request origin required');
}

function loginPage(error) {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Relationship Brain - Login</title>
<style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#f4f5f7;margin:0}
form{background:#fff;padding:32px;border-radius:12px;box-shadow:0 2px 12px #0001;width:320px}
h1{font-size:20px;margin:0 0 16px}input,button{width:100%;padding:10px;font-size:15px;box-sizing:border-box;margin-top:10px}
button{background:#1a73e8;color:#fff;border:0;border-radius:6px;cursor:pointer}.err{color:#c62828;font-size:14px;margin-top:8px}</style></head>
<body><form method="post" action="/login"><h1>Relationship Brain</h1>
<input type="password" name="password" placeholder="Password" autofocus required>
<button type="submit">Login</button>${error ? `<div class="err">${error}</div>` : ''}</form></body></html>`;
}

function mountAuthRoutes(app, express) {
    require('./onboarding').mountOnboardingRoutes(app,express,{employeeConfig,countAttempt,loginBucket});
    app.get('/healthz', (req, res) => res.json({ ok: true }));
    app.get('/login', (req, res) => res.type('html').send(loginPage('')));
    app.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
        const bucket=loginBucket(req.ip);
        try {
            // Remove stale counters without retaining raw network identifiers.
            await pool.systemQuery("DELETE FROM rb_private.login_attempts WHERE reset_at < now()-interval '1 day'");
            if(await countAttempt(bucket)>5) {
                await auditSecurityEvent('login_throttled');
                return res.status(429).type('html').send(loginPage('Too many attempts. Try again in 15 minutes.'));
            }
            const expected=process.env.DASHBOARD_PASSWORD||'';
            if(expected && safeEqual(req.body.password||'',expected)) {
                await pool.systemQuery("DELETE FROM rb_private.login_attempts WHERE bucket=$1",[bucket]);
                await auditSecurityEvent('login_success');
                res.append('Set-Cookie',cookieString(EMPLOYEE_COOKIE,'',0));
                issueSession(res);
                return res.redirect('/');
            }
            await auditSecurityEvent('login_failure');
            return res.status(401).type('html').send(loginPage('Incorrect password.'));
        } catch(err) {
            console.error('[security] login protection unavailable:',err.code||'unknown');
            return res.status(503).type('html').send(loginPage('Login temporarily unavailable. Try again shortly.'));
        }
    });
    // Disabled by default; requires explicit configuration and a verified membership.
    app.get('/employee/login',(req,res)=>{
        if(!employeeConfig())return res.sendStatus(404);
        res.type('html').send('<!doctype html><html><meta charset="utf-8"><title>Employee login</title><body><h1>Relationship Brain employee login</h1><form method="post"><label>Email <input type="email" name="email" required autocomplete="username"></label><label>Password <input type="password" name="password" required autocomplete="current-password"></label><button>Sign in</button></form></body></html>');
    });
    app.post('/employee/login',express.urlencoded({extended:false,limit:'4kb'}),async(req,res)=>{
        const cfg=employeeConfig();
        if(!cfg)return res.sendStatus(404);
        try {
            if(await countAttempt(loginBucket(req.ip))>5)return res.sendStatus(429);
            const response=await fetch(cfg.base+'/auth/v1/token?grant_type=password',{
                method:'POST',headers:{apikey:cfg.key,'Content-Type':'application/json'},
                body:JSON.stringify({email:String(req.body.email||''),password:String(req.body.password||'')}),
                signal:AbortSignal.timeout(6000)
            });
            if(!response.ok)return res.status(401).send('Sign-in failed.');
            const data=await response.json();
            const workspace=await verifiedMembership(data.access_token);
            if(!workspace)return res.status(403).send('No verified workspace membership.');
            const ttl=Math.min(3600,Number(data.expires_in)||0)*1000;
            if(ttl<=0)return res.sendStatus(401);
            await pool.systemQuery("DELETE FROM rb_private.login_attempts WHERE bucket=$1",[loginBucket(req.ip)]);
            await auditSecurityEvent('login_success');
            res.append('Set-Cookie',cookieString(COOKIE,'',0));
            res.append('Set-Cookie',cookieString(EMPLOYEE_COOKIE,data.access_token,ttl));
            res.redirect('/');
        } catch(err){console.error('[security] employee login unavailable:',err.code||'unknown');res.status(503).send('Sign-in unavailable.');}
    });
    app.post('/logout', async (req, res) => {
        if(hasSession(req)) await auditSecurityEvent('logout');
        res.append('Set-Cookie', cookieString(COOKIE, '', 0));
        res.append('Set-Cookie', cookieString(EMPLOYEE_COOKIE, '', 0));
        res.redirect('/login');
    });
}

module.exports = { sign, safeEqual, parseCookies, cookieString, securityHeaders, requireAuth, mountAuthRoutes, secret, requireSameOriginForWrites, auditSecurityEvent };
