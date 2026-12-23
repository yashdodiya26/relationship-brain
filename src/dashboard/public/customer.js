'use strict';

const el=id=>document.getElementById(id);
const clientId=new URLSearchParams(location.search).get('id');
let nextBefore=null, revision=0, canSearchMemory=false, profileLoaded=false;
const dateFormat=new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short'});
function date(value){const d=new Date(value);return value && Number.isFinite(+d)?dateFormat.format(d):'—';}
function textNode(tag,text,css){const node=document.createElement(tag);node.textContent=String(text??'');if(css)node.className=css;return node;}
function notice(message,isError=false){el('notice').textContent=message;el('notice').classList.toggle('error',isError);}
function source(id){
    const p=textNode('p','','source');
    if(!/^[1-9]\d*$/.test(String(id))||Number(id)>2147483647){p.textContent='Source unavailable';return p;}
    const a=textNode('a','Open source message #'+id);a.href='/inbox.html?message='+encodeURIComponent(String(id));p.append(a);return p;
}
function fillList(id,rows,render,empty){
    const root=el(id);root.replaceChildren();
    if(!rows.length){root.append(textNode('p',empty,'muted'));return;}
    rows.forEach(row=>root.append(render(row)));
}
function renderHeader(data){
    const p=data.profile;
    el('name').textContent=p.name||'Customer';
    el('identity').textContent=[p.email,p.phone].filter(Boolean).join(' • ')||'No email or phone recorded';
    el('tags').replaceChildren(...(Array.isArray(p.tags)?p.tags.map(tag=>textNode('span',tag)):[]));
    el('message-count').textContent=String(p.message_count);
    el('task-count').textContent=String(p.open_tasks);
    el('meeting-count').textContent=String(p.upcoming_meetings);
    el('last-contact').textContent=p.last_contact?date(p.last_contact):'No activity';
    fillList('tasks',data.tasks,row=>{
        const node=textNode('div','','entry');
        node.append(textNode('strong',row.task_type||'Task'),textNode('p',row.description||'No description'),textNode('p',[row.status,row.due_date?'Due '+row.due_date:'No due date'].filter(Boolean).join(' • '),'muted'));
        if(row.source_message_id)node.append(source(row.source_message_id));
        return node;
    },'No open tasks');
    fillList('meetings',data.meetings,row=>{
        const node=textNode('div','','entry');
        node.append(textNode('strong',date(row.meeting_datetime)),textNode('p','Meeting #'+row.id,'muted'));
        if(row.source_message_id)node.append(source(row.source_message_id));
        return node;
    },'No recorded meetings');
    el('profile').hidden=false;profileLoaded=true;updateMemoryLink();
}
function messageRow(row){
    const node=textNode('article','','message');
    const top=textNode('div','','top');
    top.append(textNode('span',row.channel==='gmail'?'Gmail':row.channel==='zoho'?'Zoho Mail':row.channel==='whatsapp'?'WhatsApp':row.channel||'Message',row.channel==='whatsapp'?'badge whatsapp':'badge'),
      textNode('span',row.direction||'Unknown direction','muted'),textNode('span',date(row.event_at),'muted'));
    node.append(top);
    if(row.subject)node.append(textNode('h3',row.subject));
    node.append(textNode('p',row.text||'No text content stored'));
    if(row.text_truncated)node.append(textNode('p','Preview limited to 8,000 characters.','muted'));
    node.append(source(row.id));
    return node;
}
async function load(reset){
    const request=++revision;
    if(reset){nextBefore=null;el('timeline').replaceChildren();el('more').hidden=true;}
    el('more').disabled=true;el('retry').hidden=true;
    notice(reset?'Loading customer history…':'Loading earlier messages…');
    try{
        const params=new URLSearchParams({limit:'25'});
        if(el('channel').value)params.set('channel',el('channel').value);
        if(nextBefore!==null)params.set('before',String(nextBefore));
        const res=await fetch('/api/clients/'+encodeURIComponent(clientId)+'/360?'+params,{credentials:'same-origin',cache:'no-store'});
        if(res.redirected)throw Error('Your session expired. Return to the workspace to sign in.');
        if(!res.ok)throw Error(res.status===401?'Your session expired. Return to the workspace to sign in.':res.status===403?'Workspace administrator access required.':res.status===404?'Customer not found.':'Could not load customer history. Please retry.');
        const data=await res.json();
        if(request!==revision)return;
        renderHeader(data);
        if(reset&&!data.timeline.items.length)el('timeline').append(textNode('p','No communications for this channel.','status'));
        data.timeline.items.forEach(row=>el('timeline').append(messageRow(row)));
        nextBefore=data.timeline.next_before;
        el('more').hidden=nextBefore===null;
        notice('');
    }catch(err){if(request===revision){notice(err.message||'Customer history unavailable',true);el('retry').hidden=false;if(reset){el('name').textContent='Customer unavailable';el('identity').textContent='';el('tags').replaceChildren();el('profile').hidden=true;profileLoaded=false;updateMemoryLink();}}}
    finally{if(request===revision)el('more').disabled=false;}
}
el('channel').addEventListener('change',()=>load(true));
el('more').addEventListener('click',()=>{if(nextBefore!==null)load(false);});
function updateMemoryLink(){
    const link=el('memory-link');link.hidden=!(profileLoaded&&canSearchMemory);
    if(!link.hidden)link.href='/memory?customerId='+encodeURIComponent(clientId);
}
async function checkMemoryAccess(){
    try {
        const r=await fetch('/api/workspace',{credentials:'same-origin',cache:'no-store'});
        if(!r.ok||r.redirected)return;
        const w=await r.json();
        if(w.memoryEnabled===true&&['owner','admin'].includes(w.role)){
            canSearchMemory=true;updateMemoryLink();
        }
    }catch(_){/* Keep unavailable features hidden. */}
}
el('retry').addEventListener('click',()=>load(true));
if(!clientId||!/^[1-9]\d*$/.test(clientId)||Number(clientId)>2147483647){el('name').textContent='Customer unavailable';notice('Choose a customer from your workspace.',true);}else{load(true);checkMemoryAccess();}
