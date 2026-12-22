'use strict';

// Standalone synthetic fixture runner. Does not load dotenv, database pool,
// production server, auth, integrations or AI configuration. Never deploy this.
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const {searchMemory,MemoryInputError,SEARCH_SQL,SOURCE_SQL}=require('../src/services/businessMemory');
const {loadActionSignals,COMMITMENTS_SQL,FOLLOWUPS_SQL}=require('../src/services/actionSignals');
const {loadCustomer360,Customer360Error}=require('../src/services/customer360');
const {renderPage}=require('../src/routes/actionSignals');
const {loadOpportunitySignals,OPPORTUNITIES_SQL}=require('../src/services/opportunitySignals');
const {renderOpportunityPage}=require('../src/routes/opportunitySignals');
const WS=Object.freeze({id:'d3e00000-0000-4000-8000-000000000001',name:'Asterfield Trading — SYNTHETIC DEMO',role:'owner',legacy:false,memoryEnabled:true,synthetic:true});
const DAY=86400000;
const PUBLIC=path.resolve(__dirname,'../src/dashboard/public');
const pages=new Map([['/','command-center.html'],['/command-center.html','command-center.html'],['/customer.html','customer.html'],['/memory','business-memory.html'],['/business-memory.html','business-memory.html'],['/knowledge.html','knowledge.html']]);
const scripts=new Set(['command-center.js','customer.js','business-memory.js','knowledge-search.js','knowledge.js']);
const banner='<nav aria-label="Synthetic demo navigation" style="background:#f9dd81;color:#27231a;padding:10px 16px;font:600 13px system-ui;display:flex;gap:14px;align-items:center;flex-wrap:wrap"><strong>SYNTHETIC INVESTOR DEMO — all records are fictitious; no live integrations or AI.</strong><a style="color:#27231a" href="/">Command Center</a><a style="color:#27231a" href="/customer.html?id=1">Customer 360</a><a style="color:#27231a" href="/memory">Business Memory</a><a style="color:#27231a" href="/commitments">Commitments</a><a style="color:#27231a" href="/opportunities">Sales signals</a><a style="color:#27231a" href="/knowledge.html">Knowledge Brain</a></nav>';
const label=html=>/<body(?:\s[^>]*)?>/i.test(html)?html.replace(/<body(?:\s[^>]*)?>/i,match=>match+banner):html.replace(/<header(?:\s[^>]*)?>/i,match=>banner+match);

