(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  else {root.RBCommandCenter=api;root.addEventListener('DOMContentLoaded',()=>api.mount(root.document,root.fetch.bind(root)));}
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const count=n=>n!==null&&n!==undefined&&n!==''&&Number.isSafeInteger(Number(n))&&Number(n)>=0?Number(n):null;
  const date=v=>v&&Number.isFinite(Date.parse(v))?Date.parse(v):null;
  const label=c=>String(c.name||c.email||c.phone||'Unnamed customer');
  function relationships(rows,query='',limit=12){
    const q=String(query).trim().toLowerCase();
    return (Array.isArray(rows)?rows:[]).filter(c=>c&&c.id!=null&&[c.name,c.email,c.phone].some(v=>String(v||'').toLowerCase().includes(q)))
      .map(c=>({id:String(c.id),name:label(c),email:String(c.email||''),phone:String(c.phone||''),messages:count(c.message_count),tasks:count(c.open_tasks),lastContact:date(c.last_contact)}))
      .sort((a,b)=>(b.lastContact??-Infinity)-(a.lastContact??-Infinity)||(b.messages??0)-(a.messages??0)||a.name.localeCompare(b.name))
      .slice(0,limit);
  }
  function signals(summary,clients,now=Date.now()){
    const result=[];
    if(summary&&count(summary.overdue)>0)result.push({title:'Overdue tasks need review',detail:count(summary.overdue)+' overdue tasks in this workspace',kind:'Review'});
    if(Array.isArray(clients)){
      const stale=clients.filter(c=>date(c?.last_contact)!==null&&now-date(c.last_contact)>30*86400000).length;
      const open=clients.filter(c=>count(c?.open_tasks)>0).length;
      if(stale)result.push({title:'Inactive relationships',detail:stale+' customers with no recorded contact for over 30 days',kind:'Review'});
      if(open)result.push({title:'Customers with open tasks',detail:open+' customer records have open tasks',kind:'Follow up'});
    }
    if(summary&&count(summary.upcomingMeetings)>0)result.push({title:'Upcoming meetings',detail:count(summary.upcomingMeetings)+' scheduled meetings in the workspace',kind:'Prepare'});
    return result;
  }
  const fmt=n=>n==null?'—':Number(n).toLocaleString('en-IN');
  const fmtDate=n=>n==null?'No recorded contact':new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(n);
  function mount(doc,fetcher){
    const $=id=>doc.getElementById(id);
    let state={clients:null,summary:null,workspace:null};
    let generation=0;
    const text=(tag,value,cls)=>{const e=doc.createElement(tag);e.textContent=value;if(cls)e.className=cls;return e;};
    const show=(c)=>{
      const panel=$('selected-client');
      panel.replaceChildren(text('h2',c.name),text('p',c.email||c.phone||'No contact address on record','muted'));
      panel.append(text('p',fmt(c.messages)+' recorded messages · '+fmt(c.tasks)+' open tasks'),text('p',fmtDate(c.lastContact),'muted'));
      const link=text('a','View Customer 360°');link.href='/customer.html?id='+encodeURIComponent(c.id);panel.append(link);
    };
    function renderGraph(){
      const graph=$('relationship-nodes');graph.replaceChildren();
      const panel=$('selected-client');
      if(!state.clients){$('graph-count').textContent='Records unavailable';graph.append(text('p','Customer data unavailable.','muted'));panel.replaceChildren(text('p','No customer selected.','muted'));return;}
      const rows=relationships(state.clients,$('search').value);
      $('graph-count').textContent=rows.length+' shown · '+state.clients.length+' customer records';
      for(const c of rows){
        const button=text('button','', 'client-node');
        button.type='button';button.append(text('strong',c.name),text('small',fmt(c.messages)+' messages'));
        button.addEventListener('click',()=>{graph.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'));button.setAttribute('aria-pressed','true');show(c);});
        button.setAttribute('aria-pressed','false');graph.append(button);
      }
      if(rows.length)graph.firstElementChild.click();else{graph.append(text('p','No matching customer records.','muted'));panel.replaceChildren(text('p','No customer selected.','muted'));}
    }
    async function read(url,shape){
      const res=await fetcher(url,{cache:'no-store',credentials:'same-origin'});
      if(!res.ok)throw new Error('Request failed');
      const value=await res.json();if(!shape(value))throw new Error('Invalid response');return value;
    }
    async function load(){
      const g=++generation;
      $('refresh').disabled=true;$('status').textContent='Refreshing workspace data…';
      const results=await Promise.allSettled([read('/api/workspace',v=>v&&typeof v.name==='string'),read('/api/summary',v=>v&&typeof v==='object'&&!Array.isArray(v)),read('/api/clients',Array.isArray)]);
      if(g!==generation)return;
      const [w,s,c]=results.map(r=>r.status==='fulfilled'?r.value:null);
      state={workspace:w,summary:s,clients:c};
      $('workspace').textContent=w?.name||'Workspace unavailable';
      for(const [k,id] of [['clients','metric-clients'],['totalMessages','metric-messages'],['pending','metric-tasks'],['upcomingMeetings','metric-meetings']])$(id).textContent=fmt(s?count(s[k]):null);
      const el=$('signals');el.replaceChildren();
      for(const signal of signals(s,c)){const row=text('article','','signal');row.append(text('small',signal.kind,'tag'),text('h3',signal.title),text('p',signal.detail,'muted'));el.append(row);}
      if(!el.children.length)el.append(text('p',s&&c?'No signals matched the current rules.':'Not enough data to evaluate signals.','muted'));
      renderGraph();
      $('status').textContent=results.every(r=>r.status==='fulfilled')?'Updated just now · based on recorded workspace data':'Some data could not be loaded. Missing figures are shown as unavailable.';
      $('refresh').disabled=false;
    }
    $('refresh').addEventListener('click',load);$('search').addEventListener('input',renderGraph);load();
  }
  return {relationships,signals,mount};
});
