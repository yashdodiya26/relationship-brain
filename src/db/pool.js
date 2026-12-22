require('dotenv').config();
const { Pool } = require('pg');

const url = process.env.DATABASE_URL || '';
const isServerless = !!process.env.VERCEL;
const isSupabase = /supabase\.(co|com)/.test(url);

const pool = new Pool({
    connectionString: url,
    // Supabase requires TLS. (Pooler certs are not in Node's default CA list, hence rejectUnauthorized:false;
    // traffic is still encrypted. For strict verification download Supabase's CA and pass it as `ca`.)
    ssl: isSupabase ? { rejectUnauthorized: false } : undefined,
    // Serverless: every function instance keeps at most 1 connection (the Supabase pooler handles the rest).
    max: isServerless ? 1 : 10,
    idleTimeoutMillis: isServerless ? 10000 : 30000,
    connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => console.error('[db] idle client error:', err.message));

module.exports = pool;
