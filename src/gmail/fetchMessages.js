const { google } = require('googleapis');
const { getAuthedClient } = require('./authClient');

/**
 * Decode a base64url-encoded Gmail body part into plain text.
 */
function decodeBody(data) {
    if (!data) return '';
    return Buffer.from(data, 'base64url').toString('utf8');
}

/**
 * Extract the plain-text body from a Gmail message payload,
 * walking multipart MIME structures if needed.
 */
function extractText(payload) {
    if (!payload) return '';

    if (payload.mimeType === 'text/plain' && payload.body?.data) {
        return decodeBody(payload.body.data);
    }

    if (payload.parts) {
        for (const part of payload.parts) {
            const text = extractText(part);
            if (text) return text;
        }
    }

    // fallback: use html part stripped of tags, or empty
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
 * Returns normalized message objects ready for classification + storage.
 */
async function fetchNewGmailMessages(afterTimestamp) {
    const auth = getAuthedClient();
    const gmail = google.gmail({ version: 'v1', auth });

    const query = afterTimestamp ? `after:${afterTimestamp}` : '';
    const listRes = await gmail.users.messages.list({
        userId: 'me',
        q: query,
        maxResults: 50,
    });

    const messages = listRes.data.messages || [];
    const results = [];

    for (const m of messages) {
        const msgRes = await gmail.users.messages.get({
            userId: 'me',
            id: m.id,
            format: 'full',
        });

        const headers = msgRes.data.payload.headers;
        const fromRaw = getHeader(headers, 'From'); // e.g. "AWJ Trading <contact@awj.com>"
        const emailMatch = fromRaw.match(/<(.+)>/);
        const fromEmail = emailMatch ? emailMatch[1] : fromRaw;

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
