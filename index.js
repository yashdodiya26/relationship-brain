require('dotenv').config();
const { runGmailSync } = require('./src/services/ingest');
const { startReminderCron } = require('./src/cron/reminderCron');
const { connectToWhatsApp } = require('./src/services/whatsappService');
const cron = require('node-cron');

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

    startReminderCron();
}

main();
