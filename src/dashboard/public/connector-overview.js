'use strict';
(function(root){
    const syncDate=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',hour12:true});
    function syncTime(account){
        const value=account?.last_sync_at;
        return typeof value==='string'&&value.trim()&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
    }
    function state(accounts,configured=true) {
        if(!Array.isArray(accounts)||typeof configured!=='boolean') return {text:'Connection unavailable',action:'Manage',quick:false};
        if(!configured)return {text:'Not available yet · workspace setup pending',action:'View connection',quick:false};
        if(!accounts.length)return {text:'Not connected',action:'Connect',quick:true};
        const active=accounts.filter(a=>a&&a.status==='active');
        if(accounts.some(a=>a?.busy===true))return {text:'Syncing mailbox…',action:'Manage',quick:false};
        if(active.length!==accounts.length||accounts.some(a=>a?.sync_error))return {text:'Needs attention · check mailbox',action:'Review',quick:false};
        const count=active.length;
        const times=active.map(syncTime);
        const pending=times.filter(t=>t===null).length;
        if(pending===count)return {text:count+' connected · first import pending',action:'Manage',quick:false};
        const label=count+' connected mailbox'+(count===1?'':'es');
        if(pending)return {text:label+' · '+pending+' first import'+(pending===1?'':'s')+' pending',action:'Manage',quick:false};
        const oldest=Math.min(...times);
        return {text:label+' · '+(count===1?'Last sync: ':'Oldest last sync: ')+syncDate.format(new Date(oldest))+' IST',action:'Manage',quick:false};
    }
    function zohoState(data){
        if(typeof data?.configured!=='boolean')return state(null);
        const regions=data.regions;
        // A mailbox whose stored region is not configured cannot sync, even
        // when another regional client is configured and the row says active.
        const accounts=Array.isArray(data.accounts)&&Array.isArray(regions)
            ?data.accounts.map(a=>a?.status==='active'&&!regions.includes(a.dc)?{...a,status:'needs_reconnect'}:a):data.accounts;
        const value=state(accounts,data.configured);
        // Quick form has no region input. A shared multi-DC client can auto-route
        // through Zoho. Otherwise send customers to their region chooser.
        if(value.quick&&regions!==undefined){
            const valid=Array.isArray(regions)&&regions.every(dc=>['IN','US'].includes(dc))&&new Set(regions).size===regions.length;
            const canQuick=valid&&(regions.length===1||(regions.length===2&&data.autoConnect===true));
            if(!canQuick)return {...value,quick:false};
        }
        return value;
    }
    function createController(doc,fetcher,now=Date.now) {
        let epoch=0,last=-Infinity,busy=false;
        const by=id=>doc.getElementById(id);
        const authorized=role=>role==='owner'||role==='admin';
        function hide(){epoch++;busy=false;last=-Infinity;by('overview-connectors')?.classList.add('hidden');by('connector-zoho-quick')?.classList.add('hidden');}
        function render(provider,value){
            const status=by('connector-'+provider+'-status'),action=by('connector-'+provider+'-action');
            if(status)status.textContent=value.text;
            if(action){action.textContent=value.action;action.href=provider==='gmail'&&value.quick?'/connect/google':'/connect';}
            if(provider==='zoho'){
                by('connector-zoho-quick')?.classList.toggle('hidden',!value.quick);
                action?.classList.toggle('hidden',value.quick);
            }
        }
        async function read(path){const r=await fetcher(path,{cache:'no-store',credentials:'same-origin',headers:{Accept:'application/json'}});if(!r.ok||r.redirected)throw Error();return r.json();}
        async function refresh(role,force=false){
            if(!authorized(role)){hide();return;}
            if(busy||(!force&&now()-last<60000))return;
            const current=++epoch;busy=true;last=now();by('overview-connectors')?.classList.remove('hidden');
            const unavailable=()=>state(null);
            try{
                await Promise.all([
                    read('/api/gmail/status').then(data=>{if(epoch===current)render('gmail',state(data));}).catch(()=>{if(epoch===current)render('gmail',unavailable());}),
                    read('/api/zoho/status').then(data=>{if(epoch===current)render('zoho',zohoState(data));}).catch(()=>{if(epoch===current)render('zoho',unavailable());})
                ]);
            }finally{if(epoch===current)busy=false;}
        }
        return {refresh,hide};
    }
    if(typeof module==='object'&&module.exports)module.exports={state,createController};
    else if(root?.document)root.ConnectorOverview=createController(root.document,root.fetch.bind(root));
})(typeof window==='undefined'?null:window);
