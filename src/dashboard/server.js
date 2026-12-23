require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const pool = require('../db/pool');
const { runGmailSync, runScheduledGmailSync } = require('../services/ingest');
const { getAuthClientForAccount } = require('../gmail/accounts');
const { fetchGmailAttachment } = require('../gmail/fetchMessages');
const { securityHeaders, requireAuth, mountAuthRoutes, secret, safeEqual, requireSameOriginForWrites } = require('../security/auth');
const { createConnectRouter } = require('../routes/connect');
const { visibleMessage, visibleSource, visibleClient } = require('./mailVisibility');

// Fail closed: refuse to start without login configured.
if (!process.env.DASHBOARD_PASSWORD || process.env.DASHBOARD_PASSWORD.length < 10) {
    console.error('DASHBOARD_PASSWORD must be set (10+ characters). See .env.example.');
    process.exit(1);
}
secret(); // throws if SESSION_SECRET is missing/short

const app = express();
app.set('trust proxy', 1); // behind nginx/caddy/ALB so req.ip and secure cookies work
app.disable('x-powered-by');

app.use(securityHeaders);
app.use(requireSameOriginForWrites);
// Same-origin dashboard needs no CORS. Allow other origins only if explicitly listed.
if (process.env.CORS_ORIGINS) {
    app.use(cors({ origin: process.env.CORS_ORIGINS.split(',').map((s) => s.trim()), credentials: true }));
}
mountAuthRoutes(app, express);

// Scheduled Gmail sync. Vercel Cron (or any external pinger) calls this with: Authorization: Bearer <CRON_SECRET>
app.get('/api/cron/sync', async (req, res) => {
    const expected = process.env.CRON_SECRET;
    const given = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!expected || expected.length < 16 || !safeEqual(given, expected)) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    try {
        const result = await runScheduledGmailSync();
        res.status(result.errors ? 502 : 200).json({ ok: result.errors === 0, ...result });
    } catch (err) {
        console.error('[cron] sync failed:', err.message);
        res.status(500).json({ error: 'Sync failed' });
    }
});

app.use(requireAuth);               // everything below needs a valid session
app.use(express.json({ limit: '50kb' }));
app.get('/api/workspace',(req,res)=>res.json({id:req.workspace.id,name:req.workspace.name,role:req.workspace.role,legacy:req.workspace.legacy}));
require('../security/onboarding').mountInviteRoutes(app);
app.use((req,res,next)=>{
    const restricted=req.path.startsWith('/connect')||req.path==='/oauth2callback'||req.path==='/oauth2callback/zoho-mcp'||req.path==='/api/sync/gmail';
    if(restricted&&!['owner','admin'].includes(req.workspace?.role))return res.status(403).json({error:'Workspace administrator required'});
    next();
});

// Manual Gmail sync is session-authenticated and same-origin only. Never expose CRON_SECRET to the browser.
const manualSyncByWorkspace = new Map();
app.post('/api/sync/gmail', async (req, res) => {
    const origin = req.get('origin');
    let sameOrigin = false;
    try { sameOrigin = !!origin && new URL(origin).host === req.get('host'); } catch (_) {}
    if (!sameOrigin) {
        return res.status(403).json({ error: 'Request origin not allowed.' });
    }
    const workspaceId=req.workspace.id;
    const syncState=manualSyncByWorkspace.get(workspaceId)||{inFlight:null,lastStarted:0};
    if (syncState.inFlight) return res.status(409).json({ error: 'Gmail sync is already running.' });
    if (Date.now() - syncState.lastStarted < 15000) {
        return res.status(429).json({ error: 'Please wait a few seconds before syncing again.' });
    }

    syncState.lastStarted=Date.now();
    syncState.inFlight=runGmailSync();
    manualSyncByWorkspace.set(workspaceId,syncState);
    try {
        const result = await syncState.inFlight;
        res.json({ ok: result.errors === 0, ...result });
    } catch (err) {
        console.error('[manual-sync] Gmail sync failed:', err.message);
        res.status(500).json({ error: 'Gmail sync failed. Check the server logs.' });
    } finally {
        syncState.inFlight=null;
        for(const [key,value] of manualSyncByWorkspace)if(!value.inFlight && Date.now()-value.lastStarted>60000)manualSyncByWorkspace.delete(key);
    }
});

