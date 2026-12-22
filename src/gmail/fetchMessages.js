const { google } = require('googleapis');
const { getAuthedClient } = require('./authClient');

function decodeBody(data) {
    if (!data) return '';
    return Buffer.from(data, 'base64url').toString('utf8');
}

function extractText(payload) {
    if (!payload) return '';
    if (payload.mimeType === 'text/plain' && payload.body?.data) return decodeBody(payload.body.data);
    if (payload.parts) {
        for (const part of payload.parts) {
            const text = extractText(part);
            if (text) return text;
        }
    }
    if (payload.mimeType === 'text/html' && payload.body?.data) {
        return decodeBody(payload.body.data).replace(/<[^>]+>/g, ' ');
    }
    return '';
}

function getHeader(headers, name) {
    const h = headers.find((h) => h.name.toLowerCase() === name.toLowerCase());
    return h ? h.value : '';
}

/**
 * Fetch messages newer than `afterTimestamp` (unix seconds).
 * `authClient` = OAuth client of a connected mailbox. If omitted, falls back to the legacy token.json.
 * First sync (no afterTimestamp) looks back GMAIL_BACKFILL_DAYS (default 30).
 * At most GMAIL_MAX_MESSAGES_PER_SYNC (default 200) messages per run, so one big mailbox cannot hog the server.
 */
async function fetchNewGmailMessages(afterTimestamp, authClient) {
    const auth = authClient || getAuthedClient();
    const gmail = google.gmail({ version: 'v1', auth });

    const backfillDays = parseInt(process.env.GMAIL_BACKFILL_DAYS || '30', 10);
    const maxMessages = parseInt(process.env.GMAIL_MAX_MESSAGES_PER_SYNC || '200', 10);
    const query = afterTimestamp ? `after:${afterTimestamp}` : `newer_than:${backfillDays}d`;

    const ids = [];
    let pageToken;
    do {
        const listRes = await gmail.users.messages.list({ userId: 'me', q: query, maxResults: 50, pageToken });
        ids.push(...(listRes.data.messages || []));
        pageToken = listRes.data.nextPageToken;
    } while (pageToken && ids.length < maxMessages);

    const results = [];
    for (const m of ids.slice(0, maxMessages)) {
        const msgRes = await gmail.users.messages.get({ userId: 'me', id: m.id, format: 'full' });
        const headers = msgRes.data.payload.headers;
        const fromRaw = getHeader(headers, 'From');
        const emailMatch = fromRaw.match(/<(.+)>/);
        const fromEmail = (emailMatch ? emailMatch[1] : fromRaw).trim().toLowerCase();

        results.push({
            externalId: m.id,
            channel: 'gmail',
            direction: 'inbound',
            fromEmail,
            subject: getHeader(headers, 'Subject'),
            rawText: extractText(msgRes.data.payload),
            messageTs: new Date(parseInt(msgRes.data.internalDate, 10)),
        });
    }
    return results;
}

module.exports = { fetchNewGmailMessages };
