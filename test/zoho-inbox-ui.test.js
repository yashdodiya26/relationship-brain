'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { visibleMessage } = require('../src/dashboard/mailVisibility');
const read = file => fs.readFileSync(path.join(__dirname,'../',file),'utf8');

function routes() {
    const code = read('src/dashboard/server.js');
    const handlers = {}, queries = [];
    vm.runInNewContext(code.slice(code.indexOf("app.get('/api/conversations'"),code.indexOf('module.exports = app')), {
        app:{get:(route,handler)=>handlers[route]=handler},
        pool:{query:async(sql,params)=>{
            queries.push({sql,params:Array.from(params)});
            return {rows:[{sender_email:'customer@example.test'}]};
        }},
        visibleMessage,console
    });
    const res=()=>({code:200,status(n){this.code=n;return this;},json(value){this.value=value;return this;}});
    return {handlers,queries,res};
}

test('Zoho conversation reads select only exact senders, within the authenticated workspace and Zoho channel',async()=>{
    const {handlers,queries,res}=routes();
    const list=res();
    await handlers['/api/conversations']({query:{channel:'zoho'},workspace:{id:'workspace-test'}},list);
    assert.equal(list.code,200);
    assert.match(queries[0].sql,/m\.organization_id = \$1 AND m\.channel = 'zoho'/);
    assert.match(queries[0].sql,/GROUP BY m\.sender_email/);
    assert.equal(queries[0].sql.includes('c.name'),false);
    assert.deepEqual(queries[0].params,['workspace-test']);

    const detail=res(), sender="a+b@example.test";
    await handlers['/api/conversations/:sender']({params:{sender},query:{channel:'zoho'},workspace:{id:'workspace-test'}},detail);
    assert.equal(detail.code,200);
    assert.match(queries[1].sql,/m\.organization_id = \$1 AND m\.channel = 'zoho'/);
    assert.match(queries[1].sql,/m\.sender_email = \$2/);
    assert.match(queries[1].sql,/LEFT\(m\.raw_text, 65536\)/);
    assert.doesNotMatch(queries[1].sql,/SELECT m\.\*|html_body|m\.subject = \$/);
    assert.deepEqual(queries[1].params,['workspace-test',sender]);
});

test('unsupported channel fails closed rather than returning all providers; Gmail and WhatsApp still scope their query',async()=>{
    const {handlers,queries,res}=routes();
    for(const route of ['/api/conversations','/api/conversations/:sender']) {
        const response=res();
        await handlers[route]({params:{sender:'a'},query:{channel:['zoho','gmail']},workspace:{id:'workspace-test'}},response);
        assert.equal(response.code,400);
    }
    assert.equal(queries.length,0);
    for(const channel of ['gmail','whatsapp']) {
        await handlers['/api/conversations']({query:{channel}},res());
        await handlers['/api/conversations/:sender']({params:{sender:'a'},query:{channel}},res());
    }
    assert.deepEqual(queries.map(q=>q.params),[['gmail'],['a','gmail'],['whatsapp'],['a','whatsapp']]);
});

function browser(mocks) {
    const elements = new Map();
    const make = tag => ({tag,children:[],dataset:{},classList:{toggle(){}},textContent:'',
        append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},addEventListener(){},
        set innerHTML(_) {throw Error('HTML assignment is not safe for this inbox');}});
    const ctx = {console,document:{getElementById(id){if(!elements.has(id))elements.set(id,make('div'));return elements.get(id);},
        createElement:make,querySelectorAll:()=>[]},fetch:async(url,opts)=>{
        mocks.requests.push({url,opts});
        const data= url.includes('/api/conversations?') ? mocks.conversations : mocks.messages;
        return {ok:true,json:async()=>data};
    }};
    const app=read('src/dashboard/public/app.js');
    vm.createContext(ctx);
    vm.runInContext(app.slice(0,app.lastIndexOf("document.getElementById('overview-date').textContent")),ctx);
    return {ctx,elements};
}
test('inbox navigation and honest empty state, no simulated mail or sync controls',async()=>{
    const html=read('src/dashboard/public/index.html');
    assert.match(html,/id="nav-zoho"[^>]*title="Zoho Mail"/);
    assert.match(html,/id="view-zoho"/);
    assert.match(html,/id="zoho-inbox-settings" href="\/connect#zoho-mail-mcp"/);
    const mocks={requests:[],conversations:[],messages:[]};
    const {ctx,elements}=browser(mocks);
    await ctx.loadZohoConversations();
    assert.equal(elements.get('zoho-inbox-status').textContent,'No imported Zoho emails yet.');
    assert.match(elements.get('zoho-conversations-list').children[0].textContent,/Email import is pending/);
    assert.deepEqual(mocks.requests.map(v=>v.url),['/api/conversations?channel=zoho']);
});
test('Zoho sender, subject and body are literal text, never provider HTML, and detail request is channel scoped',async()=>{
    const untrusted='<img src=x onerror=alert(1)>';
    const sender='a+b@example.test';
    const mocks={requests:[],conversations:[{sender_email:sender,total_msgs:1}],messages:[{sender_email:sender,subject:untrusted,raw_text:untrusted,html_body:'<script>evil</script>'}]};
    const {ctx,elements}=browser(mocks);
    await ctx.loadZohoConversations();
    assert.equal(elements.get('zoho-conversations-list').children[0].children[0].textContent,sender);
    await ctx.selectZohoSender(sender);
    const msg=elements.get('zoho-chat-messages').children[0];
    assert.equal(msg.children[0].textContent,untrusted);
    assert.equal(msg.children[2].textContent,untrusted);
    assert.equal(msg.children[2].tag,'p');
    assert.equal(mocks.requests[1].url,'/api/conversations/a%2Bb%40example.test?channel=zoho');
    assert.equal(mocks.requests[1].opts.cache,'no-store');
});
