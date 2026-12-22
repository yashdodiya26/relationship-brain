require('dotenv').config();
const { Pool } = require('pg');
const { AsyncLocalStorage } = require('node:async_hooks');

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

// Request context is populated only by server-side authentication, never client input.
// Each data query uses a transaction-local role and workspace so pool reuse cannot leak scope.
const workspaceContext = new AsyncLocalStorage();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function systemQuery(sql, params) { return pool.query(sql, params); }
async function systemTransaction(fn) {
    const client=await pool.connect();
    let discard=false;
    try {await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result;}
    catch(err){try{await client.query('ROLLBACK');}catch(_){discard=true;}throw err;}
    finally{client.release(discard);}
}
async function defaultWorkspace() {
    const {rows} = await systemQuery("SELECT id,name FROM public.organizations WHERE slug='default'");
    if(rows.length!==1) throw new Error('Default workspace unavailable');
    return {id:rows[0].id,name:rows[0].name,role:'owner',legacy:true};
}
function runInWorkspace(workspace,fn) {
    if(!workspace || !UUID.test(workspace.id)) throw new Error('Invalid workspace scope');
    return workspaceContext.run(Object.freeze({...workspace}),fn);
}
function currentWorkspace(){return workspaceContext.getStore();}
async function query(sql,params) {
    const workspace=currentWorkspace() || await defaultWorkspace();
    const client=await pool.connect();
    let discard=false;
    try {
        await client.query('BEGIN; SET LOCAL ROLE rb_app_tenant');
        await client.query("SELECT set_config('rb.organization_id',$1,true)",[workspace.id]);
        const result=await client.query(sql,params);
        await client.query('COMMIT');
        return result;
    } catch(err) {
        try {await client.query('ROLLBACK');} catch(_) {discard=true;}
        throw err;
    } finally {client.release(discard);}
}
module.exports = {query,systemQuery,systemTransaction,defaultWorkspace,runInWorkspace,currentWorkspace,end:()=>pool.end()};
