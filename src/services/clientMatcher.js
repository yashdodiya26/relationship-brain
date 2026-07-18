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
        `INSERT INTO clients (name, email) VALUES ($1, $2) RETURNING *`,
        [guessedName, email]
    );
    return inserted.rows[0];
}

module.exports = { findOrCreateClientByEmail };
