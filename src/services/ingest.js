require('dotenv').config();
const fs = require('fs');
const crypto = require('crypto');
const pool = require('../db/pool');
const { fetchGmailPage, fetchGmailMessageBody, fetchNewGmailMessages } = require('../gmail/fetchMessages');
const { TOKEN_PATH } = require('../gmail/authClient');
const { listActiveAccounts, getAuthClientForAccount, markNeedsReconnect } = require('../gmail/accounts');
const { classifyMessage } = require('../classifier/gemini');
const { findOrCreateClientByEmail } = require('./clientMatcher');

async function processMessages(messages, accountId) {
    let imported = 0;
    const mailboxKey = accountId == null ? 'legacy' : 'account:'+accountId;
    for (const msg of messages) {
        const existing = await pool.query(
            "SELECT id, email_account_id, gmail_metadata FROM messages WHERE channel='gmail' AND external_id=$1 AND gmail_mailbox_key=$2", [msg.externalId,mailboxKey]);
        if (existing.rows.length) {
            // Never overwrite a different mailbox's message or previous classifications.
            if (existing.rows[0].email_account_id === accountId && !existing.rows[0].gmail_metadata) {
                await pool.query(
                    "UPDATE messages SET gmail_thread_id=$1, gmail_metadata=$2, direction=$3, html_body=COALESCE(NULLIF(html_body,''),$4) WHERE id=$5 AND gmail_metadata IS NULL",
                    [msg.threadId, msg.metadata, msg.direction, msg.htmlBody, existing.rows[0].id]);
            }
            continue;
        }
        const client = await findOrCreateClientByEmail(msg.clientEmail || msg.fromEmail);
        const classification = await classifyMessage(msg.rawText);
        const result = await pool.query(
            "INSERT INTO messages(client_id,channel,direction,external_id,raw_text,html_body,subject,classified,message_ts,sender_email,email_account_id,gmail_thread_id,gmail_metadata,gmail_mailbox_key) VALUES($1,'gmail',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(organization_id,channel,gmail_mailbox_key,external_id) DO NOTHING RETURNING id",
            [client?.id || null,msg.direction,msg.externalId,msg.rawText,msg.htmlBody,msg.subject,classification,msg.messageTs,msg.fromEmail,accountId,msg.threadId,msg.metadata,mailboxKey]);
        imported += result.rowCount;
    }
    return imported;
}

function nextWindow(state, now = Math.floor(Date.now() / 1000)) {
    if (state?.before && state?.pageToken) return state;
    const days = Math.max(1, Math.min(365, Number(process.env.GMAIL_BACKFILL_DAYS) || 30));
    return { after: state?.completedThrough ? Math.max(0,state.completedThrough-300) : now-days*86400, before: now+1, pageToken:null };
}

async function syncAccount(acc) {
    const lease = crypto.randomUUID();
    const claim = await pool.query(
        "UPDATE email_accounts SET sync_lease_id=$1,sync_lease_until=now()+interval '90 seconds' WHERE id=$2 AND status='active' AND (sync_lease_until IS NULL OR sync_lease_until<now()) RETURNING sync_state",
        [lease,acc.id]);
    if (!claim.rowCount) return { busy: true };
    let window = nextWindow(claim.rows[0].sync_state);
    try {
        const auth = await getAuthClientForAccount(acc.id);
        let page;
        try { page = await fetchGmailPage(window,auth,acc.email); }
        catch (err) {
            // An expired page token restarts the same bounded search, never advances its checkpoint.
            if (window.pageToken && Number(err.response?.status || err.code) === 400) {
                window = {...window,pageToken:null};
                page = await fetchGmailPage(window,auth,acc.email);
            } else throw err;
        }
        const imported = await processMessages(page.messages,acc.id);
        const state = page.nextPageToken ? {...window,pageToken:page.nextPageToken} : {completedThrough:window.before};
        await pool.query(
            "UPDATE email_accounts SET sync_state=$1,last_sync_at=now(),sync_error=NULL WHERE id=$2 AND sync_lease_id=$3",
            [state,acc.id,lease]);
        return { fetched:page.messages.length, imported, pending:!!page.nextPageToken };
    } catch (err) {
        const revoked = /invalid_grant|unauthorized_client/i.test(err.message || '') || err?.response?.data?.error === 'invalid_grant';
        if (revoked) await markNeedsReconnect(acc.id);
        await pool.query("UPDATE email_accounts SET sync_error=$1 WHERE id=$2 AND sync_lease_id=$3",
            [revoked?'Gmail authorization expired. Reconnect required.':'Sync interrupted; retry will resume the current page.',acc.id,lease]);
        console.error('[ingest] Account sync failed:',acc.id,err.response?.status || err.code || 'unknown');
        throw err;
    } finally {
        await pool.query("UPDATE email_accounts SET sync_lease_id=NULL,sync_lease_until=NULL WHERE id=$1 AND sync_lease_id=$2",[acc.id,lease]);
    }
}

