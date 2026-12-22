const pool = require('../db/pool');

/**
 * Find a client by email; if none exists, create a placeholder record
 * using the email's local part as a temporary name (rename later in DB/UI).
 */
async function findOrCreateClientByEmail(email) {
    if (!email) return null;

    const existing = await pool.query('SELECT * FROM clients WHERE email = $1', [email]);
    if (existing.rows.length > 0) return existing.rows[0];

    const guessedName = email.split('@')[0];
    const inserted = await pool.query(
        `INSERT INTO clients (name, email) VALUES ($1, $2) ON CONFLICT (organization_id,email) DO NOTHING RETURNING *`,
        [guessedName, email]
    );
    if(inserted.rows[0]) return inserted.rows[0];
    const retry=await pool.query('SELECT * FROM clients WHERE email=$1',[email]);
    return retry.rows[0] || null;
}

module.exports = { findOrCreateClientByEmail };
