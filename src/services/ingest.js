require('dotenv').config();
const fs = require('fs');
const pool = require('../db/pool');
const { fetchNewGmailMessages } = require('../gmail/fetchMessages');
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
    return lastTs ? Math.floor(new Date(lastTs).getTime() / 1000) : null;
}

async function processMessages(messages, accountId) {
    for (const msg of messages) {
        const client = await findOrCreateClientByEmail(msg.fromEmail);
        if (!client) continue;

        const classification = await classifyMessage(msg.rawText);
        // Log ids/intent only - never message content or customer data.
        console.log(`[ingest] msg ${msg.externalId} -> ${classification.intent}`);

        const columns = ['client_id', 'channel', 'direction', 'external_id', 'raw_text', 'subject', 'classified', 'message_ts', 'sender_email'];
        const values = [client.id, msg.channel, msg.direction, msg.externalId, msg.rawText, msg.subject, classification, msg.messageTs, msg.fromEmail];
        if (accountId) { columns.push('email_account_id'); values.push(accountId); }

        const placeholders = values.map((_, i) => `$${i + 1}`).join(', ');
        const inserted = await pool.query(
            `INSERT INTO messages (${columns.join(', ')}) VALUES (${placeholders})
             ON CONFLICT (channel, external_id) DO NOTHING RETURNING id`,
            values
        );
        if (inserted.rows.length === 0) continue;
        const messageId = inserted.rows[0].id;

        if (classification.intent === 'task_request') {
            await createTaskFromClassification({ clientId: client.id, messageId, classification });
        }
        if (classification.intent === 'meeting_proposal' && classification.meeting_datetime && fs.existsSync(TOKEN_PATH)) {
            // Calendar still uses the legacy token.json (Calendar is not part of one-click connect).
            await createMeetingEvent({ clientId: client.id, messageId, clientName: client.name, meetingIso: classification.meeting_datetime, summary: classification.summary });
        }
    }
}

async function syncOne(accountId, authClient) {
    const after = await getLastSyncTimestamp(accountId);
    const messages = await fetchNewGmailMessages(after, authClient);
    console.log(`[ingest] ${accountId ? 'account ' + accountId : 'legacy token'}: ${messages.length} new message(s)`);
    await processMessages(messages, accountId);
    if (accountId) await touchLastSync(accountId);
}

async function runGmailSync() {
    let accounts = [];
    try {
        accounts = await listActiveAccounts();
    } catch (err) {
        console.warn('[ingest] email_accounts table missing - run migration 005. Using legacy token.json only.');
    }

    for (const acc of accounts) {
        try {
            await syncOne(acc.id, await getAuthClientForAccount(acc.id));
        } catch (err) {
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
        await syncOne(null, undefined).catch((err) => console.error('[ingest] legacy sync failed:', err.message));
    }
    console.log('Sync complete.');
}

async function startApp() {
    console.log('Automation started: Gmail sync every 30 seconds...');
    await runGmailSync().catch((err) => console.error('Initial ingest failed:', err));
    setInterval(() => runGmailSync().catch((err) => console.error('Interval ingest failed:', err)), 30000);
}

if (require.main === module) startApp();

module.exports = { runGmailSync };
