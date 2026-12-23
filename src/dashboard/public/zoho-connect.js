'use strict';
for(const button of document.querySelectorAll('.zoho-sync')){
    const accountId=Number(button.dataset.accountId);
    if(!Number.isSafeInteger(accountId)||accountId<=0||accountId>2147483647){button.disabled=true;continue;}
    const status=document.getElementById('zoho-sync-status-'+accountId);
    if(!status)continue;
    button.addEventListener('click',async()=>{
        button.disabled=true;
        status.textContent='Syncing Zoho Mail…';
        try{
            const response=await fetch('/api/zoho/sync',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({accountId})});
            if(response.status===409){status.textContent='Mailbox unavailable, requires reconnect, or is already syncing. Refresh account status and retry.';return;}
            if(!response.ok||response.redirected)throw Error('Sync request failed');
            const result=await response.json();
            if(!result||typeof result!=='object'||Array.isArray(result))throw Error('Invalid response');
            if(result.busy===true||result.busy>0){status.textContent='Mailbox already syncing. Try again later.';return;}
            if(result.errors>0||result.error){status.textContent='Mailbox could not fully sync. Check account status and retry.';return;}
            const imported=Number.isSafeInteger(result.imported)&&result.imported>=0?result.imported:null;
            if(imported===null)throw Error('Invalid sync count');
            status.textContent=imported+' new messages imported.'+(result.pending===true?' More Inbox/Sent pages may remain. Sync again; full mailbox history is not confirmed.':' Refresh for mailbox status.');
        }catch(_){status.textContent='Could not sync Zoho Mail. Check account status and try again.';}
        finally{button.disabled=false;}
    });
}
