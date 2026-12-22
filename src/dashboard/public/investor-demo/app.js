'use strict';
const core=globalThis.InvestorDemo;
const $=id=>document.getElementById(id);
let data=core.fixture(),view='overview',selected=1,channel='all',filter='';
const panel=$('panel'),names={overview:'Command Center',inbox:'Unified Inbox',customer:'Customer 360°',memory:'Ask Your Business',commitments:'Commitment Intelligence'};
const customerName=id=>data.customers.find(c=>c.id===id)?.name||'Unknown customer';
const fmt=d=>new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(d));
function el(tag,text='',cls=''){const n=document.createElement(tag);n.textContent=String(text);if(cls)n.className=cls;return n;}
function box(cls=''){return el('div','',cls);}
function button(text,fn,cls='secondary'){const b=el('button',text,cls);b.type='button';b.addEventListener('click',fn);return b;}
function card(title,desc){const c=box('card');c.append(el('h2',title));if(desc)c.append(el('p',desc,'muted'));return c;}
function tag(text,cls=''){return el('span',text,'tag '+cls);}
function metric(title,value,desc){const c=box('card metric');c.append(el('small',title),el('strong',value),el('small',desc));return c;}
function openSource(id){
 const m=data.messages.find(m=>m.id===id);if(!m)return;
 $('source-title').textContent='[M'+id+'] '+m.subject;
 $('source-meta').textContent=[customerName(m.customerId),m.channel,m.direction,fmt(m.timestamp),'Synthetic record'].join(' · ');
 $('source-text').textContent=m.text;$('source').showModal();
}
$('close-source').addEventListener('click',()=>$('source').close());
function message(m,citation=false){
 const row=box('list-item');const head=box('row');head.append(tag(m.channel,m.channel),el('span',fmt(m.timestamp),'muted'));row.append(head,el('h3',m.subject),el('p',m.customer||customerName(m.customerId)+' · '+m.direction,'muted'),el('p',m.text,'message-text'));
 row.append(button((citation?'View source [M':'Source [M')+m.id+']',()=>openSource(m.id)));return row;
}
function empty(text){return el('p',text,'empty');}
function showCustomer(id){selected=id;channel='all';go('customer');}
function overview(){
 const s=core.metrics(data),metrics=box('metrics');
 metrics.append(metric('Customers',s.customers,'Fictitious relationships'),metric('Messages',s.messages,'Recorded fixture messages'),metric('Open tasks',s.tasks,s.overdue+' overdue in demo'),metric('Meetings',s.meetings,'Upcoming in demo'));
 panel.append(metrics);
 const cols=box('columns');const customers=card('Relationship explorer','Select a customer to inspect the unified timeline.');
 for(const customer of data.customers){const p=core.profile(data,customer.id),r=box('list-item row'),left=box();left.append(el('h3',customer.name),el('p',customer.industry+' · '+p.messages.length+' messages','muted'));r.append(left,button('Open 360°',()=>showCustomer(customer.id)));customers.append(r);}
 const actions=card('Recommended review','Rules derived from the fictitious task and message history.');
 const signals=core.signals(data);
 for(const [title,detail,fn] of [['Overdue tasks',s.overdue+' tasks require review',()=>go('commitments')],['Possible commitments',signals.commitments.length+' first-person promises detected',()=>go('commitments')],['Unanswered threads',signals.followups.length+' latest imported inbound threads',()=>go('commitments')]]){
   const r=box('list-item');r.append(el('h3',title),el('p',detail,'muted'),button('Review',fn));actions.append(r);
 }
 cols.append(customers,actions);panel.append(cols);
}
function channelSelect(change){
 const s=document.createElement('select');s.setAttribute('aria-label','Filter by channel');
 for(const [value,label] of [['all','All channels'],['gmail','Gmail'],['whatsapp','WhatsApp']]){const o=el('option',label);o.value=value;o.selected=channel===value;s.append(o);}
 s.addEventListener('change',()=>{channel=s.value;change()});return s;
}
function labeled(text,input){const l=el('label',text);l.append(input);return l;}
function inbox(){
 const c=card('Fictitious communications','Inspect message text and sources across channels.');
 const controls=box('controls');const search=document.createElement('input');search.placeholder='Search communications';search.value=filter;search.type='search';
 const output=box();function redraw(){output.replaceChildren();const rows=core.timeline(data,null,channel).filter(m=>[m.subject,m.text,customerName(m.customerId)].join(' ').toLowerCase().includes(filter.toLowerCase()));if(!rows.length)output.append(empty('No matching messages.'));else rows.forEach(m=>output.append(message(m)));}
 search.addEventListener('input',()=>{filter=search.value;redraw()});controls.append(labeled('Channel',channelSelect(redraw)),labeled('Search',search));c.append(controls,output);panel.append(c);redraw();
}
function customer(){
 const p=core.profile(data,selected);const picker=document.createElement('select');picker.setAttribute('aria-label','Choose customer');
 data.customers.forEach(c=>{const o=el('option',c.name);o.value=c.id;o.selected=c.id===selected;picker.append(o);});
 picker.addEventListener('change',()=>showCustomer(Number(picker.value)));
 const profileCard=card(p.name,p.industry+' · '+p.email);profileCard.append(labeled('Customer',picker));const tags=box('examples');p.tags.forEach(t=>tags.append(tag(t)));profileCard.append(tags);panel.append(profileCard,el('p','Last contact: '+fmt(p.lastContact),'muted'));
 const metrics=box('metrics');metrics.append(metric('Communications',p.messages.length,'All channels'),metric('Open tasks',p.tasks.length,'Synthetic tasks'),metric('Meetings',p.meetings.length,'Recorded events'),metric('Channels',new Set(p.messages.map(m=>m.channel)).size,'Gmail / WhatsApp'));panel.append(metrics);
 const cols=box('columns'),timeline=card('Unified timeline'),side=box('stack'),tasks=card('Tasks'),meetings=card('Meetings');const list=box();
 function redraw(){list.replaceChildren();const rows=core.timeline(data,selected,channel);if(!rows.length)list.append(empty('No messages for this channel.'));else rows.forEach(m=>list.append(message(m)));}
 timeline.append(labeled('Channel',channelSelect(redraw)),list);redraw();
 if(!p.tasks.length)tasks.append(empty('No open tasks.'));p.tasks.forEach(t=>{const r=box('list-item');r.append(tag(t.status,t.status),el('h3',t.title),el('p',t.description),el('p','Due '+fmt(t.due),'muted'),button('Source [M'+t.sourceId+']',()=>openSource(t.sourceId)));tasks.append(r)});
 if(!p.meetings.length)meetings.append(empty('No recorded meetings.'));p.meetings.forEach(m=>{const r=box('list-item');r.append(el('h3',fmt(m.timestamp)),button('Source [M'+m.sourceId+']',()=>openSource(m.sourceId)));meetings.append(r)});
 side.append(tasks,meetings);cols.append(timeline,side);panel.append(cols);
}
function memory(){
 const c=card('Evidence search','Search fictitious communications with ranked keyword matches and exact message references. No model inference is performed.');
 const form=document.createElement('form');form.className='search-form';const q=document.createElement('textarea');q.maxLength=500;q.required=true;q.placeholder='Example: delivery quotation';const examples=box('examples');
 const from=document.createElement('input'),to=document.createElement('input');from.type=to.type='date';const dates=box('controls');dates.append(labeled('From (UTC)',from),labeled('To (UTC)',to));
 const status=el('p','','muted'),output=box('stack');status.setAttribute('role','status');function search(){output.replaceChildren();try{const rows=core.search(data,q.value,from.value,to.value);status.textContent=rows.length+' matching fictional source(s).';if(!rows.length)output.append(empty('No matching evidence. Try other keywords or dates.'));rows.forEach(m=>{const r=box('card');r.append(el('p','['+m.citation+'] · '+m.score+' keyword match(es)','eyebrow'),message(m,true));output.append(r);});}catch(err){status.textContent=err.message;}}
 for(const example of ['delivery quotation','quality certificate','samples'])examples.append(button(example,()=>{q.value=example;search()}));
 const submit=el('button','Find evidence','primary');submit.type='submit';form.addEventListener('submit',e=>{e.preventDefault();search()});
 form.append(labeled('Question or keywords',q),examples,dates,submit);c.append(form,status);panel.append(c,output);
}
function commitments(){
 const results=core.signals(data),cols=box('columns'),promises=card('Commitment candidates','First-person future promises detected by a simple rule; not confirmed obligations.'),followups=card('Follow-up review','Known fictitious Gmail threads with latest inbound messages at least three days old. Other channels may contain replies.');
 for(const [target,rows,type] of [[promises,results.commitments,'promise'],[followups,results.followups,'followup']]){
   if(!rows.length)target.append(empty('No candidates found.'));
   rows.forEach(m=>{const r=box('list-item');r.append(tag(type==='promise'?m.action:'Review'),el('h3',customerName(m.customerId)),el('p',m.subject,'muted'),el('p',type==='promise'?m.quote:m.text,'evidence'),el('p',fmt(m.timestamp),'muted'),button('Source [M'+m.id+']',()=>openSource(m.id)));target.append(r)});
 }cols.append(promises,followups);panel.append(cols);
}
const renders={overview,inbox,customer,memory,commitments};
function go(next){
 if(!Object.hasOwn(renders,next))return;
 if(view!==next&&next==='inbox'){channel='all';filter='';}
 view=next;$('title').textContent=names[next];panel.replaceChildren();document.querySelectorAll('#nav button').forEach(b=>b.dataset.view===next?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current'));renders[next]();
}
document.querySelectorAll('#nav button').forEach(b=>b.addEventListener('click',()=>go(b.dataset.view)));
document.querySelector('.brand').addEventListener('click',e=>{e.preventDefault();go('overview')});
$('reset').addEventListener('click',()=>{data=core.fixture();selected=1;channel='all';filter='';if($('source').open)$('source').close();go('overview')});
go('overview');
