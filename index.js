require('dotenv').config();
const { runGmailSync } = require('./src/services/ingest');
const { startReminderCron } = require('./src/cron/reminderCron');
const { connectToWhatsApp } = require('./src/services/whatsappService');
const cron = require('node-cron');
const pool = require('./src/db/pool');
const { runScheduledZohoSync } = require('./src/zoho/scheduledSync');

// Sync Gmail every 15 minutes; adjust as needed.
const SYNC_SCHEDULE = process.env.SYNC_CRON || '*/15 * * * *';

async function main() {
    console.log('Starting relationship-brain...');

    // Initialize WhatsApp connection & show QR code if needed
    connectToWhatsApp();

    // Run an initial sync immediately, then on schedule.
    await runGmailSync().catch((err) => console.error('Initial sync failed:', err.message));
    cron.schedule(SYNC_SCHEDULE, () => {
        runGmailSync().catch((err) => console.error('Scheduled sync failed:', err.message));
    });
    console.log(`Gmail sync scheduled: "${SYNC_SCHEDULE}"`);

    // Long-running hosts only. Vercel invokes its separate authenticated cron route.
    if (process.env.ZOHO_BACKGROUND_SYNC_ENABLED === 'true') {
        const schedule = process.env.ZOHO_SYNC_CRON || '*/15 * * * *';
        cron.schedule(schedule, () => {
            runScheduledZohoSync(pool).catch(() => console.error('[cron] Zoho scheduled sync failed'));
        });
    }

    startReminderCron();
}

main();
