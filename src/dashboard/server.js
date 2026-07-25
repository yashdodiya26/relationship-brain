require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const { Groq } = require('groq-sdk');
const { google } = require('googleapis');
const multer = require('multer');
const { getAuthedClient } = require('../gmail/authClient');
const { sendWhatsAppMessage } = require('../services/whatsappService');

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY || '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' });

app.use(cors());
app.use(express.json());
app.use(express.static('src/dashboard/public'));

const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});

/* =========================
   AI AUDIT ENDPOINT
========================= */
app.post('/api/audit', async (req, res) => {
    const { query } = req.body;
    try {
        const msgs = await pool.query(
            "SELECT raw_text, subject, message_ts FROM messages ORDER BY message_ts DESC LIMIT 10"
        );

        const prompt = `Tum ek expert assistant ho. User ki query hai: "${query}". 
                     Hamare paas ye recent messages hain: ${JSON.stringify(msgs.rows)}. 
                     Is data ke basis par user ko sahi jawab aur summary do.`;

        const chatCompletion = await groq.chat.completions.create({
            messages: [{ role: "user", content: prompt }],
            model: "llama-3.1-8b-instant",
        });

        res.json({ 
            meta: { clientName: "Relationship Brain", timeWindow: "Recent" },
            report: chatCompletion.choices[0].message.content 
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Audit fail ho gaya: " + err.message });
    }
});

/* =========================
   SUMMARY
========================= */
app.get('/api/summary', async (req, res) => {
    try {
        const [pending, overdue, meetings, clients, messages] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS count FROM tasks WHERE status <> 'done'`),
            pool.query(`SELECT COUNT(*)::int AS count FROM tasks WHERE status = 'overdue'`),
            pool.query(`SELECT COUNT(*)::int AS count FROM meetings WHERE meeting_datetime >= NOW()`),
            pool.query(`SELECT COUNT(*)::int AS count FROM clients`),
            pool.query(`SELECT COUNT(*)::int AS count FROM messages`)
        ]);

        res.json({
            pending: pending.rows[0].count,
            overdue: overdue.rows[0].count,
            upcomingMeetings: meetings.rows[0].count,
            clients: clients.rows[0].count,
            totalMessages: messages.rows[0].count,
            lastSync: new Date().toISOString()
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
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
            JOIN clients c ON c.id = t.client_id
            WHERE t.status <> 'done'
            ORDER BY t.due_date NULLS LAST;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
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
            JOIN clients c ON c.id = m.client_id
            WHERE m.meeting_datetime >= NOW() - interval '1 day'
            ORDER BY m.meeting_datetime ASC;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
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
                   (SELECT COUNT(*) FROM tasks t WHERE t.client_id = c.id AND t.status <> 'done')::int AS open_tasks
            FROM clients c
            LEFT JOIN messages m ON m.client_id = c.id
            GROUP BY c.id, c.name, c.email, c.phone, c.tags, c.created_at
            ORDER BY last_contact DESC NULLS LAST;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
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
            ORDER BY m.message_ts DESC
            LIMIT 50;
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

/* =========================
   UNIFIED INBOX & SEND APIs
========================= */
app.get('/api/conversations', async (req, res) => {
    try {
        let { channel } = req.query; 
        if (channel === 'email') {
            channel = 'gmail';
        }

        let query = `
            SELECT 
                COALESCE(c.name, m.subject, m.sender_email, 'Unknown Sender') AS sender_email, 
                m.channel, 
                MAX(m.message_ts) AS last_time, 
                COUNT(m.*)::int AS total_msgs
            FROM messages m
            LEFT JOIN clients c ON m.client_id = c.id
        `;
        let params = [];
        if (channel) {
            query += ` WHERE m.channel = $1 `;
            params.push(channel);
        }
        query += ` GROUP BY COALESCE(c.name, m.subject, m.sender_email, 'Unknown Sender'), m.channel ORDER BY last_time DESC`;

        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/conversations/:sender', async (req, res) => {
    try {
        const sender = decodeURIComponent(req.params.sender);
        const result = await pool.query(
            `SELECT m.* FROM messages m 
             LEFT JOIN clients c ON m.client_id = c.id 
             WHERE m.sender_email = $1 OR m.subject = $1 OR c.name = $1 
             ORDER BY m.message_ts ASC`,
            [sender]
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/whatsapp/send', async (req, res) => {
    try {
        const { phone, message } = req.body;
        if (!phone || !message) {
            return res.status(400).json({ error: "Phone and message are required" });
        }

        if (typeof sendWhatsAppMessage === 'function') {
            await sendWhatsAppMessage(phone, message);
        }

        await pool.query(
            "INSERT INTO messages (sender_email, raw_text, subject, channel, direction, message_ts) VALUES ($1, $2, $3, $4, $5, NOW())",
            [phone, message, "Outgoing WhatsApp", "whatsapp", "outgoing"]
        );

        res.json({ success: true, message: "WhatsApp message sent successfully!" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Failed to send WhatsApp: " + err.message });
    }
});

/* =========================
   GMAIL SEND API (Subject, CC, BCC, Attachments)
========================= */
app.post('/api/gmail/send', upload.array('attachments'), async (req, res) => {
    try {
        let { to, cc, bcc, subject, message } = req.body;
        if (!to || !message) {
            return res.status(400).json({ error: "Recipient (to) and message are required" });
        }

        const cleanEmail = (str) => {
            if (!str) return '';
            const match = str.match(/<(.+)>/);
            return match ? match[1].trim() : str.trim();
        };

        to = cleanEmail(to);
        const cleanCc = cleanEmail(cc);
        const cleanBcc = cleanEmail(bcc);
        const emailSubject = subject || 'No Subject';

        const auth = getAuthedClient();
        const gmail = google.gmail({ version: 'v1', auth });

        const utf8Subject = `=?utf-8?B?${Buffer.from(emailSubject).toString('base64')}?=`;
        const boundary = "foo_bar_baz";
        const hasAttachments = req.files && req.files.length > 0;

        let emailLines = [
            `To: ${to}`,
            cleanCc ? `Cc: ${cleanCc}` : '',
            cleanBcc ? `Bcc: ${cleanBcc}` : '',
            `Subject: ${utf8Subject}`,
            'MIME-Version: 1.0'
        ];

        if (hasAttachments) {
            emailLines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`);
            emailLines.push('Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: 7bit', '', message);

            for (const file of req.files) {
                const base64Data = file.buffer.toString('base64');
                emailLines.push(
                    `\r\n--${boundary}`,
                    `Content-Type: ${file.mimetype}; name="${file.originalname}"`,
                    `Content-Disposition: attachment; filename="${file.originalname}"`,
                    'Content-Transfer-Encoding: base64',
                    '',
                    base64Data
                );
            }
            emailLines.push(`\r\n--${boundary}--`);
        } else {
            emailLines.push('Content-Type: text/plain; charset="UTF-8"', '', message);
        }

        const rawEmail = emailLines.filter(line => line !== '').join('\r\n');
        const encodedEmail = Buffer.from(rawEmail).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

        await gmail.users.messages.send({
            userId: 'me',
            requestBody: { raw: encodedEmail }
        });

        await pool.query(
            "INSERT INTO messages (sender_email, raw_text, subject, channel, direction, message_ts) VALUES ($1, $2, $3, $4, $5, NOW())",
            [to, message, emailSubject, 'gmail', 'outgoing']
        );

        res.json({ success: true, message: "Email sent successfully!" });
    } catch (err) {
        console.error("Gmail send error:", err);
        res.status(500).json({ error: "Failed to send email: " + err.message });
    }
});

const PORT = process.env.DASHBOARD_PORT || 4000;
app.listen(PORT, () => {
    console.log(`Dashboard running at http://localhost:${PORT}`);
});
