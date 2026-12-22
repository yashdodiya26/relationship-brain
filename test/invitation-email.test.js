'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buildInvitationEmail}=require('../src/security/invitationEmail');
const input=()=>({email:'employee@example.com',workspaceName:'Example <Team>',role:'employee',publicBaseUrl:'https://example.com',acceptUrl:'https://example.com/invite#token=sample',expiresAt:new Date(Date.now()+3600000)});
test('renders branded HTML, plaintext and exact recipient',()=>{
 const result=buildInvitationEmail(input());
 assert.equal(result.to,'employee@example.com');assert.match(result.html,/Example &lt;Team&gt;/);assert.doesNotMatch(result.html,/Example <Team>/);assert.match(result.html,/Accept invitation/);assert.match(result.text,/https:\/\/example.com\/invite/);assert.match(result.html,/Only the clients and records assigned/);
});
test('rejects invalid role, recipient, expiry and external invitation URLs',()=>{
 for(const bad of [{role:'owner'},{email:'x@example.com\r\ncc:x@evil.net'},{expiresAt:'2000-01-01'},{acceptUrl:'https://evil.example.com/invite'},{acceptUrl:'https://someone@example.com/invite'}])assert.throws(()=>buildInvitationEmail({...input(),...bad}));
});
