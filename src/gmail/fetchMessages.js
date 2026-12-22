const { google } = require('googleapis');
const { getAuthedClient } = require('./authClient');

function decodeBody(data) {
    if (!data) return '';
    return Buffer.from(data, 'base64url').toString('utf8');
}

function extractBodies(payload) {
    const bodies = { text: '', html: '' };
    function visit(part) {
        if (!part) return;
        if (part.mimeType === 'text/plain' && part.body?.data && !bodies.text) {
            bodies.text = decodeBody(part.body.data);
        }
        if (part.mimeType === 'text/html' && part.body?.data && !bodies.html) {
            bodies.html = decodeBody(part.body.data);
        }
        for (const child of part.parts || []) visit(child);
    }
    visit(payload);
    return bodies;
}

function htmlToText(html) {
    return String(html || '')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<\/(p|div|br|li|tr|h[1-6])\s*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n[ \t]+/g, '\n')
        .trim();
}

function getHeader(headers, name) {
    const h = (headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase());
    return h ? h.value : '';
}

/**
 * Fetch messages newer than `afterTimestamp` (unix seconds).
 * `authClient` = OAuth client of a connected mailbox. If omitted, falls back to the legacy token.json.
 * First sync (no afterTimestamp) looks back GMAIL_BACKFILL_DAYS (default 30).
 * At most GMAIL_MAX_MESSAGES_PER_SYNC (default 200) messages per run, so one big mailbox cannot hog the server.
 */
async function fetchGmailMessageBody(messageId, authClient) {
    const auth = authClient || getAuthedClient();
    const gmail = google.gmail({ version: 'v1', auth });
    const msgRes = await gmail.users.messages.get({ userId: 'me', id: messageId, format: 'full' });
    const bodies = extractBodies(msgRes.data.payload);
    return {
        rawText: bodies.text || htmlToText(bodies.html),
        htmlBody: bodies.html.slice(0, 1000000),
    };
}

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
        const emailMatch = fromRaw.match(/<([^>]+)>/) || fromRaw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
        const fromEmail = (emailMatch ? (emailMatch[1] || emailMatch[0]) : fromRaw).trim().toLowerCase();
        const bodies = extractBodies(msgRes.data.payload);

        results.push({
            externalId: m.id,
            channel: 'gmail',
            direction: 'inbound',
            fromEmail,
            subject: getHeader(headers, 'Subject'),
            rawText: bodies.text || htmlToText(bodies.html),
            htmlBody: bodies.html.slice(0, 1000000),
            messageTs: new Date(parseInt(msgRes.data.internalDate, 10)),
        });
    }
    return results;
}

module.exports = { fetchNewGmailMessages, fetchGmailMessageBody };
