'use strict';

const { createHash, createHmac, timingSafeEqual } = require('node:crypto');

function verifySignature(rawBody, signature, secret) {
    if (!Buffer.isBuffer(rawBody) || typeof secret !== 'string' || !secret ||
        typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}

function verifyChallenge(query, verifyToken) {
    const supplied = query?.['hub.verify_token'];
    const challenge = query?.['hub.challenge'];
    if (query?.['hub.mode'] !== 'subscribe' || typeof verifyToken !== 'string' || !verifyToken ||
        typeof supplied !== 'string' || typeof challenge !== 'string' ||
        !/^\d{1,128}$/.test(challenge)) return null;
    const digest = value => createHash('sha256').update(value).digest();
    return timingSafeEqual(digest(supplied), digest(verifyToken)) ? challenge : null;
}

const array = value => Array.isArray(value) ? value : [];
const id = value => typeof value === 'string' && value.length <= 256 && value.length > 0 ? value : null;

// Stage 1: parse live text messages and Business App message echoes. No tenant
// determination from client input, no network IO, no message content logging.
// Other event types (history, media, edits, revocations and status updates)
// remain explicitly unsupported until their handlers are implemented.
function normalizeTextEvents(payload) {
    if (payload?.object !== 'whatsapp_business_account') return [];
    const events = [];
    for (const entry of array(payload.entry)) {
        if (!id(entry?.id)) continue;
        for (const change of array(entry.changes)) {
            const value = change?.value;
            const phoneNumberId = value?.metadata?.phone_number_id;
            if (!id(phoneNumberId) || value.messaging_product !== 'whatsapp') continue;
            const inbound = change.field === 'messages';
            if (!inbound && change.field !== 'smb_message_echoes') continue;
            for (const message of array(inbound ? value.messages : value.message_echoes)) {
                const externalId = id(message?.id);
                const userId = id(inbound ? message?.from_user_id : message?.to_user_id);
                const phoneValue = id(inbound ? message?.from : message?.to);
                const phone = phoneValue && /^\+?\d{5,20}$/.test(phoneValue) ? phoneValue : null;
                const seconds = message?.timestamp;
                if (!externalId || (!userId && !phone) || message?.type !== 'text' ||
                    typeof message.text?.body !== 'string' || typeof seconds !== 'string' ||
                    !/^\d{1,12}$/.test(seconds)) continue;
                const timestamp = new Date(Number(seconds) * 1000);
                if (!Number.isFinite(timestamp.getTime())) continue;
                events.push({
                    provider: 'meta_whatsapp',
                    wabaId: entry.id,
                    phoneNumberId,
                    externalId,
                    direction: inbound ? 'inbound' : 'outbound',
                    contactUserId: userId,
                    contactPhone: phone,
                    text: message.text.body,
                    timestamp: timestamp.toISOString()
                });
            }
        }
    }
    return events;
}

module.exports = { verifySignature, verifyChallenge, normalizeTextEvents };
