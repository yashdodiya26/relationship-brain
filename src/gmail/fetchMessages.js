const { google } = require('googleapis');
const { getAuthedClient } = require('./authClient');

function decodeBody(data) {
    if (!data) return '';
    return Buffer.from(data, 'base64url').toString('utf8');
}

function extractBodies(payload) {
    const bodies = { text: '', html: '' };
    function visit(part) {
        if (!part || part.filename) return;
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
function addressList(value) {
    return [...new Set((String(value || '').match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z0-9-]+/gi) || []).map(x => x.toLowerCase()))];
}

function attachmentParts(payload) {
    const result = [];
    function visit(part) {
        if (!part) return;
        if (part.filename) result.push({
            partId: String(part.partId || ''), filename: String(part.filename).slice(0, 500),
            mimeType: String(part.mimeType || 'application/octet-stream'),
            size: Number(part.body?.size || 0),
            attachmentId: part.body?.attachmentId || null
        });
        for (const child of part.parts || []) visit(child);
    }
    visit(payload);
    return result;
}

function gmailClient(authClient) {
    return google.gmail({ version: 'v1', auth: authClient || getAuthedClient() });
}

async function readMessage(gmail, id, mailboxEmail) {
    const { data } = await gmail.users.messages.get({ userId: 'me', id, format: 'full' }, { timeout: 10000 });
    const headers = data.payload?.headers;
    const fromEmail = addressList(getHeader(headers, 'From'))[0] || '';
    const to = addressList(getHeader(headers, 'To'));
    const cc = addressList(getHeader(headers, 'Cc'));
    const bcc = addressList(getHeader(headers, 'Bcc'));
    const labels = data.labelIds || [];
    const outbound = labels.includes('SENT');
    const peers = [...to, ...cc, ...bcc].filter(email => email !== mailboxEmail);
    const bodies = extractBodies(data.payload);
    return {
        externalId: data.id || id, channel: 'gmail', direction: outbound ? 'outbound' : 'inbound',
        fromEmail, clientEmail: outbound ? (peers[0] || to[0] || fromEmail) : fromEmail,
        subject: getHeader(headers, 'Subject'),
        rawText: bodies.text || htmlToText(bodies.html),
        htmlBody: bodies.html.slice(0, 1000000),
        messageTs: new Date(Number(data.internalDate)),
        threadId: data.threadId || null,
        metadata: { to, cc, bcc, labels, attachments: attachmentParts(data.payload) }
    };
}

async function fetchGmailMessageBody(messageId, authClient, mailboxEmail) {
    return readMessage(gmailClient(authClient), messageId, mailboxEmail);
}

// A fixed search window and one bounded Gmail page. The caller persists the cursor
// only after every message in the page has been handled successfully.
async function fetchGmailPage({ after, before, pageToken }, authClient, mailboxEmail) {
    const gmail = gmailClient(authClient);
    const configured = Number(process.env.GMAIL_MAX_MESSAGES_PER_SYNC || 20);
    const maxResults = Number.isFinite(configured) ? Math.max(1, Math.min(20, Math.floor(configured))) : 20;
    const q = 'after:' + after + ' before:' + before + ' -in:drafts';
    const { data } = await gmail.users.messages.list({ userId: 'me', q, maxResults, pageToken: pageToken || undefined }, { timeout: 10000 });
    const results = [];
    const ids = data.messages || [];
    for (let i = 0; i < ids.length; i += 5) {
        const batch = await Promise.all(ids.slice(i, i + 5).map(async m => {
            try { return await readMessage(gmail, m.id, mailboxEmail); }
            catch (err) { if (Number(err.response?.status || err.code) === 404) return null; throw err; }
        }));
        results.push(...batch.filter(Boolean));
    }
    return { messages: results, nextPageToken: data.nextPageToken || null };
}

// Compatibility for local legacy token.json mode.
async function fetchNewGmailMessages(afterTimestamp, authClient) {
    const before = Math.floor(Date.now() / 1000) + 1;
    const days = Math.max(1, Math.min(365, Number(process.env.GMAIL_BACKFILL_DAYS) || 30));
    const max = Math.max(1,Math.min(200,Number(process.env.GMAIL_MAX_MESSAGES_PER_SYNC)||200));
    const all=[]; let pageToken=null;
    do { const page=await fetchGmailPage({after:afterTimestamp||before-days*86400,before,pageToken},authClient); all.push(...page.messages);pageToken=page.nextPageToken; } while(pageToken&&all.length<max);
    return all;
}

async function fetchGmailAttachment(messageId, meta, authClient) {
    const gmail = gmailClient(authClient);
    if (meta.attachmentId) {
        const { data } = await gmail.users.messages.attachments.get({ userId: 'me', messageId, id: meta.attachmentId }, { timeout: 10000 });
        return Buffer.from(data.data || '', 'base64url');
    }
    const { data } = await gmail.users.messages.get({ userId: 'me', id: messageId, format: 'full' }, { timeout: 10000 });
    function find(part) {
        if (!part) return null;
        if (String(part.partId || '') === meta.partId && part.filename === meta.filename) return part;
        for (const child of part.parts || []) { const found = find(child); if (found) return found; }
        return null;
    }
    const part = find(data.payload);
    if (!part) throw new Error('Attachment no longer available');
    return Buffer.from(part.body?.data || '', 'base64url');
}

module.exports = { fetchNewGmailMessages, fetchGmailMessageBody, fetchGmailPage, fetchGmailAttachment };
