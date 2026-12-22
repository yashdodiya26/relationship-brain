'use strict';
const el=id=>document.getElementById(id);
const form=el('search'), status=el('status'), results=el('results');
function node(tag,text,cls){const x=document.createElement(tag);x.textContent=text||'';if(cls)x.className=cls;return x;}
form.addEventListener('submit',async e=>{
    e.preventDefault();results.replaceChildren();status.textContent='Searching…';
    const submit=form.querySelector('button');submit.disabled=true;
    try{
        const r=await fetch('/api/memory/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:el('question').value,from:el('from').value,to:el('to').value}),cache:'no-store'});
        const data=await r.json();if(!r.ok)throw new Error(data.error||'Search unavailable.');
        status.textContent=data.sources.length?data.sources.length+' source(s) found. '+data.note:'No matching evidence. Try other keywords or dates.';
        for(const s of data.sources){
            const card=node('article'), heading=node('h3','['+s.citation+'] '+(s.subject||s.customer||'Message')), meta=node('p',[s.channel,s.direction,s.customer,s.timestamp].filter(Boolean).join(' · '),'meta');
            card.append(heading,meta,node('p',s.excerpt||'No text excerpt available.'));
            const b=node('button','View original text'), source=node('div','','source');source.hidden=true;
            b.addEventListener('click',async()=>{
                if(!source.hidden){source.hidden=true;b.textContent='View original text';return;}
                b.disabled=true;source.hidden=false;source.textContent='Loading…';
                try{const rr=await fetch('/api/memory/sources/'+encodeURIComponent(s.messageId),{cache:'no-store'});const d=await rr.json();if(!rr.ok)throw new Error(d.error||'Source unavailable');source.textContent=d.text||'No message text.';b.textContent='Hide original text';}catch(_){source.textContent='Source unavailable.';}finally{b.disabled=false;}
            });card.append(b,source);results.append(card);
        }
    }catch(err){status.textContent=err.message||'Search unavailable.';}finally{submit.disabled=false;}
});