require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const { Groq } = require('groq-sdk');

const app = express();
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
            LEFT JOIN clients c ON c.id = t.client_id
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
            LEFT JOIN clients c ON c.id = m.client_id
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
            WHERE m.sender_email NOT LIKE '%status@broadcast%'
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
   UNIFIED AUDIT CONVERSATIONS APIs
========================= */
app.get('/api/conversations', async (req, res) => {
    try {
        let { channel } = req.query; 
        if (channel === 'email') {
            channel = 'gmail';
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
            WHERE 1=1
        `;
        let params = [];
        if (channel) {
            query += ` AND m.channel = $1 `;
            params.push(channel);
        }

        // WhatsApp ke liye extra filters sirf tabhi lagen jab channel whatsapp ho, gmail par na lagen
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
             WHERE (m.sender_email = $1 OR c.name = $1 OR m.subject = $1 OR ('Contact (' || SPLIT_PART(m.sender_email, '@', 1) || ')') = $1)
               AND (
                   m.channel != 'whatsapp' OR (
                       m.sender_email NOT LIKE '%status@broadcast%'
                       AND m.sender_email NOT LIKE '%@newsletter%'
                       AND m.sender_email NOT LIKE '%@g.us%'
                   )
               )
             ORDER BY m.message_ts ASC`,
            [sender]
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.DASHBOARD_PORT || 4000;
app.listen(PORT, () => {
    console.log(`Audit Dashboard server running at http://localhost:${PORT}`);
});
