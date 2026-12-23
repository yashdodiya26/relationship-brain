'use strict';

// Dashboard reads, not deletion. A disconnected Gmail account is removed from
// email_accounts and its retained messages become unlinked by ON DELETE SET NULL.
// An expired-but-still-linked account remains visible; it can be reconnected.
// Unattributed legacy mail is hidden rather than guessing which mailbox owns it.
function alias(value) {
    if (typeof value !== 'string' || !/^[a-z][a-z0-9_]*$/i.test(value)) throw new TypeError('Invalid SQL alias');
    return value;
}

function visibleMessage(value) {
    const m = alias(value);
    return `(${m}.channel <> 'gmail' OR EXISTS (
        SELECT 1 FROM email_accounts visible_mailbox
        WHERE visible_mailbox.id = ${m}.email_account_id
          AND visible_mailbox.organization_id = ${m}.organization_id
          AND visible_mailbox.provider = 'gmail'
          AND visible_mailbox.status IN ('active','needs_reconnect')
    ))`;
}

function visibleSource(value) {
    const record = alias(value);
    return `(${record}.source_message_id IS NULL OR EXISTS (
        SELECT 1 FROM messages visible_source
        WHERE visible_source.id = ${record}.source_message_id
          AND visible_source.organization_id = ${record}.organization_id
          AND ${visibleMessage('visible_source')}
    ))`;
}

// Preserve standalone contacts and contacts with any visible communication or
// independent activity. Suppress a contact whose only known activity is hidden.
function visibleClient(value) {
    const c = alias(value);
    return `(
      NOT EXISTS (SELECT 1 FROM messages hidden_history
        WHERE hidden_history.client_id = ${c}.id
          AND hidden_history.organization_id = ${c}.organization_id
          AND NOT ${visibleMessage('hidden_history')})
      OR EXISTS (SELECT 1 FROM messages current_history
        WHERE current_history.client_id = ${c}.id
          AND current_history.organization_id = ${c}.organization_id
          AND ${visibleMessage('current_history')})
      OR EXISTS (SELECT 1 FROM tasks visible_task
        WHERE visible_task.client_id = ${c}.id AND visible_task.organization_id = ${c}.organization_id
          AND ${visibleSource('visible_task')})
      OR EXISTS (SELECT 1 FROM meetings visible_meeting
        WHERE visible_meeting.client_id = ${c}.id AND visible_meeting.organization_id = ${c}.organization_id
          AND ${visibleSource('visible_meeting')})
      OR COALESCE(${c}.phone, '') <> ''
    )`;
}

module.exports = { visibleMessage, visibleSource, visibleClient };
