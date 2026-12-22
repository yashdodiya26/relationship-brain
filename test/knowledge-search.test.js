'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const k=require('../src/dashboard/public/knowledge-search');
const bytes=value=>new TextEncoder().encode(value);
test('finds real passages and accurate line citations across documents',()=>{
    const a=k.createDocument('terms.txt',bytes('Terms\nQuotation valid for 10 days.\nDelivery in April.'),1);
    const b=k.createDocument('catalog.md',bytes('Product overview\nPackaging specification'),2);
    const hits=k.search([a,b],'quotation valid');
    assert.equal(hits.length,1);assert.equal(hits[0].document,'terms.txt');
    assert.equal(hits[0].startLine,1);assert.equal(hits[0].endLine,3);
    assert.match(hits[0].text,/Quotation valid for 10 days/);
});
test('CSV supports escaped quotes, commas and multiline source citations',()=>{
    const d=k.createDocument('orders.csv',bytes('name,notes\n"A, Co","First line\nSecond ""quoted"" line"\nB,Done'),3);
    const [hit]=k.search([d],'quoted');
    assert.equal(hit.startLine,2);assert.equal(hit.endLine,3);assert.match(hit.text,/A, Co \| First line\nSecond "quoted" line/);
});
test('Gujarati keyword search works and no match is not invented',()=>{
    const d=k.createDocument('notes.txt',bytes('ગુજરાતી માહિતી\nદવા અને ખરીદી'),4);
    assert.equal(k.search([d],'ખરીદી').length,1);
    assert.deepEqual(k.search([d],'unicorn'),[]);
});
test('rejects unsupported content, invalid UTF8, oversized documents and bad formats',()=>{
    assert.throws(()=>k.createDocument('bad.pdf',bytes('hello'),1));
    assert.throws(()=>k.createDocument('bad.txt',new Uint8Array([255,0]),1));
    assert.throws(()=>k.createDocument('bad.txt',bytes('hello\0'),1));
    assert.throws(()=>k.createDocument('bad.txt',new Uint8Array(k.MAX_BYTES+1),1));
    assert.throws(()=>k.createDocument('bad.csv',bytes('"unterminated'),1));
    assert.throws(()=>k.createDocument('evil/notes.txt',bytes('hi'),1));
});
test('literal content stays text and long lines retain correct source line',()=>{
    const d=k.createDocument('doc.txt',bytes('x'.repeat(2000)+'\n<script>alert(1)</script>\nneedle'),1);
    const [hit]=k.search([d],'needle');assert.equal(hit.startLine,2);assert.equal(hit.endLine,3);assert.match(hit.text,/<script>/);
});
test('validated search options prevent blank, oversized or unlimited search',()=>{
    assert.throws(()=>k.search([],' '));assert.throws(()=>k.search([],'x'.repeat(201)));assert.throws(()=>k.search([],'okay',100));
});