// Zoho's registered OAuth redirect uses the production URL; the test flow never imports mail.
app.use('/connect/zoho-mcp', express.urlencoded({ extended: false, limit: '2kb' }));
require('../routes/zoho-mcp').mountZohoMcp(app, pool);
app.use(createConnectRouter());
app.use(express.static(path.join(__dirname, 'public')));

// Gmail-specific routes, all behind the existing dashboard login.
app.get('/api/gmail/status', async (req,res) => {
    try {
        const {rows}=await pool.query("SELECT id,email,status,last_sync_at,sync_error,COALESCE(sync_state->>'pageToken','')<>'' AS pending,COALESCE(sync_lease_until>now(),false) AS busy FROM email_accounts WHERE provider='gmail' ORDER BY id");
        res.json(rows);
    } catch (_) {res.status(500).json({error:'Could not load Gmail status'});}
});

app.get('/api/gmail/threads', async (req,res) => {
    try {
        const {rows}=await pool.query(
            `SELECT email_account_id, COALESCE(gmail_thread_id,'legacy:'||id::text) AS thread_id, (array_agg(subject ORDER BY message_ts DESC NULLS LAST,id DESC))[1] AS subject, (array_agg(sender_email ORDER BY message_ts DESC NULLS LAST,id DESC))[1] AS sender_email, MAX(message_ts) AS last_time, count(*)::int AS total_msgs FROM messages m WHERE channel='gmail' AND ${visibleMessage('m')} GROUP BY email_account_id,COALESCE(gmail_thread_id,'legacy:'||id::text) ORDER BY last_time DESC NULLS LAST LIMIT 200`);
        res.json(rows);
    } catch (_) {res.status(500).json({error:'Could not load Gmail threads'});}
});

app.get('/api/gmail/threads/:thread', async (req,res) => {
    const account = Number(req.query.account);
    if(!Number.isSafeInteger(account)||account<=0||account>2147483647) return res.status(400).json({error:'Invalid mailbox'});
    try {
        const {rows}=await pool.query(
            `SELECT id,subject,sender_email,direction,raw_text,html_body,message_ts,gmail_metadata FROM messages m WHERE channel='gmail' AND email_account_id = $1::integer AND ${visibleMessage('m')} AND COALESCE(gmail_thread_id,'legacy:'||id::text)=$2 ORDER BY message_ts ASC NULLS LAST,id ASC`,
            [account,req.params.thread]);
        res.json(rows.map(row=>({...row,gmail_metadata:row.gmail_metadata?{...row.gmail_metadata,attachments:(row.gmail_metadata.attachments||[]).map(({filename,size,mimeType})=>({filename,size,mimeType}))}:null})));
    } catch (_) {res.status(500).json({error:'Could not load Gmail thread'});}
});

app.get('/api/gmail/messages/:id/attachments/:index', async (req,res) => {
    const id=Number(req.params.id), index=Number(req.params.index);
    if(!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(index)||index<0) return res.sendStatus(400);
    try {
        const {rows}=await pool.query("SELECT m.external_id,m.email_account_id,m.gmail_metadata FROM messages m JOIN email_accounts a ON a.id=m.email_account_id AND a.organization_id=m.organization_id WHERE m.id=$1 AND m.channel='gmail' AND a.provider='gmail' AND a.status='active'",[id]);
        const msg=rows[0], attachment=msg?.gmail_metadata?.attachments?.[index];
        if(!attachment) return res.sendStatus(404);
        const limit=3*1024*1024;
        if(attachment.size>limit) return res.status(413).send('Attachment exceeds 3 MB. Open the original email in Gmail.');
        const buffer=await fetchGmailAttachment(msg.external_id,attachment,await getAuthClientForAccount(msg.email_account_id));
        if(buffer.length>limit) return res.status(413).send('Attachment exceeds 3 MB. Open the original email in Gmail.');
        res.set('Cache-Control','private, no-store');
        res.attachment(String(attachment.filename||'attachment').replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,180));
        res.type('application/octet-stream');
        res.send(buffer);
    } catch (_) {res.status(502).send('Attachment unavailable.');}
});

