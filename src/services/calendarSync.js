const { google } = require('googleapis');
const { getAuthedClient } = require('../gmail/authClient');
const pool = require('../db/pool');

/**
 * Create a Google Calendar event for a detected meeting, set a popup reminder,
 * and record the event id against the meeting row so we don't duplicate it.
 */
async function createMeetingEvent({ clientId, messageId, clientName, meetingIso, summary }) {
    const auth = getAuthedClient();
    const calendar = google.calendar({ version: 'v3', auth });

    const start = new Date(meetingIso);
    const end = new Date(start.getTime() + 30 * 60 * 1000); // default 30-min duration

    const event = {
        summary: `Meeting: ${clientName}`,
        description: summary || `Meeting with ${clientName}, detected automatically from a message.`,
        start: { dateTime: start.toISOString() },
        end: { dateTime: end.toISOString() },
        reminders: {
            useDefault: false,
            overrides: [
                { method: 'popup', minutes: 30 },
                { method: 'popup', minutes: 10 },
            ],
        },
    };

    const res = await calendar.events.insert({
        calendarId: 'primary',
        requestBody: event,
    });

    await pool.query(
        `INSERT INTO meetings (client_id, source_message_id, meeting_datetime, calendar_event_id, reminder_set)
         VALUES ($1, $2, $3, $4, true)`,
        [clientId, messageId, start.toISOString(), res.data.id]
    );

    return res.data;
}

module.exports = { createMeetingEvent };
