require('dotenv').config();
const fs = require('fs');
const pool = require('../db/pool');
const { fetchNewGmailMessages, fetchGmailMessageBody } = require('../gmail/fetchMessages');
const { TOKEN_PATH } = require('../gmail/authClient');
const { listActiveAccounts, getAuthClientForAccount, markNeedsReconnect, touchLastSync } = require('../gmail/accounts');
const { classifyMessage } = require('../classifier/gemini');
const { findOrCreateClientByEmail } = require('./clientMatcher');
const { createTaskFromClassification } = require('../tasks/taskEngine');
const { createMeetingEvent } = require('./calendarSync');

async function getLastSyncTimestamp(accountId) {
    const res = accountId
        ? await pool.query(`SELECT MAX(message_ts) AS last_ts FROM messages WHERE channel = 'gmail' AND email_account_id = $1`, [accountId])
        : await pool.query(`SELECT MAX(message_ts) AS last_ts FROM messages WHERE channel = 'gmail' AND email_account_id IS NULL`);
    const lastTs = res.rows[0].last_ts;
    // Re-fetch a short overlap so messages arriving close together are not skipped.
    // external_id uniqueness makes the overlap safe to process more than once.
    return lastTs ? Math.max(0, Math.floor(new Date(lastTs).getTime() / 1000) - 300) : null;
}

async function processMessages(messages, accountId) {
    let imported = 0;
    for (const msg of messages) {
        const client = await findOrCreateClientByEmail(msg.fromEmail);
        if (!client) continue;

        const classification = await classifyMessage(msg.rawText);
        // Log ids/intent only - never message content or customer data.
        console.log(`[ingest] msg ${msg.externalId} -> ${classification.intent}`);

        const columns = ['client_id', 'channel', 'direction', 'external_id', 'raw_text', 'html_body', 'subject', 'classified', 'message_ts', 'sender_email'];
        const values = [client.id, msg.channel, msg.direction, msg.externalId, msg.rawText, msg.htmlBody || '', msg.subject, classification, msg.messageTs, msg.fromEmail];
        if (accountId) { columns.push('email_account_id'); values.push(accountId); }

        const placeholders = values.map((_, i) => `$${i + 1}`).join(', ');
        const inserted = await pool.query(
            `INSERT INTO messages (${columns.join(', ')}) VALUES (${placeholders})
             ON CONFLICT (channel, external_id) DO NOTHING RETURNING id`,
            values
        );
        if (inserted.rows.length === 0) continue;
        imported += 1;
        const messageId = inserted.rows[0].id;

        if (classification.intent === 'task_request') {
            await createTaskFromClassification({ clientId: client.id, messageId, classification });
        }
        if (classification.intent === 'meeting_proposal' && classification.meeting_datetime && fs.existsSync(TOKEN_PATH)) {
            // Calendar still uses the legacy token.json (Calendar is not part of one-click connect).
            await createMeetingEvent({ clientId: client.id, messageId, clientName: client.name, meetingIso: classification.meeting_datetime, summary: classification.summary });
        }
    }
    return imported;
}

async function backfillHtmlBodies(accountId, authClient) {
    const pending = await pool.query(
        `SELECT id, external_id FROM messages
         WHERE channel = 'gmail' AND html_body IS NULL
           AND email_account_id IS NOT DISTINCT FROM $1
         ORDER BY message_ts DESC LIMIT 25`,
        [accountId]
    );
    let updated = 0;
    for (const row of pending.rows) {
        try {
            const body = await fetchGmailMessageBody(row.external_id, authClient);
            await pool.query(
                `UPDATE messages
                 SET html_body = $1,
                     raw_text = CASE WHEN COALESCE(raw_text, '') = '' THEN $2 ELSE raw_text END
                 WHERE id = $3 AND html_body IS NULL`,
                [body.htmlBody || '', body.rawText || '', row.id]
            );
            updated += 1;
        } catch (err) {
            console.warn(`[ingest] Could not refresh stored Gmail body ${row.external_id}:`, err.message);
        }
    }
    return updated;
}

async function syncOne(accountId, authClient) {
    const after = await getLastSyncTimestamp(accountId);
    const messages = await fetchNewGmailMessages(after, authClient);
    console.log(`[ingest] ${accountId ? 'account ' + accountId : 'legacy token'}: ${messages.length} new message(s)`);
    const imported = await processMessages(messages, accountId);
    const htmlBackfilled = await backfillHtmlBodies(accountId, authClient);
    if (accountId) await touchLastSync(accountId);
    return { fetched: messages.length, imported, htmlBackfilled };
}

async function runGmailSync() {
    // Safe additive schema upgrade for existing Supabase deployments.
    await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS html_body TEXT');
    let accounts = [];
    const result = { accountsProcessed: 0, fetched: 0, imported: 0, errors: 0 };
    try {
        accounts = await listActiveAccounts();
    } catch (err) {
        result.errors += 1;
        console.warn('[ingest] Could not list connected Gmail accounts:', err.message);
    }

    for (const acc of accounts) {
        try {
            const stats = await syncOne(acc.id, await getAuthClientForAccount(acc.id));
            result.accountsProcessed += 1;
            result.fetched += stats.fetched;
            result.imported += stats.imported;
        } catch (err) {
            result.errors += 1;
            const revoked = /invalid_grant|unauthorized_client|invalid_request/i.test(err.message || '') || err?.response?.data?.error === 'invalid_grant';
            if (revoked) {
                await markNeedsReconnect(acc.id);
                console.error(`[ingest] account ${acc.id} needs reconnect (token revoked/expired).`);
            } else {
                console.error(`[ingest] account ${acc.id} failed:`, err.message);
            }
        }
    }

    if (fs.existsSync(TOKEN_PATH)) {
        try {
            const stats = await syncOne(null, undefined);
            result.fetched += stats.fetched;
            result.imported += stats.imported;
        } catch (err) {
            result.errors += 1;
            console.error('[ingest] legacy sync failed:', err.message);
        }
    }
    console.log('Sync complete.', result);
    return result;
}

async function startApp() {
    console.log('Automation started: Gmail sync every 30 seconds...');
    await runGmailSync().catch((err) => console.error('Initial ingest failed:', err));
    setInterval(() => runGmailSync().catch((err) => console.error('Interval ingest failed:', err)), 30000);
}

if (require.main === module) startApp();

module.exports = { runGmailSync };
