(function(root){const api=(function demoCore(){
  'use strict';
  const DAY=86400000;
  const customers=[
    {id:1,name:'Demo Alder Matrix Labs',email:'procurement@alder-matrix.example',industry:'Packaging',tags:['Priority','Quotation']},
    {id:2,name:'Demo Birchlight Foods',email:'buyer@birchlight.example',industry:'FMCG',tags:['New account']},
    {id:3,name:'Demo Cedar Thread Industries',email:'purchasing@cedar-thread.example',industry:'Manufacturing',tags:['Quality review']},
    {id:4,name:'Demo Dunevale Supply',email:'orders@dunevale.example',industry:'Distribution',tags:['Inactive']},
    {id:5,name:'Demo Emberlane Products',email:'contact@emberlane.example',industry:'Consumer goods',tags:['Samples']}
  ];
  const specs=[
    [101,1,'gmail','inbound',-15,'Packaging quotation request','Please quote 10,000 cartons for the January delivery window. Include lead time and sample status.','alder-quote'],
    [102,1,'gmail','outbound',-14,'RE: Packaging quotation request','We will send the revised quotation and carton specifications on Thursday.','alder-quote'],
    [103,1,'whatsapp','inbound',-12,'Packaging sample check','Can you share the packaging samples and quality certificate?',null],
    [104,1,'whatsapp','outbound',-11,'Sample dispatch','We will dispatch the packaging samples on Monday. The quality certificate is still pending.',null],
    [105,1,'gmail','inbound',-4,'Delivery confirmation','Please confirm delivery timing for the January order before production starts.','alder-delivery'],
    [106,1,'whatsapp','outbound',-1,'Delivery follow-up','We will confirm the delivery schedule after our logistics review.',null],
    [201,2,'gmail','inbound',-8,'Quotation — 5,000 pouches','Please send your quotation for 5,000 pouches with MOQ and payment terms.','birch-quote'],
    [202,2,'gmail','inbound',-5,'RE: Quotation — 5,000 pouches','Following up on our quotation request. We need the price this week.','birch-quote'],
    [301,3,'gmail','inbound',-9,'Quality report request','Can you provide the revised quality report for batch Q14?','cedar-quality'],
    [302,3,'gmail','outbound',-7,'RE: Quality report request','We will provide the revised quality report after internal review.','cedar-quality'],
    [303,3,'whatsapp','inbound',-2,'Technical meeting','Tuesday works for the technical review.',null],
    [401,4,'gmail','inbound',-47,'Previous supply order','Thank you for the last delivery. We will contact you when stock runs low.','dune-order'],
    [501,5,'whatsapp','inbound',-3,'Sample request','Please send three material samples for our evaluation.',null],
    [502,5,'whatsapp','outbound',-2,'Sample request update','We will arrange three sample packs this week.',null]
  ];
  function fixture(now=new Date()){
    const date=d=>new Date(+now+d*DAY).toISOString();
    const messages=specs.map(([id,customerId,channel,direction,days,subject,text,thread])=>({id,customerId,channel,direction,timestamp:date(days),subject,text,thread}));
    const tasks=[
      {id:1,customerId:1,sourceId:105,title:'Confirm delivery',description:'Review logistics and confirm the January delivery date.',status:'overdue',due:date(-1)},
      {id:2,customerId:2,sourceId:202,title:'Send quotation',description:'Prepare quotation with MOQ and payment terms.',status:'overdue',due:date(-2)},
      {id:3,customerId:3,sourceId:302,title:'Quality report',description:'Review revised report with the technical team.',status:'pending',due:date(2)},
      {id:4,customerId:5,sourceId:502,title:'Dispatch samples',description:'Prepare three sample packs.',status:'pending',due:date(3)}
    ];
    const meetings=[{id:1,customerId:1,sourceId:105,timestamp:date(2)},{id:2,customerId:3,sourceId:303,timestamp:date(5)}];
    return {customers:customers.map(c=>({...c,tags:[...c.tags]})),messages,tasks,meetings,now:new Date(now).toISOString()};
  }
  const order=(a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp)||b.id-a.id;
  function timeline(data,customerId=null,channel='all'){
    return data.messages.filter(m=>(customerId===null||m.customerId===customerId)&&(channel==='all'||m.channel===channel)).sort(order);
  }
  function profile(data,id){
    const customer=data.customers.find(c=>c.id===id);if(!customer)return null;
    const messages=timeline(data,id);
    return {...customer,messages,tasks:data.tasks.filter(t=>t.customerId===id),meetings:data.meetings.filter(m=>m.customerId===id),lastContact:messages[0]?.timestamp||null};
  }
  function metrics(data){
    return {customers:data.customers.length,messages:data.messages.length,tasks:data.tasks.filter(t=>t.status!=='done').length,overdue:data.tasks.filter(t=>t.status==='overdue').length,meetings:data.meetings.filter(m=>Date.parse(m.timestamp)>=Date.parse(data.now)).length};
  }
  const stop=new Set('a an the to for of in on at from and or is are was were be have has had do does did it its this that with we us our me i you your what which who when where why how can could should would tell show give please about all any my business customer customers company latest recent list find'.split(' '));
  function search(data,question,from='',to=''){
    if(typeof question!=='string'||question.length>500||!question.trim())throw Error('Enter a question or keywords (1–500 characters).');
    if((from&&!/^\d{4}-\d{2}-\d{2}$/.test(from))||(to&&!/^\d{4}-\d{2}-\d{2}$/.test(to))||(from&&to&&from>to))throw Error('Choose a valid date range.');
    const terms=[...new Set((question.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)||[]).filter(x=>!stop.has(x)))].slice(0,10);
    if(!terms.length&&!from&&!to)throw Error('Enter specific keywords or a date range.');
    return data.messages.filter(m=>(!from||m.timestamp.slice(0,10)>=from)&&(!to||m.timestamp.slice(0,10)<=to))
      .map(m=>{const c=data.customers.find(c=>c.id===m.customerId);const text=[m.subject,m.text,c.name,c.email].join(' ').toLowerCase();return {...m,citation:'M'+m.id,customer:c.name,score:terms.filter(t=>text.includes(t)).length};})
      .filter(m=>!terms.length||m.score>0).sort((a,b)=>b.score-a.score||order(a,b)).slice(0,12);
  }
  function signals(data){
    const recent=timeline(data).filter(m=>Date.parse(data.now)-Date.parse(m.timestamp)<=90*DAY);
    const promise=/(?:^|[.!?]\s+)(?:we|i)\s+will\s+(send|share|deliver|provide|confirm|call|schedule|submit|dispatch|arrange|update|complete|pay|reply|follow\s+up)\b[^.!?\n]*/i;
    const commitments=recent.filter(m=>m.direction==='outbound').flatMap(m=>{const match=m.text.match(promise);return match?[{...m,action:match[1],quote:match[0].trim().replace(/^[.!?]\s*/, '')}]:[];});
    const seen=new Set(),followups=recent.filter(m=>{if(m.channel!=='gmail'||!m.thread||seen.has(m.thread))return false;seen.add(m.thread);return m.direction==='inbound'&&Date.parse(data.now)-Date.parse(m.timestamp)>=3*DAY;});
    return {commitments,followups};
  }
  return {fixture,timeline,profile,metrics,search,signals};
})();if(typeof module==='object'&&module.exports)module.exports=api;else root.InvestorDemo=api;})(typeof globalThis==='object'?globalThis:this);
