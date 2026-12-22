// One-click "Connect Gmail" flow:  /connect  ->  Google consent  ->  /oauth2callback  ->  encrypted token saved.
const express = require('express');
const crypto = require('crypto');
const { google } = require('googleapis');
const pool = require('../db/pool');
const { encrypt } = require('../security/crypto');
const { sign, safeEqual, parseCookies, cookieString, auditSecurityEvent } = require('../security/auth');
const { getRefreshToken } = require('../gmail/accounts');

// Least privilege: read-only mail access. (No send, no modify, no calendar.)
const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
const STATE_COOKIE = 'rb_oauth_state';
const STATE_TTL_MS = 10 * 60 * 1000;

const MESSAGES = {
    ok: 'Gmail connect ho gaya. Emails ab import honge.',
    denied: 'Aapne Google par access allow nahi kiya, isliye connect nahi hua.',
    norefresh: 'Google ne permanent access nahi diya. Dobara connect karo aur "Allow" chuno.',
    state: 'Security check fail hua (link purana ho gaya). Dobara try karo.',
    error: 'Connect karte waqt error aaya. Dobara try karo.',
    removed: 'Account disconnect kar diya.',
};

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
        let rows;
        try {
            ({ rows } = await pool.query(
                `SELECT id, email, status, last_sync_at FROM email_accounts WHERE provider = 'gmail' ORDER BY id`
            ));
        } catch (err) {
            console.error('[connect] list failed (migration 005 applied?):', err.message);
            return res.status(500).send('Server error. Migration 005 apply kiya?');
        }
        const note = MESSAGES[req.query.m] ? `<p class="note">${esc(MESSAGES[req.query.m])}</p>` : '';
        const list = rows.length
            ? rows.map((a) => `<li><b>${esc(a.email)}</b> - ${a.status === 'active' ? 'Connected' : '<span class="warn">Reconnect zaroori</span>'}
                 ${a.last_sync_at ? ' (last sync: ' + esc(new Date(a.last_sync_at).toLocaleString()) + ')' : ''}
                 <form method="post" action="/connect/disconnect/${Number(a.id)}" style="display:inline"><button class="link">Disconnect</button></form></li>`).join('')
            : '<li>Abhi koi email connect nahi hai.</li>';
        res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect your email</title><style>body{font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px}
.btn{display:inline-block;background:#1a73e8;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;margin:12px 0}
.note{background:#eef6ff;padding:10px;border-radius:6px}.warn{color:#c62828}li{margin:10px 0}.small{color:#555;font-size:14px}
button.link{background:none;border:0;color:#c62828;cursor:pointer;margin-left:8px}</style></head><body>
<h1>Email connect karo</h1>${note}
<a class="btn" href="/connect/google">Connect Gmail</a>
<p class="small">Hum sirf emails <b>padhte</b> hain. Kuch bhi bhejte, badalte ya delete nahi karte. Aap kabhi bhi disconnect kar sakte ho.</p>
<h3>Connected accounts</h3><ul>${list}</ul><p><a href="/">Dashboard par wapas</a></p></body></html>`);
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
        const id = parseInt(req.params.id, 10);
        try {
            const token = await getRefreshToken(id);
            await oauthClient().revokeToken(token).catch(() => {}); // best effort: revoke at Google too
        } catch (_) { /* already gone or undecryptable */ }
        const removed = await pool.query(`DELETE FROM email_accounts WHERE id = $1`, [id]);
        if (removed.rowCount) await auditSecurityEvent('gmail_disconnected');
        res.redirect('/connect?m=removed');
    });

    return router;
}

module.exports = { createConnectRouter };
