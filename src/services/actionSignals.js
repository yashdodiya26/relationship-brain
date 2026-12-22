'use strict';

const DAY_MS = 86_400_000;
const LOOKBACK_DAYS = 90;
const WAIT_DAYS = 3;
const SCAN_LIMIT = 500;
const RESULT_LIMIT = 30;
const OUTBOUND = new Set(['outbound', 'outgoing']);

// Scope is required by SQL and also enforced by the existing tenant-scoped pool.
const COMMITMENTS_SQL = `
SELECT m.id, m.client_id, c.name AS client_name, m.channel, m.direction,
       m.subject, m.message_ts, left(m.raw_text,8000) AS raw_text
FROM messages m
JOIN clients c ON c.id=m.client_id AND c.organization_id=m.organization_id
WHERE m.organization_id=$1 AND m.message_ts >= $2 AND m.message_ts <= $3
  AND m.direction IN ('outbound','outgoing') AND m.channel IN ('gmail','whatsapp')
  AND COALESCE(m.sender_email,'') !~* '(@g[.]us|@broadcast|@newsletter)$'
  AND m.raw_text IS NOT NULL
ORDER BY m.message_ts DESC,m.id DESC
LIMIT $4`;

// Only a known Gmail mailbox + thread is used, avoiding guesses about
// legacy messages or cross-channel identities. Pick latest message *before*
// filtering by direction; a subsequent outbound (or unknown) suppresses a flag.
const FOLLOWUPS_SQL = `
WITH latest AS (
 SELECT DISTINCT ON (m.gmail_mailbox_key,m.gmail_thread_id)
        m.id,m.organization_id,m.client_id,m.subject,m.message_ts,m.direction,
        m.gmail_mailbox_key,m.gmail_thread_id,left(m.raw_text,240) AS excerpt
 FROM messages m
 WHERE m.organization_id=$1 AND m.channel='gmail'
   AND m.gmail_thread_id IS NOT NULL AND m.gmail_thread_id<>''
   AND m.gmail_mailbox_key IS NOT NULL AND m.gmail_mailbox_key<>''
   AND m.message_ts >= $2 AND m.message_ts <= $3
 ORDER BY m.gmail_mailbox_key,m.gmail_thread_id,m.message_ts DESC,m.id DESC
)
SELECT l.id,l.client_id,c.name AS client_name,l.subject,l.message_ts,l.excerpt,l.direction
FROM latest l
LEFT JOIN clients c ON c.id=l.client_id AND c.organization_id=l.organization_id
WHERE l.direction IN ('inbound','incoming') AND l.message_ts <= $4
ORDER BY l.message_ts ASC,l.id ASC
LIMIT $5`;

const allowedWorkspace = workspace =>
    !!workspace && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspace.id || '') &&
    ['owner','admin'].includes(workspace.role);

function visibleText(body) {
    // Stop at common history/forward separators; quotations may not be
    // recognizable in every email format, so all results require review.
    const accepted = [];
    for (const line of String(body || '').slice(0,8000).split(/\r?\n/)) {
        if (/^\s*>|^\s*On .+ wrote:\s*$|^\s*(?:-{2,}\s*(?:Forwarded message|Original Message)|Begin forwarded message:)|^\s*From:\s+/i.test(line)) break;
        accepted.push(line);
    }
    return accepted.join('\n');
}

function extractCandidate(row) {
    if (!row || !OUTBOUND.has(row.direction) || row.id == null) return null;
    // Prefer precision over recall: explicit first-person future promise + action.
    const matcher = /(?:^|[.!?]\s+|\n\s*)(?:(?:i|we)\s+will|(?:i|we)['’]ll)\s+(send|share|deliver|provide|confirm|call|schedule|submit|dispatch|arrange|update|complete|pay|reply|follow\s+up)\b[^.!?\n]*/i;
    const match = visibleText(row.raw_text).match(matcher);
    if (!match) return null;
    const quote = match[0].trim().replace(/^[.!?]\s*/, '').replace(/\s+/g, ' ').slice(0,240);
    return {
        sourceMessageId:String(row.id),
        clientId:row.client_id == null ? null : String(row.client_id),
        clientName:row.client_name || null,
        channel:row.channel,
        subject:row.subject || null,
        timestamp:row.message_ts,
        action:match[1].toLowerCase().replace(/\s+/g,' '),
        evidence:quote,
        status:'unreviewed_candidate'
    };
}

async function loadActionSignals(pool, workspace, now = new Date()) {
    // Fail closed: pool.query otherwise defaults to a legacy organization.
    if (!allowedWorkspace(workspace) || pool.currentWorkspace()?.id !== workspace.id) {
        const err = new Error('Workspace administrator required');
        err.code = 'FORBIDDEN';
        throw err;
    }
    const asOf = new Date(now);
    if (!Number.isFinite(asOf.getTime())) throw new TypeError('Invalid time');
    const start = new Date(asOf.getTime() - LOOKBACK_DAYS * DAY_MS);
    const cutoff = new Date(asOf.getTime() - WAIT_DAYS * DAY_MS);
    const [outbound, inbound] = await Promise.all([
        pool.query(COMMITMENTS_SQL,[workspace.id,start,asOf,SCAN_LIMIT]),
        pool.query(FOLLOWUPS_SQL,[workspace.id,start,asOf,cutoff,RESULT_LIMIT])
    ]);
    const commitments = outbound.rows.map(extractCandidate).filter(Boolean).slice(0,RESULT_LIMIT);
    const followups = inbound.rows.filter(row => ['inbound','incoming'].includes(row.direction)).map(row=>({
        sourceMessageId:String(row.id),
        clientId:row.client_id == null ? null : String(row.client_id),
        clientName:row.client_name || null,channel:'gmail',subject:row.subject || null,
        timestamp:row.message_ts,
        evidence:row.excerpt || '',
        waitingDays:Math.max(0,Math.floor((asOf.getTime()-new Date(row.message_ts).getTime())/DAY_MS)),
        status:'review_latest_imported_inbound'
    }));
    return {
        asOf:asOf.toISOString(),lookbackDays:LOOKBACK_DAYS,waitDays:WAIT_DAYS,
        maxOutboundScanned:SCAN_LIMIT,outboundScanned:outbound.rows.length,
        maxResultsPerCategory:RESULT_LIMIT,commitments,followups,
        limitations:[
            'Rule-based signals, not AI judgments or confirmed obligations.',
            'Only connected, imported history is available. Follow-ups use known Gmail mailbox threads only.',
            'Candidates do not infer due dates or completion. Review the source before acting.'
        ]
    };
}
module.exports = {allowedWorkspace,extractCandidate,loadActionSignals,visibleText,COMMITMENTS_SQL,FOLLOWUPS_SQL};
