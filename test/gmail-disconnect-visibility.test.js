'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { visibleMessage, visibleSource, visibleClient } = require('../src/dashboard/mailVisibility');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
let DatabaseSync;
try { ({DatabaseSync}=require('node:sqlite')); } catch (_) { /* older Node runtime */ }

test('visibility predicates enforce provider and workspace linkage, not token status alone', () => {
    const sql = visibleMessage('m');
    assert.match(sql,/visible_mailbox\.organization_id = m\.organization_id/);
    assert.match(sql,/visible_mailbox\.provider = 'gmail'/);
    assert.match(sql,/visible_mailbox\.id = m\.email_account_id/);
    assert.match(sql,/needs_reconnect/);
    assert.throws(()=>visibleMessage('m;drop table messages'));
});

test('unlink hides retained messages, stale derivatives and orphan-only contacts; other mail and manual records remain', {skip: !DatabaseSync}, () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE email_accounts(id INTEGER PRIMARY KEY,organization_id TEXT,provider TEXT,status TEXT);
      CREATE TABLE clients(id INTEGER PRIMARY KEY,organization_id TEXT,phone TEXT);
      CREATE TABLE messages(id INTEGER PRIMARY KEY,organization_id TEXT,channel TEXT,client_id INTEGER,
        email_account_id INTEGER REFERENCES email_accounts(id) ON DELETE SET NULL);
      CREATE TABLE tasks(id INTEGER PRIMARY KEY,organization_id TEXT,client_id INTEGER,source_message_id INTEGER);
      CREATE TABLE meetings(id INTEGER PRIMARY KEY,organization_id TEXT,client_id INTEGER,source_message_id INTEGER);
      INSERT INTO email_accounts VALUES (10,'w1','gmail','active'),(11,'w1','gmail','needs_reconnect'),(12,'w2','gmail','active'),(13,'w1','zoho','active');
      INSERT INTO clients VALUES (1,'w1',NULL),(2,'w1',NULL),(3,'w1',NULL),(4,'w1',NULL),(5,'w1','123'),
        (6,'w1',NULL),(7,'w1',NULL),(8,'w1',NULL),(9,'w1',NULL),(10,'w1',NULL);
      INSERT INTO messages VALUES
        (1,'w1','gmail',1,10),(2,'w1','gmail',2,11),(3,'w1','gmail',3,NULL),
        (4,'w1','whatsapp',3,NULL),(5,'w1','gmail',5,NULL),(6,'w1','gmail',6,NULL),
        (7,'w1','gmail',7,10),(8,'w1','gmail',8,12),(9,'w1','gmail',9,13),(10,'w1','gmail',10,NULL);
      INSERT INTO tasks VALUES (1,'w1',1,1),(2,'w1',6,6),(3,'w1',7,NULL);
      INSERT INTO meetings VALUES (1,'w1',1,1),(2,'w1',10,NULL);
    `);
    const ids = (sql) => db.prepare(sql).all().map(r=>r.id);
    const messageIds = () => ids(`SELECT m.id FROM messages m WHERE ${visibleMessage('m')} ORDER BY id`);
    const taskIds = () => ids(`SELECT t.id FROM tasks t WHERE ${visibleSource('t')} ORDER BY id`);
    const meetingIds = () => ids(`SELECT t.id FROM meetings t WHERE ${visibleSource('t')} ORDER BY id`);
    const clientIds = () => ids(`SELECT c.id FROM clients c WHERE ${visibleClient('c')} ORDER BY id`);
    assert.deepEqual(messageIds(),[1,2,4,7]);
    assert.deepEqual(taskIds(),[1,3]); assert.deepEqual(meetingIds(),[1,2]);
    assert.deepEqual(clientIds(),[1,2,3,4,5,7,10]);
    db.exec("DELETE FROM email_accounts WHERE id=10 AND provider='gmail'");
    assert.deepEqual(messageIds(),[2,4]);
    assert.deepEqual(taskIds(),[3]); assert.deepEqual(meetingIds(),[2]);
    assert.deepEqual(clientIds(),[2,3,4,5,7,10]);
    assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,10);
    // Current production shape: no remaining linked Gmail accounts.
    db.exec("DELETE FROM email_accounts WHERE provider='gmail' AND organization_id='w1'");
    assert.deepEqual(messageIds(),[4]);
    db.close();
});

test('dashboard message and source reads share visibility and thread rejects unlinked legacy IDs', () => {
    const source = fs.readFileSync(path.join(__dirname,'../src/dashboard/server.js'),'utf8');
    for (const route of ['/api/gmail/threads','/api/gmail/threads/:thread','/api/summary','/api/clients','/api/messages','/api/conversations','/api/conversations/:sender']) {
        const start = source.indexOf("app.get('"+route+"'");
        assert.ok(start>=0,route);
        const end=source.indexOf('\n});',start);
        assert.match(source.slice(start,end),/visibleMessage\('m'\)/,route);
    }
    for (const route of ['/api/tasks','/api/meetings']) {
        const start = source.indexOf("app.get('"+route+"'");
        const end=source.indexOf('\n});',start);
        assert.match(source.slice(start,end),/visibleSource/,route);
    }
    assert.doesNotMatch(source,/email_account_id IS NOT DISTINCT FROM/);
    assert.match(source,/a\.provider='gmail' AND a\.status='active'/);
});

test('disconnect rejects malformed IDs, deletes only Gmail rows and does not revoke missing/non-Gmail accounts',async()=>{
    const source=fs.readFileSync(path.join(__dirname,'../src/routes/connect.js'),'utf8');
    const handlers={}; const queries=[];const revoked=[];let rowCount=1;
    const context={
        process:{env:{PUBLIC_BASE_URL:'https://example.com'}}, URL, console, module:{exports:{}},
        require(name){
            if(name==='express') return {Router:()=>({get(){},post(route,fn){handlers[route]=fn;}})};
            if(name==='googleapis') return {google:{auth:{OAuth2:class{async revokeToken(token){revoked.push(token);}}}}};
            if(name==='../db/pool') return {async query(sql,params){queries.push({sql,params});return {rowCount,rows:rowCount?[{refresh_token_enc:'cipher'}]:[]};}};
            if(name==='../security/crypto') return {decrypt:()=> 'test-token'};
            if(name==='../security/auth') return {auditSecurityEvent:async()=>{}};
            if(name==='./zoho-mcp'||name==='../zoho/mcpDiagnostic') return {};
            if(name==='crypto') return require('node:crypto');
            throw Error('unexpected dependency '+name);
        }
    };
    vm.runInNewContext(source,context);
    context.module.exports.createConnectRouter();
    const fn=handlers['/connect/disconnect/:id'];
    const res=()=>({code:null,url:null,sendStatus(code){this.code=code;return this;},redirect(url){this.url=url;return this;}});
    let r=res();await fn({params:{id:'1junk'}},r);assert.equal(r.code,400);assert.equal(queries.length,0);
    r=res();rowCount=0;await fn({params:{id:'13'}},r);assert.equal(r.code,404);assert.equal(revoked.length,0);
    r=res();rowCount=1;await fn({params:{id:'10'}},r);assert.equal(r.url,'/connect?m=removed');assert.equal(revoked.length,1);
    assert.match(queries[1].sql,/DELETE FROM email_accounts WHERE id = \$1 AND provider = 'gmail' RETURNING refresh_token_enc/);
    assert.equal(queries[1].params[0],10);
});
