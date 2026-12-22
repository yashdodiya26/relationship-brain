'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { verifySignature, verifyChallenge, normalizeTextEvents } = require('../src/whatsapp/metaWebhook');

test('verifies exact signed bytes and rejects tampering, missing secret and malformed signature', () => {
    const body = Buffer.from('{"test":true}');
    const sig = 'sha256=' + createHmac('sha256', 'test-secret').update(body).digest('hex');
    assert.equal(verifySignature(body, sig, 'test-secret'), true);
    assert.equal(verifySignature(Buffer.from('{"test":false}'), sig, 'test-secret'), false);
    assert.equal(verifySignature(body, sig, ''), false);
    assert.equal(verifySignature(body, 'sha256=abc', 'test-secret'), false);
    assert.equal(verifySignature(body.toString(), sig, 'test-secret'), false);
});

test('accepts only the configured challenge token and subscription mode', () => {
    const query = {'hub.mode':'subscribe','hub.verify_token':'test-token','hub.challenge':'1234'};
    assert.equal(verifyChallenge(query, 'test-token'), '1234');
    assert.equal(verifyChallenge(query, 'wrong'), null);
    assert.equal(verifyChallenge({...query,'hub.mode':'other'}, 'test-token'), null);
    assert.equal(verifyChallenge({...query,'hub.challenge':'<html>'}, 'test-token'), null);
    assert.equal(verifyChallenge(query, ''), null);
});

const envelope = (field, events, phoneNumberId='123') => ({
    object:'whatsapp_business_account',
    entry:[{id:'456',changes:[{field,value:{messaging_product:'whatsapp',metadata:{phone_number_id:phoneNumberId},
        [field==='messages'?'messages':'message_echoes']:events}}]}]
});
const message = {id:'wamid.test',from:'919876543210',timestamp:'1739321024',type:'text',text:{body:'Test quotation'}};

test('normalizes inbound text with routing identifiers', () => {
    const [event] = normalizeTextEvents(envelope('messages',[message]));
    assert.equal(event.wabaId,'456');
    assert.equal(event.phoneNumberId,'123');
    assert.equal(event.direction,'inbound');
    assert.equal(event.contactPhone,message.from);
    assert.equal(event.text,message.text.body);
    assert.equal(event.externalId,message.id);
});

test('normalizes outbound echoes by recipient, not business sender', () => {
    const [event] = normalizeTextEvents(envelope('smb_message_echoes',[{...message,to:'919999999999',to_user_id:'IN.test123'}]));
    assert.equal(event.direction,'outbound');
    assert.equal(event.contactPhone,'919999999999');
    assert.equal(event.contactUserId,'IN.test123');
});

test('supports scoped user IDs when phone unavailable', () => {
    const [event] = normalizeTextEvents(envelope('messages',[{...message,from:undefined,from_user_id:'IN.example'}]));
    assert.equal(event.contactPhone,null);
    assert.equal(event.contactUserId,'IN.example');
});

test('rejects malformed, unsupported and unrelated records', () => {
    assert.deepEqual(normalizeTextEvents(null),[]);
    assert.deepEqual(normalizeTextEvents(envelope('messages',[message],null)),[]);
    assert.deepEqual(normalizeTextEvents(envelope('messages',[null,{...message,timestamp:'bad'},{...message,type:'image'}])),[]);
    assert.deepEqual(normalizeTextEvents(envelope('history',[message])),[]);
    assert.deepEqual(normalizeTextEvents(envelope('messages',[{...message,id:null},{...message,from:'not-a-phone'}])),[]);
});
