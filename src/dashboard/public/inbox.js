'use strict';
const $=id=>document.getElementById(id);
const node=(tag,text='',css='')=>{const el=document.createElement(tag);el.textContent=String(text??'');if(css)el.className=css;return el;};
const format=new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short'});
const date=value=>value&&Number.isFinite(Date.parse(value))?format.format(new Date(value)):'Time not recorded';
let active={channel:'',q:''},cursor=null,listVersion=0,detailVersion=0,selectedId=null;
const validId=value=>/^[1-9]\d*$/.test(String(value))&&Number(value)<=2147483647;
function remember(id){const url=new URL(location.href);if(id===null)url.searchParams.delete('message');else url.searchParams.set('message',String(id));history.replaceState(null,'',url);}
function status(id,message,error=false){$(id).textContent=message;$(id).classList.toggle('error',error);}
async function get(url){
    const res=await fetch(url,{credentials:'same-origin',cache:'no-store'});
    if(res.redirected)throw Error('Session expired. Return to the workspace to sign in.');
    if(!res.ok){
        const data=await res.json().catch(()=>({}));
        throw Error(data.error||(res.status===401?'Session expired. Return to the workspace to sign in.':res.status===403?'Workspace administrator access required.':'Unable to load communication.'));
    }
    return res.json();
}
function badge(channel){return node('span',channel==='whatsapp'?'WhatsApp':channel==='zoho'?'Zoho Mail':channel==='gmail'?'Gmail':'Message',channel==='whatsapp'?'pill whatsapp':'pill');}
function row(record){
    const b=node('button','','message');b.type='button';b.dataset.id=String(record.id);b.setAttribute('aria-pressed',String(String(record.id)===String(selectedId)));
    const meta=node('div','','message-meta');meta.append(badge(record.channel),node('span',record.direction,'record-id'),node('span',date(record.event_at),'record-id'));
    b.append(meta,node('h3',record.customer||record.sender||'Unknown contact'),node('p',record.subject||record.preview||'(No text stored)','preview'));
    if(record.subject&&record.preview)b.append(node('p',record.preview,'preview'));
    b.append(node('span','Message #'+record.id,'record-id'));b.addEventListener('click',()=>detail(record.id));return b;
}
async function load(reset,initialId=null){
    const version=++listVersion;
    if(reset){if(initialId===null)remember(null);active={channel:$('channel').value,q:$('query').value.trim()};cursor=null;selectedId=null;detailVersion++;$('messages').replaceChildren();$('count').textContent='';$('message-detail').replaceChildren();status('detail-status','Select a message to inspect its recorded text.');$('more').hidden=true;if(initialId!==null)detail(initialId);}
    $('more').disabled=true;status('list-status',reset?'Loading communications…':'Loading earlier communications…');
    try{
        const p=new URLSearchParams({limit:'25',channel:active.channel,q:active.q});if(cursor!==null)p.set('before',String(cursor));
        const data=await get('/api/inbox?'+p);
        if(version!==listVersion)return;
        data.items.forEach(item=>$('messages').append(row(item)));
        cursor=data.next_before;$('more').hidden=cursor===null;
        const count=$('messages').children.length;$('count').textContent=count?count+' loaded':'';
        status('list-status',count===0?'No matching messages.':'');
    }catch(err){if(version===listVersion){status('list-status',err.message||'Unable to load inbox.',true);}}
    finally{if(version===listVersion)$('more').disabled=false;}
}
async function detail(id){
    if(!validId(id))return;
    const version=++detailVersion;selectedId=id;remember(id);
    $('messages').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.id===String(id))));
    const host=$('message-detail');host.replaceChildren();status('detail-status','Loading message…');
    try{
        const record=await get('/api/inbox/'+encodeURIComponent(String(id)));
        if(version!==detailVersion)return;
        const meta=node('div','','message-meta');meta.append(badge(record.channel),node('span',record.direction,'record-id'),node('span',date(record.event_at),'record-id'));
        host.append(meta,node('h3',record.subject||'(No subject)'),node('p','Customer: '+(record.customer||'Unlinked'),'field'),node('p','Recorded sender: '+(record.sender||'Unknown'),'field'),node('p','Source message #'+record.id,'record-id'));
        if(validId(record.client_id)){const link=node('a','View Customer 360 →','customer-link');link.href='/customer.html?id='+encodeURIComponent(String(record.client_id));host.append(link);}
        host.append(node('div',record.text||'No text content stored.','body'));
        if(record.text_truncated)host.append(node('p','Text preview truncated at 20,000 characters.','notice'));
        status('detail-status','');
    }catch(err){if(version===detailVersion)status('detail-status',err.message||'Unable to load message.',true);}
}
$('filters').addEventListener('submit',e=>{e.preventDefault();load(true);});
$('channel').addEventListener('change',()=>load(true));
$('more').addEventListener('click',()=>{if(cursor!==null)load(false);});
const fromSource=new URLSearchParams(location.search).get('message');
load(true,validId(fromSource)?fromSource:null);
