'use strict';
const el=id=>document.getElementById(id);
const form=el('search'), status=el('status'), results=el('results'), answer=el('answer');
const submit=form.querySelector('button[type=submit]'), privateButton=el('private-answer');
let configured=false, busy=false;
const rawCustomer=new URLSearchParams(location.search).get('customerId');
const customerId=rawCustomer&&/^\d+$/.test(rawCustomer)&&Number(rawCustomer)>0&&Number(rawCustomer)<=2147483647?Number(rawCustomer):null;
if(customerId){const scope=el('customer-scope');scope.hidden=false;scope.append('Searching customer #'+customerId+' · ');const clear=document.createElement('a');clear.href='/memory';clear.textContent='Search all customers';scope.append(clear);}
if(rawCustomer!==null&&!customerId){const scope=el('customer-scope');scope.hidden=false;scope.textContent='Invalid customer selection. Open Business Memory from the dashboard.';}
function node(tag,text,cls){const x=document.createElement(tag);x.textContent=text||'';if(cls)x.className=cls;return x;}
function updateButtons(){submit.disabled=busy;privateButton.disabled=busy||!configured;privateButton.hidden=!configured;}
async function capabilities(){
    try{
        const r=await fetch('/api/memory/capabilities',{cache:'no-store'});
        if(!r.ok)throw Error();
        configured=(await r.json()).privateAnswerConfigured===true;
        el('privacy').textContent=configured?'Private AI configured (connection not yet tested). Generate sends your question and up to six bounded message excerpts to this workspace’s configured private model. No application-level external AI fallback.':'Private AI is not configured for this workspace. Evidence search does not use an AI provider.';
    }catch(_){el('privacy').textContent='Private AI configuration unavailable. Evidence search remains separate.';}
    updateButtons();
}
async function runSearch(privateMode){
    if(busy||privateMode&&!configured||!form.reportValidity())return;
    if(rawCustomer!==null&&!customerId){status.textContent='Invalid customer selection.';return;}
    results.replaceChildren();answer.replaceChildren();status.textContent=privateMode?'Retrieving evidence and contacting private AI…':'Searching…';
    busy=true;updateButtons();
    try{
        const r=await fetch(privateMode?'/api/memory/answer':'/api/memory/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:el('question').value,from:el('from').value,to:el('to').value,channel:el('channel').value,customerId,consent:privateMode}),cache:'no-store'});
        const data=await r.json();if(!r.ok)throw new Error(data.error||'Search unavailable.');
        status.textContent=data.sources.length?data.sources.length+' source(s) found. '+data.note:'No matching evidence. Try other keywords or dates.';
        if(privateMode&&data.claims.length){
            const card=node('article');card.append(node('h2','Private AI interpretation'),node('p','Source IDs and quoted text checked; conclusions are model-generated and require verification.','muted'));
            for(const c of data.claims){
                card.append(node('p',c.statement));
                for(const cite of c.citations)card.append(node('p','['+cite.id+'] “'+cite.quote+'”','meta'));
            }
            answer.append(card);
        }
        for(const s of data.sources){
            const card=node('article'), heading=node('h3','['+s.citation+'] '+(s.subject||s.customer||'Message')), meta=node('p',[s.channel,s.direction,s.customer,s.timestamp].filter(Boolean).join(' · '),'meta');
            card.append(heading,meta,node('p',s.excerpt||'No text excerpt available.'));
            const b=node('button','View original text'), source=node('div','','source');source.hidden=true;
            b.addEventListener('click',async()=>{
                if(!source.hidden){source.hidden=true;b.textContent='View original text';return;}
                b.disabled=true;source.hidden=false;source.textContent='Loading…';
                try{const rr=await fetch('/api/memory/sources/'+encodeURIComponent(s.messageId),{cache:'no-store'});const d=await rr.json();if(!rr.ok)throw new Error(d.error||'Source unavailable');source.textContent=d.text||'No message text.';b.textContent='Hide original text';}catch(_){source.textContent='Source unavailable.';}finally{b.disabled=false;}
            });card.append(b);
            const inbox=node('a','Open in Unified Inbox'); inbox.href='/inbox.html?message='+encodeURIComponent(s.messageId);inbox.className='source-link';card.append(inbox);
            if(s.customerId){const customer=node('a','Customer 360');customer.href='/customer.html?id='+encodeURIComponent(s.customerId);customer.className='source-link';card.append(customer);}
            card.append(source);results.append(card);
        }
    }catch(err){status.textContent=err.message||'Search unavailable.';}finally{busy=false;updateButtons();}
}
form.addEventListener('submit',e=>{e.preventDefault();runSearch(false);});
privateButton.addEventListener('click',()=>runSearch(true));
capabilities();
