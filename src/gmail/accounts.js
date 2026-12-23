const pool = require('../db/pool');
const { getOAuthClient } = require('./authClient');
const { decrypt } = require('../security/crypto');

async function listActiveAccounts() {
    const res = await pool.query(
        `SELECT id, email FROM email_accounts WHERE provider = 'gmail' AND status = 'active' ORDER BY last_sync_at ASC NULLS FIRST, id`
    );
    return res.rows;
}

async function getRefreshToken(accountId) {
    const res = await pool.query(`SELECT refresh_token_enc FROM email_accounts WHERE id = $1 AND provider = 'gmail'`, [accountId]);
    if (!res.rows[0]) throw new Error(`Email account ${accountId} not found`);
    return decrypt(res.rows[0].refresh_token_enc);
}

async function getAuthClientForAccount(accountId) {
    const client = getOAuthClient();
    client.setCredentials({ refresh_token: await getRefreshToken(accountId) });
    return client;
}

async function markNeedsReconnect(accountId) {
    await pool.query(`UPDATE email_accounts SET status = 'needs_reconnect' WHERE id = $1 AND provider = 'gmail'`, [accountId]);
}

async function touchLastSync(accountId) {
    await pool.query(`UPDATE email_accounts SET last_sync_at = now() WHERE id = $1 AND provider = 'gmail'`, [accountId]);
}

module.exports = { listActiveAccounts, getAuthClientForAccount, getRefreshToken, markNeedsReconnect, touchLastSync };