async function runGmailSync() {
    if (!pool.currentWorkspace()) return pool.runInWorkspace(await pool.defaultWorkspace(),runGmailSync);
    const result = { accountsProcessed:0, fetched:0, imported:0, errors:0, pending:0, busy:0 };
    const accounts = await listActiveAccounts();
    // Rotate across mailboxes by oldest last-sync timestamp, to avoid starving later accounts.
    const deadline = Date.now()+42000;
    for (const acc of accounts) {
        if(Date.now()>deadline) { result.pending++; break; }
        try {
            const stats = await syncAccount(acc);
            if(stats.busy) {result.busy++;continue;}
            result.accountsProcessed++;
            result.fetched += stats.fetched;
            result.imported += stats.imported;
            if(stats.pending) result.pending++;
        } catch (_) {result.errors++;}
    }
    // Legacy local token remains supported; connected mailboxes use persisted cursors.
    if (!accounts.length && pool.currentWorkspace()?.legacy && fs.existsSync(TOKEN_PATH)) {
        try {
            const {rows} = await pool.query("SELECT MAX(message_ts) AS last_ts FROM messages WHERE channel='gmail' AND email_account_id IS NULL");
            const after = rows[0].last_ts ? Math.floor(new Date(rows[0].last_ts).getTime()/1000)-300 : null;
            const messages = await fetchNewGmailMessages(after);
            result.fetched += messages.length;
            result.imported += await processMessages(messages,null);
        } catch (_) {result.errors++;}
    }
    console.log('Sync complete.',result);
    return result;
}

// One bounded workspace per invocation; lease prevents parallel cron workers and rotates fairly.
async function runScheduledGmailSync() {
    const {rows}=await pool.systemQuery("WITH next AS (SELECT o.id FROM organizations o WHERE (o.worker_lease_until IS NULL OR o.worker_lease_until<now()) AND (o.slug='default' OR EXISTS(SELECT 1 FROM email_accounts a WHERE a.organization_id=o.id AND a.status='active')) ORDER BY o.last_worker_at ASC NULLS FIRST,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED) UPDATE organizations o SET last_worker_at=now(),worker_lease_until=now()+interval '90 seconds' FROM next WHERE o.id=next.id RETURNING o.id,o.name,o.slug");
    if(!rows.length)return {accountsProcessed:0,fetched:0,imported:0,errors:0,busy:1,pending:0};
    const o=rows[0];
    try {return await pool.runInWorkspace({id:o.id,name:o.name,role:'owner',legacy:o.slug==='default'},runGmailSync);}
    finally {await pool.systemQuery("UPDATE organizations SET worker_lease_until=NULL WHERE id=$1",[o.id]);}
}
async function startApp() {
    console.log('Automation started: Gmail sync every 30 seconds...');
    const tick = async () => {try {await runGmailSync();} catch(err){console.error('Sync failed:',err.code || 'unknown');} finally {setTimeout(tick,30000);}};
    await tick();
}
if(require.main===module) startApp();
module.exports={runGmailSync,runScheduledGmailSync,nextWindow};
