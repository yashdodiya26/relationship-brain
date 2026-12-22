'use strict';

const MAX_ID = 2147483647;
const CHANNELS = new Set(['gmail', 'whatsapp']);
const DATE_SQL = "COALESCE(m.message_ts,m.created_at,'-infinity'::timestamptz)";

class Customer360Error extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function positiveInt(value, max = MAX_ID) {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n <= max ? n : null;
}

function parseOptions(clientId, query = {}) {
    const id = positiveInt(clientId);
    if (!id) throw new Customer360Error(400, 'Invalid client ID');
    const limit = query.limit === undefined ? 25 : positiveInt(query.limit, 100);
    if (!limit) throw new Customer360Error(400, 'Limit must be between 1 and 100');
    const before = query.before === undefined ? null : positiveInt(query.before);
    if (query.before !== undefined && !before) throw new Customer360Error(400, 'Invalid message cursor');
    const channel = query.channel === undefined ? null : query.channel;
    if (channel !== null && !CHANNELS.has(channel)) throw new Customer360Error(400, 'Invalid communication channel');
    return { id, limit, before, channel };
}

async function loadCustomer360(pool, workspace, clientId, query) {
    // No fallback to the default organization: require the authenticated request context.
    if (!workspace?.id || !['owner','admin'].includes(workspace.role) || pool.currentWorkspace()?.id !== workspace.id || pool.currentWorkspace()?.role !== workspace.role) {
        throw new Customer360Error(403, 'Workspace required');
    }
    const { id, limit, before, channel } = parseOptions(clientId, query);
    const scope = [workspace.id, id];
    const profile = await pool.query(
        "SELECT c.id,c.name,c.email,c.phone,c.tags,c.created_at," +
        "(SELECT COUNT(*)::int FROM messages m WHERE m.organization_id=$1 AND m.client_id=c.id) AS message_count," +
        "(SELECT MAX(COALESCE(m.message_ts,m.created_at)) FROM messages m WHERE m.organization_id=$1 AND m.client_id=c.id) AS last_contact," +
        "(SELECT COUNT(*)::int FROM tasks t WHERE t.organization_id=$1 AND t.client_id=c.id AND t.status<>'done') AS open_tasks," +
        "(SELECT COUNT(*)::int FROM meetings s WHERE s.organization_id=$1 AND s.client_id=c.id AND s.meeting_datetime>=now()) AS upcoming_meetings " +
        "FROM clients c WHERE c.organization_id=$1 AND c.id=$2", scope);
    if (!profile.rows.length) throw new Customer360Error(404, 'Client not found');

    if (before !== null) {
        const anchor = await pool.query(
            "SELECT id FROM messages WHERE organization_id=$1 AND client_id=$2 AND id=$3 AND ($4::text IS NULL OR channel=$4)",
            [...scope, before, channel]);
        if (!anchor.rows.length) throw new Customer360Error(400, 'Invalid message cursor');
    }

    const cursorDate = "COALESCE(a.message_ts,a.created_at,'-infinity'::timestamptz)";
    const [messages, tasks, meetings] = await Promise.all([
        pool.query(
            "SELECT m.id,m.channel,m.direction,LEFT(m.subject,500) AS subject,LEFT(m.raw_text,8000) AS text," +
            "COALESCE(char_length(m.raw_text)>8000,false) AS text_truncated,COALESCE(m.message_ts,m.created_at) AS event_at " +
            "FROM messages m WHERE m.organization_id=$1 AND m.client_id=$2 AND ($3::text IS NULL OR m.channel=$3) AND " +
            "($4::int IS NULL OR (" + DATE_SQL + ",m.id) < (SELECT " + cursorDate + ",a.id FROM messages a " +
            "WHERE a.organization_id=$1 AND a.client_id=$2 AND a.id=$4 AND ($3::text IS NULL OR a.channel=$3))) " +
            "ORDER BY " + DATE_SQL + " DESC,m.id DESC LIMIT $5",
            [...scope, channel, before, limit + 1]),
        pool.query("SELECT id,task_type,LEFT(description,2000) AS description,due_date,status,source_message_id FROM tasks " +
            "WHERE organization_id=$1 AND client_id=$2 AND status<>'done' ORDER BY due_date ASC NULLS LAST,id DESC LIMIT 30", scope),
        pool.query("SELECT id,meeting_datetime,source_message_id FROM meetings WHERE organization_id=$1 AND client_id=$2 " +
            "ORDER BY meeting_datetime DESC NULLS LAST,id DESC LIMIT 20", scope)
    ]);
    const items = messages.rows.slice(0, limit);
    return {
        profile: profile.rows[0],
        timeline: { items, next_before: messages.rows.length > limit ? items.at(-1).id : null },
        tasks: tasks.rows,
        meetings: meetings.rows
    };
}

function mountCustomer360(app, pool) {
    app.get('/api/clients/:id/360', async (req, res) => {
        res.set('Cache-Control','private, no-store');
        try {
            const result = await loadCustomer360(pool, req.workspace, req.params.id, req.query);
            res.json(result);
        } catch (err) {
            if (err instanceof Customer360Error) return res.status(err.status).json({error:err.message});
            // Avoid logging customer message content or SQL parameters.
            res.status(503).json({error:'Could not load customer history'});
        }
    });
}

module.exports = { parseOptions, loadCustomer360, mountCustomer360, Customer360Error };
