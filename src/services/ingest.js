require('dotenv').config();
const pool = require('../db/pool');
const { fetchNewGmailMessages } = require('../gmail/fetchMessages');
const { classifyMessage } = require('../classifier/gemini');
const { findOrCreateClientByEmail } = require('./clientMatcher');
const { createTaskFromClassification } = require('../tasks/taskEngine');
const { createMeetingEvent } = require('./calendarSync');

/**
 * Look up when we last synced Gmail so we only fetch new messages.
 * Stored simply as the max message_ts already in the DB for the gmail channel.
 */
async function getLastSyncTimestamp() {
    const res = await pool.query(
        `SELECT MAX(message_ts) AS last_ts FROM messages WHERE channel = 'gmail'`
    );
    const lastTs = res.rows[0].last_ts;
    if (!lastTs) return null;
    return Math.floor(new Date(lastTs).getTime() / 1000);
}

async function runGmailSync() {
    const afterTimestamp = await getLastSyncTimestamp();
    console.log(`Fetching Gmail messages after: ${afterTimestamp || 'beginning'}`);

    const messages = await fetchNewGmailMessages(afterTimestamp);
    console.log(`Fetched ${messages.length} new message(s).`);

    for (const msg of messages) {
        const client = await findOrCreateClientByEmail(msg.fromEmail);
        if (!client) continue;

        const classification = await classifyMessage(msg.rawText);
        console.log("=================================");
        console.log("Subject:", msg.subject);
        console.log("AI Response:", classification);
        console.log("=================================");
        const inserted = await pool.query(
            `INSERT INTO messages (client_id, channel, direction, external_id, raw_text, subject, classified, message_ts)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (channel, external_id) DO NOTHING
             RETURNING id`,
            [
                client.id,
                msg.channel,
                msg.direction,
                msg.externalId,
                msg.rawText,
                msg.subject,
                classification,
                msg.messageTs,
            ]
        );

        if (inserted.rows.length === 0) continue; // already existed, skip
        const messageId = inserted.rows[0].id;

        if (classification.intent === 'task_request') {
            await createTaskFromClassification({ clientId: client.id, messageId, classification });
            console.log(`Task created for ${client.name}: ${classification.task_type}`);
        }

        if (classification.intent === 'meeting_proposal' && classification.meeting_datetime) {
            await createMeetingEvent({
                clientId: client.id,
                messageId,
                clientName: client.name,
                meetingIso: classification.meeting_datetime,
                summary: classification.summary,
            });
            console.log(`Calendar event created for ${client.name} at ${classification.meeting_datetime}`);
        }
    }

    console.log('Sync complete.');
}

async function startApp() {
    console.log("🚀 Automation started: Syncing Gmail every 30 seconds...");
    
    // Pehli baar script chalte hi immediately sync karega
    await runGmailSync().catch(err => console.error('Initial Ingest failed:', err));

    // Har 30 seconds mein trigger karega
    setInterval(async () => {
        console.log(`\n🔄 Running automatic sync at: ${new Date().toLocaleTimeString()}`);
        await runGmailSync().catch(err => console.error('Interval Ingest failed:', err));
    }, 30000); 
}

if (require.main === module) {
    startApp();
}

module.exports = { runGmailSync };