function makeFixtures(now=new Date()){
    const date=days=>new Date(+now+days*DAY).toISOString();
    const day=days=>date(days).slice(0,10);
    const clients=[
        {id:1,name:'Demo Alder Matrix Labs',email:'procurement@alder-matrix.example',tags:['Priority','Packaging']},
        {id:2,name:'Demo Birchlight Foods',email:'buyer@birchlight.example',tags:['Quotation','New account']},
        {id:3,name:'Demo Cedar Thread Industries',email:'purchasing@cedar-thread.example',tags:['Quality review']},
        {id:4,name:'Demo Dunevale Supply',email:'orders@dunevale.example',tags:['Inactive']},
        {id:5,name:'Demo Emberlane Products',email:'contact@emberlane.example',tags:['Samples']}
    ].map(c=>({...c,phone:null,created_at:date(-90)}));
    const m=(id,client_id,channel,direction,days,subject,raw_text,thread)=>({id,client_id,channel,direction,message_ts:date(days),created_at:date(days),subject,raw_text,
        sender_email:direction==='inbound'?clients.find(c=>c.id===client_id).email:'sales@asterfield.example',
        gmail_mailbox_key:channel==='gmail'?'demo-mailbox':null,gmail_thread_id:channel==='gmail'?thread:null});
    const messages=[
        m(101,1,'gmail','inbound',-15,'Packaging quotation request','Please quote 10,000 cartons for the January delivery window. Include lead time and sample status.','alder-quote'),
        m(102,1,'gmail','outbound',-14,'RE: Packaging quotation request','We will send the revised quotation and carton specifications on Thursday.','alder-quote'),
        m(103,1,'whatsapp','inbound',-12,'Packaging sample check','Can you share the packaging samples and quality certificate?'),
        m(104,1,'whatsapp','outbound',-11,'Sample dispatch','We will dispatch the packaging samples on Monday. The quality certificate is still pending.'),
        m(105,1,'gmail','inbound',-4,'Delivery confirmation','Please confirm delivery timing for the January order before production starts.','alder-delivery'),
        m(106,1,'whatsapp','outbound',-1,'Delivery follow-up','We will confirm the delivery schedule after our logistics review.'),
        m(201,2,'gmail','inbound',-8,'Quotation — 5,000 pouches','Please send your quotation for 5,000 pouches with MOQ and payment terms.','birch-quote'),
        m(202,2,'gmail','inbound',-5,'RE: Quotation — 5,000 pouches','Following up on our quotation request. We need the price this week.','birch-quote'),
        m(301,3,'gmail','inbound',-9,'Quality report request','Can you provide the revised quality report for batch Q14?','cedar-quality'),
        m(302,3,'gmail','outbound',-7,'RE: Quality report request','We will provide the revised quality report after internal review.','cedar-quality'),
        m(303,3,'whatsapp','inbound',-2,'Technical meeting','Tuesday works for the technical review.'),
        m(401,4,'gmail','inbound',-47,'Previous supply order','Thank you for the last delivery. We will contact you when stock runs low.','dune-order'),
        m(501,5,'whatsapp','inbound',-3,'Sample request','Please send three material samples for our evaluation.'),
        m(502,5,'whatsapp','outbound',-2,'Sample request update','We will arrange three sample packs this week.')
    ];
    const tasks=[
        {id:1,client_id:1,source_message_id:105,task_type:'Confirm delivery',description:'Review logistics and confirm the January delivery date.',status:'overdue',due_date:day(-1)},
        {id:2,client_id:2,source_message_id:202,task_type:'Send quotation',description:'Prepare quotation with MOQ and payment terms.',status:'overdue',due_date:day(-2)},
        {id:3,client_id:3,source_message_id:302,task_type:'Quality report',description:'Check revised batch report with the technical team.',status:'pending',due_date:day(2)},
        {id:4,client_id:5,source_message_id:502,task_type:'Dispatch samples',description:'Prepare three sample packs.',status:'pending',due_date:day(3)}
    ];
    const meetings=[
        {id:1,client_id:1,source_message_id:105,meeting_datetime:date(2)},
        {id:2,client_id:3,source_message_id:303,meeting_datetime:date(5)}
    ];
    return {clients,messages,tasks,meetings,asOf:new Date(now)};
}
const compare=(a,b)=>Date.parse(b.message_ts)-Date.parse(a.message_ts)||b.id-a.id;
function profile(data,c){
    const messages=data.messages.filter(m=>m.client_id===c.id).sort(compare);
    return {...c,message_count:messages.length,last_contact:messages[0]?.message_ts||null,
        open_tasks:data.tasks.filter(t=>t.client_id===c.id&&t.status!=='done').length,
        upcoming_meetings:data.meetings.filter(m=>m.client_id===c.id&&Date.parse(m.meeting_datetime)>=+data.asOf).length};
}
function summary(data){
    return {clients:data.clients.length,totalMessages:data.messages.length,pending:data.tasks.filter(t=>t.status!=='done').length,
        overdue:data.tasks.filter(t=>t.status==='overdue').length,upcomingMeetings:data.meetings.filter(m=>Date.parse(m.meeting_datetime)>=+data.asOf).length,synthetic:true};
}

