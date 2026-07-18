require('dotenv').config();
const cron = require('node-cron');
const { getOverdueOrDueTasks } = require('../tasks/taskEngine');

async function checkAndNotify() {
    const res = await getOverdueOrDueTasks();

    if (res.rows.length === 0) {
        console.log(`[${new Date().toISOString()}] No pending tasks due.`);
        return;
    }

    console.log(`[${new Date().toISOString()}] ${res.rows.length} task(s) need attention:`);
    for (const task of res.rows) {
        console.log(
            `  - [${task.due_date.toISOString().slice(0, 10)}] ${task.client_name} (${task.client_email}): ${task.task_type} - ${task.description}`
        );
    }

    // TODO: replace console output with an actual notification channel, e.g.:
    //   - send yourself an email via Gmail API / nodemailer
    //   - send a message to a personal Telegram bot
    //   - push to a simple dashboard endpoint
}

function startReminderCron() {
    const schedule = process.env.REMINDER_CRON || '0 9 * * *'; // default: 9am daily
    cron.schedule(schedule, checkAndNotify);
    console.log(`Reminder cron scheduled: "${schedule}"`);

    // also run once immediately on startup so you see current state right away
    checkAndNotify();
}

if (require.main === module) {
    startReminderCron();
}

module.exports = { startReminderCron, checkAndNotify };