/* =========================
   AI AUDIT ENDPOINT
========================= */
// Retain the authenticated endpoint for compatibility without sending any data externally.
app.post('/api/audit', (req, res) => {
    res.status(503).json({ error: 'AI audit is currently disabled.' });
});

/* =========================
   SUMMARY
========================= */
app.get('/api/summary', async (req, res) => {
    try {
        const [pending, overdue, meetings, clients, messages] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS count FROM tasks t WHERE status <> 'done' AND ${visibleSource('t')}`),
            pool.query(`SELECT COUNT(*)::int AS count FROM tasks t WHERE status = 'overdue' AND ${visibleSource('t')}`),
            pool.query(`SELECT COUNT(*)::int AS count FROM meetings m WHERE meeting_datetime >= NOW() AND ${visibleSource('m')}`),
            pool.query(`SELECT COUNT(*)::int AS count FROM clients c WHERE ${visibleClient('c')}`),
            pool.query(`SELECT COUNT(*)::int AS count FROM messages m WHERE ${visibleMessage('m')}`),
        ]);
        res.json({
            pending: pending.rows[0].count,
            overdue: overdue.rows[0].count,
            upcomingMeetings: meetings.rows[0].count,
            clients: clients.rows[0].count,
            totalMessages: messages.rows[0].count,
            lastSync: new Date().toISOString(),
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

/* =========================
   TASKS
========================= */
app.get('/api/tasks', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT t.*, c.name AS client_name
            FROM tasks t
            LEFT JOIN clients c ON c.id = t.client_id
            WHERE t.status <> 'done' AND ${visibleSource('t')}
            ORDER BY t.due_date NULLS LAST;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

/* =========================
   MEETINGS
========================= */
app.get('/api/meetings', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT m.*, c.name AS client_name, c.email AS client_email, m.meeting_datetime AS ist_meeting_time
            FROM meetings m
            LEFT JOIN clients c ON c.id = m.client_id
            WHERE m.meeting_datetime >= NOW() - interval '1 day' AND ${visibleSource('m')}
            ORDER BY m.meeting_datetime ASC;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

/* =========================
   CLIENTS
========================= */
app.get('/api/clients', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT c.id, c.name, c.email, c.phone, c.tags, c.created_at,
                   MAX(m.message_ts) AS last_contact,
                   COUNT(m.id)::int AS message_count,
                   (SELECT COUNT(*) FROM tasks t WHERE t.client_id = c.id AND t.organization_id = c.organization_id AND t.status <> 'done' AND ${visibleSource('t')})::int AS open_tasks
            FROM clients c
            LEFT JOIN messages m ON m.client_id = c.id AND m.organization_id = c.organization_id AND ${visibleMessage('m')}
            WHERE ${visibleClient('c')}
            GROUP BY c.id, c.name, c.email, c.phone, c.tags, c.created_at
            ORDER BY last_contact DESC NULLS LAST;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

/* =========================
   MESSAGES
========================= */
app.get('/api/messages', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT m.id, m.sender_email, m.subject, m.raw_text, m.message_ts, m.client_id, COALESCE(c.name, m.subject) as client_name
            FROM messages m
            LEFT JOIN clients c ON m.client_id = c.id
            WHERE ${visibleMessage('m')} AND COALESCE(m.sender_email, '') NOT LIKE '%status@broadcast%'
            ORDER BY m.message_ts DESC
            LIMIT 50;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

/* =========================
   UNIFIED AUDIT CONVERSATIONS APIs
========================= */
app.get('/api/conversations', async (req, res) => {
    try {
        let { channel } = req.query;
        if (channel === 'email') channel = 'gmail';
        if (channel !== undefined && !['gmail', 'whatsapp', 'zoho'].includes(channel)) {
            return res.status(400).json({ error: 'Invalid channel' });
        }

        if (channel === 'zoho') {
            // Group by the exact stored sender address, never a display name or
            // subject that could merge unrelated customers.
            const result = await pool.query(`
                SELECT m.sender_email, 'zoho' AS channel,
                       MAX(m.message_ts) AS last_time, COUNT(*)::int AS total_msgs
                FROM messages m
                WHERE m.organization_id = $1 AND m.channel = 'zoho'
                  AND m.sender_email IS NOT NULL AND m.sender_email <> ''
                  AND ${visibleMessage('m')}
                GROUP BY m.sender_email
                ORDER BY last_time DESC NULLS LAST, m.sender_email ASC
                LIMIT 200`, [req.workspace.id]);
            return res.json(result.rows);
        }

        let query = `
            SELECT
                CASE
                    WHEN c.name IS NOT NULL THEN c.name
                    WHEN m.sender_email LIKE '%@lid' THEN 'Contact (' || SPLIT_PART(m.sender_email, '@', 1) || ')'
                    ELSE m.sender_email
                END AS sender_email,
                m.channel,
                MAX(m.message_ts) AS last_time,
                COUNT(m.*)::int AS total_msgs
            FROM messages m
            LEFT JOIN clients c ON m.client_id = c.id
            WHERE ${visibleMessage('m')}
        `;
        const params = [];
        if (channel) {
            query += ` AND m.channel = $1 `;
            params.push(channel);
        }
        query += ` AND (
            m.channel != 'whatsapp' OR (
                m.sender_email NOT LIKE '%status@broadcast%'
                AND m.sender_email NOT LIKE '%@newsletter%'
                AND m.sender_email NOT LIKE '%@g.us%'
            )
        )`;
        query += ` GROUP BY
                    CASE
                        WHEN c.name IS NOT NULL THEN c.name
                        WHEN m.sender_email LIKE '%@lid' THEN 'Contact (' || SPLIT_PART(m.sender_email, '@', 1) || ')'
                        ELSE m.sender_email
                    END,
                    m.channel
                   ORDER BY last_time DESC`;

        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

app.get('/api/conversations/:sender', async (req, res) => {
    try {
        const sender = req.params.sender; // Express already URL-decodes params
        let { channel } = req.query;
        if (channel === 'email') channel = 'gmail';
        if (channel !== undefined && !['gmail', 'whatsapp', 'zoho'].includes(channel)) {
            return res.status(400).json({ error: 'Invalid channel' });
        }
        if (channel === 'zoho') {
            if (typeof sender !== 'string' || !sender || sender.length > 1024) {
                return res.status(400).json({ error: 'Invalid sender' });
            }
            // Return only the fields the read-only timeline needs. Plain text
            // rendering avoids loading remote resources from email HTML.
            const result = await pool.query(`
                SELECT m.id, m.sender_email, m.subject, m.direction,
                       m.message_ts, LEFT(m.raw_text, 65536) AS raw_text
                FROM messages m
                WHERE m.organization_id = $1 AND m.channel = 'zoho'
                  AND m.sender_email = $2
                  AND ${visibleMessage('m')}
                ORDER BY m.message_ts DESC NULLS LAST, m.id DESC
                LIMIT 500`, [req.workspace.id, sender]);
            return res.json(result.rows);
        }
        const result = await pool.query(
            `SELECT m.* FROM messages m
             LEFT JOIN clients c ON m.client_id = c.id
             WHERE (m.sender_email = $1 OR c.name = $1 OR m.subject = $1 OR ('Contact (' || SPLIT_PART(m.sender_email, '@', 1) || ')') = $1)
               AND ${visibleMessage('m')}
               AND ($2::text IS NULL OR m.channel=$2)
               AND (
                   m.channel != 'whatsapp' OR (
                       m.sender_email NOT LIKE '%status@broadcast%'
                       AND m.sender_email NOT LIKE '%@newsletter%'
                       AND m.sender_email NOT LIKE '%@g.us%'
                   )
               )
             ORDER BY m.message_ts ASC`,
            [sender, channel ?? null]
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Server error' });
    }
});

module.exports = app; // used by Vercel (api/index.js)

if (require.main === module) {
    const PORT = process.env.DASHBOARD_PORT || 4000;
    const HOST = process.env.DASHBOARD_HOST || '127.0.0.1'; // loopback by default; put nginx/caddy (HTTPS) in front
    app.listen(PORT, HOST, () => {
        console.log(`Dashboard running at http://${HOST}:${PORT}`);
    });
}