// Limited, explicit in-memory equivalent for the existing loader queries.
// It is not a SQL emulator or evidence of live database/RLS correctness.
function fixturePool(data){
    const p=c=>profile(data,c);
    const customer=id=>data.clients.find(c=>c.id===id);
    const name=id=>customer(id)?.name||null;
    const within=(m,start,end)=>Date.parse(m.message_ts)>=+new Date(start)&&Date.parse(m.message_ts)<=+new Date(end);
    const records=(id,channel)=>data.messages.filter(m=>m.client_id===id&&(!channel||m.channel===channel)).sort(compare);
    return {currentWorkspace:()=>WS,query:async(sql,params)=>{
        if(params[0]!==WS.id)throw new Error('Unknown fixture scope');
        const [,id,...rest]=params;let rows;
        if(sql===SEARCH_SQL){
            const [terms,from,to,clientId]=params.slice(1);
            rows=data.messages.filter(m=>(!clientId||m.client_id===clientId)&&(!from||m.message_ts.slice(0,10)>=from)&&(!to||m.message_ts.slice(0,10)<=to))
                .map(m=>{
                    const subject=m.subject||'',customerName=name(m.client_id)||'';
                    const haystack=[subject,m.raw_text,customerName,m.sender_email].join(' ').toLowerCase();
                    const score=terms.filter(term=>haystack.includes(term)).length;
                    const hits=terms.map(term=>m.raw_text.toLowerCase().indexOf(term)).filter(i=>i>=0);
                    const offset=hits.length?Math.max(0,Math.min(...hits)-140):0;
                    return {id:m.id,client_id:m.client_id,channel:m.channel,direction:m.direction,message_ts:m.message_ts,
                        subject,customer:customerName,sender:m.sender_email,excerpt:m.raw_text.slice(offset,offset+900),score};
                }).filter(m=>!terms.length||m.score>0).sort((a,b)=>b.score-a.score||compare(a,b)).slice(0,12);
        }else if(sql===SOURCE_SQL){
            rows=data.messages.filter(m=>m.id===id).map(m=>({id:m.id,channel:m.channel,direction:m.direction,message_ts:m.message_ts,subject:m.subject,sender:m.sender_email,customer:name(m.client_id),text:m.raw_text}));
        }else if(sql===OPPORTUNITIES_SQL){
            rows=data.messages.filter(m=>m.direction==='inbound'&&within(m,id,rest[0])).sort(compare).slice(0,rest[1]).map(m=>({...m,client_name:name(m.client_id)}));
        }else if(sql===COMMITMENTS_SQL){
            rows=data.messages.filter(m=>m.direction==='outbound'&&within(m,id,rest[0])).sort(compare).slice(0,rest[1]).map(m=>({...m,client_name:name(m.client_id)}));
        }else if(sql===FOLLOWUPS_SQL){
            const [end,cutoff,limit]=rest;const seen=new Set();
            rows=data.messages.filter(m=>m.channel==='gmail'&&m.gmail_thread_id&&within(m,id,end)).sort(compare).filter(m=>{
                const key=m.gmail_mailbox_key+'|'+m.gmail_thread_id;
                if(seen.has(key))return false;seen.add(key);
                return m.direction==='inbound'&&Date.parse(m.message_ts)<=+new Date(cutoff);
            }).sort((a,b)=>-compare(a,b)).slice(0,limit).map(m=>({...m,client_name:name(m.client_id),excerpt:m.raw_text.slice(0,240)}));
        }else if(sql.startsWith('SELECT c.id,c.name,c.email,c.phone,c.tags,c.created_at,')){
            rows=customer(id)?[p(customer(id))]:[];
        }else if(sql.startsWith('SELECT id FROM messages WHERE organization_id=$1')){
            rows=records(id,rest[1]).filter(m=>m.id===rest[0]).map(m=>({id:m.id}));
        }else if(sql.startsWith('SELECT m.id,m.channel,m.direction,LEFT(m.subject,500)')){
            const [channel,before,limit]=rest;const all=records(id,channel);
            const start=before==null?0:all.findIndex(m=>m.id===before)+1;
            rows=all.slice(start,start+limit).map(m=>({id:m.id,channel:m.channel,direction:m.direction,subject:m.subject,text:m.raw_text,text_truncated:false,event_at:m.message_ts}));
        }else if(sql.startsWith('SELECT id,task_type,LEFT(description,2000)')){
            rows=data.tasks.filter(t=>t.client_id===id&&t.status!=='done').sort((a,b)=>a.due_date.localeCompare(b.due_date)).slice(0,30);
        }else if(sql.startsWith('SELECT id,meeting_datetime,source_message_id FROM meetings')){
            rows=data.meetings.filter(m=>m.client_id===id).sort((a,b)=>Date.parse(b.meeting_datetime)-Date.parse(a.meeting_datetime)).slice(0,20);
        }else throw new Error('Unexpected fixture query');
        return {rows};
    }};
}
function send(res,status,value,type='application/json; charset=utf-8'){
    res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    res.end(type.startsWith('application/json')?JSON.stringify(value):value);
}
async function body(req){
    let size=0;const chunks=[];
    for await(const chunk of req){size+=chunk.length;if(size>8192)throw Object.assign(Error('Request too large'),{status:413});chunks.push(chunk);}
    try{return JSON.parse(Buffer.concat(chunks).toString());}catch(_){throw Object.assign(Error('Invalid JSON'),{status:400});}
}
function startDemoServer({port=4177,now=new Date()}={}){
    if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid local demo port');
    const data=makeFixtures(now),pool=fixturePool(data);
    const server=http.createServer(async(req,res)=>{
        try{
            const host='127.0.0.1:'+server.address().port;
            if(req.headers.host!==host)return send(res,403,{error:'Local demo requires loopback host'});
            const url=new URL(req.url,'http://'+host),pathname=url.pathname,method=req.method;
            if(url.origin!=='http://'+host)return send(res,403,{error:'Invalid origin'});
            if(method==='POST'&&req.headers.origin!=='http://'+host)return send(res,403,{error:'Local demo requires same origin'});
            if(method==='GET'){
                if(pages.has(pathname))return send(res,200,label(await fs.readFile(path.join(PUBLIC,pages.get(pathname)),'utf8')),'text/html; charset=utf-8');
                if(scripts.has(pathname.slice(1)))return send(res,200,await fs.readFile(path.join(PUBLIC,pathname.slice(1))),'text/javascript; charset=utf-8');
                if(pathname==='/api/workspace')return send(res,200,WS);
                if(pathname==='/api/summary')return send(res,200,summary(data));
                if(pathname==='/api/clients')return send(res,200,data.clients.map(c=>profile(data,c)));
                if(pathname==='/api/memory/capabilities')return send(res,200,{privateAnswerConfigured:false,synthetic:true});
                const source=pathname.match(/^\/api\/memory\/sources\/([1-9]\d*)$/);
                if(source){
                    const {rows}=await pool.query(SOURCE_SQL,[WS.id,Number(source[1])]);
                    return rows.length?send(res,200,{citation:'M'+source[1],...rows[0],synthetic:true}):send(res,404,{error:'Synthetic source not found'});
                }
                const client=pathname.match(/^\/api\/clients\/([^/]+)\/360$/);
                if(client)return send(res,200,{...await loadCustomer360(pool,WS,client[1],Object.fromEntries(url.searchParams)),synthetic:true});
                if(pathname==='/api/opportunity-signals'||pathname==='/opportunities'){
                    const signals=await loadOpportunitySignals(pool,WS,data.asOf);
                    return pathname==='/opportunities'?send(res,200,label(renderOpportunityPage(signals)),'text/html; charset=utf-8'):send(res,200,{...signals,synthetic:true});
                }
                if(pathname==='/api/action-signals'||pathname==='/commitments'){
                    const signals=await loadActionSignals(pool,WS,data.asOf);
                    return pathname==='/commitments'?send(res,200,label(renderPage(signals)),'text/html; charset=utf-8'):send(res,200,{...signals,synthetic:true});
                }
            }
            if(method==='POST'&&pathname==='/api/memory/search'){
                if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return send(res,415,{error:'JSON required'});
                const result=await searchMemory(pool,WS,await body(req));
                return send(res,200,{...result,note:'Synthetic messages only. '+result.note,synthetic:true});
            }
            if(method==='POST'&&pathname==='/api/memory/answer')return send(res,503,{error:'AI is deliberately disabled in the synthetic demo.'});
            return send(res,404,{error:'Not available in the standalone synthetic demo'});
        }catch(err){
            if(res.destroyed)return;
            const status=err instanceof MemoryInputError?400:err instanceof Customer360Error?err.status:err.status||500;
            return send(res,status,{error:status<500?err.message:'Synthetic demo unavailable'});
        }
    });
    return new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(port,'127.0.0.1',()=>resolve(server));
    });
}

if(require.main===module){
    const port=process.argv[2]===undefined?4177:Number(process.argv[2]);
    if(process.env.VERCEL){console.error('Synthetic demo must not run on Vercel.');process.exitCode=1;}
    else startDemoServer({port}).then(server=>console.log('SYNTHETIC DEMO (no live data or AI): http://127.0.0.1:'+server.address().port)).catch(err=>{console.error('Could not start local demo:',err.message);process.exitCode=1;});
}
module.exports={startDemoServer,makeFixtures,fixturePool,summary,WS};
