require('dotenv').config();
const path = require('path');
const express = require('express');
const pool = require('../db/pool');

const app = express();
const PORT = process.env.DASHBOARD_PORT || 4000;

app.use(express.static(path.join(__dirname, 'public')));

// Overall counts for the top status strip
app.get('/api/summary', async (req, res) => {
    try {
        const [pending, overdue, meetings, clients] = await Promise.all([
            pool.query(`SELECT COUNT(*) FROM tasks WHERE status = 'pending' AND due_date >= CURRENT_DATE`),
            pool.query(`SELECT COUNT(*) FROM tasks WHERE status = 'pending' AND due_date < CURRENT_DATE`),
            pool.query(`SELECT COUNT(*) FROM meetings WHERE meeting_datetime >= now()`),
            pool.query(`SELECT COUNT(*) FROM clients`),
        ]);
        const lastSync = await pool.query(`SELECT MAX(created_at) AS last FROM messages`);

        res.json({
            pending: parseInt(pending.rows[0].count, 10),
            overdue: parseInt(overdue.rows[0].count, 10),
            upcomingMeetings: parseInt(meetings.rows[0].count, 10),
            clients: parseInt(clients.rows[0].count, 10),
            lastSync: lastSync.rows[0].last,
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to load summary' });
    }
});

// Tasks list, most urgent first
app.get('/api/tasks', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT tasks.*, clients.name AS client_name, clients.email AS client_email
            FROM tasks
            JOIN clients ON clients.id = tasks.client_id
            WHERE tasks.status != 'done'
            ORDER BY tasks.due_date ASC
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to load tasks' });
    }
});

// Mark a task done
app.post('/api/tasks/:id/done', express.json(), async (req, res) => {
    try {
        await pool.query(`UPDATE tasks SET status = 'done', completed_at = now() WHERE id = $1`, [req.params.id]);
        res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to update task' });
    }
});

// Upcoming meetings
app.get('/api/meetings', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT meetings.*, clients.name AS client_name, clients.email AS client_email
            FROM meetings
            JOIN clients ON clients.id = meetings.client_id
            WHERE meetings.meeting_datetime >= now() - interval '1 day'
            ORDER BY meetings.meeting_datetime ASC
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to load meetings' });
    }
});

// Client list with basic stats, for the side feed
app.get('/api/clients', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT
                clients.id, clients.name, clients.email,
                COUNT(DISTINCT messages.id) AS message_count,
                COUNT(DISTINCT tasks.id) FILTER (WHERE tasks.status != 'done') AS open_tasks,
                MAX(messages.message_ts) AS last_contact
            FROM clients
            LEFT JOIN messages ON messages.client_id = clients.id
            LEFT JOIN tasks ON tasks.client_id = clients.id
            GROUP BY clients.id
            ORDER BY last_contact DESC NULLS LAST
        `);
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to load clients' });
    }
});

app.listen(PORT, () => {
    console.log(`Dashboard running at http://localhost:${PORT}`);
});
