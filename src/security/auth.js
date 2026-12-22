// Minimal, dependency-free login for the dashboard: one shared password -> signed, expiring session cookie.
const crypto = require('crypto');

const COOKIE = 'rb_session';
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
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
}

function cookieString(name, value, maxAgeMs) {
    const secure = (process.env.PUBLIC_BASE_URL || '').startsWith('https://') ? '; Secure' : '';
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
    if (!exp || !sig || Number(exp) < Date.now()) return false;
    return safeEqual(sig, sign('s' + exp));
}

function securityHeaders(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if ((process.env.PUBLIC_BASE_URL || '').startsWith('https://')) {
        res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    }
    next();
}

const PUBLIC_PATHS = new Set(['/login', '/healthz']);

function requireAuth(req, res, next) {
    if (PUBLIC_PATHS.has(req.path) || hasSession(req)) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Login required' });
    return res.redirect('/login');
}

// --- login / logout routes -------------------------------------------------
const attempts = new Map(); // ip -> { count, resetAt }
function tooManyAttempts(ip) {
    const now = Date.now();
    const rec = attempts.get(ip);
    if (!rec || rec.resetAt < now) { attempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 }); return false; }
    rec.count += 1;
    return rec.count > 5;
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
    app.get('/healthz', (req, res) => res.json({ ok: true }));
    app.get('/login', (req, res) => res.type('html').send(loginPage('')));
    app.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
        if (tooManyAttempts(req.ip)) return res.status(429).type('html').send(loginPage('Bahut zyada koshish. 15 minute baad try karo.'));
        const expected = process.env.DASHBOARD_PASSWORD || '';
        if (expected && safeEqual(req.body.password || '', expected)) {
            attempts.delete(req.ip);
            issueSession(res);
            return res.redirect('/');
        }
        return res.status(401).type('html').send(loginPage('Galat password.'));
    });
    app.post('/logout', (req, res) => {
        res.append('Set-Cookie', cookieString(COOKIE, '', 0));
        res.redirect('/login');
    });
}

module.exports = { sign, safeEqual, parseCookies, cookieString, securityHeaders, requireAuth, mountAuthRoutes, secret };
