'use strict';
const formatDate=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true});
function dateLabel(value){return value&&Number.isFinite(Date.parse(value))?formatDate.format(new Date(value))+' IST':'Not synced yet';}
async function refreshZohoState(accountId,button){
    try{
        const signal=typeof AbortSignal!=='undefined'&&typeof AbortSignal.timeout==='function'?AbortSignal.timeout(6500):undefined;
        const response=await fetch('/api/zoho/status',{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal});
        if(!response.ok||response.redirected)return false;
        const data=await response.json();
        if(!Array.isArray(data?.accounts))return false;
        const account=data.accounts.find(a=>String(a.id)===String(accountId));
        const state=document.getElementById('zoho-account-state-'+accountId);
        const lastSync=document.getElementById('zoho-last-sync-'+accountId);
        const note=document.getElementById('zoho-account-note-'+accountId);
        const regionAvailable=!Array.isArray(data.regions)||data.regions.includes(account?.dc);
        const connected=data.configured===true&&account?.status==='active'&&regionAvailable;
        if(state){
            state.textContent=!data.configured?'Not enabled':!account?'Unavailable':!regionAvailable?'Region setup required':connected?'Connected':'Reconnect needed';
            state.className='status '+(connected?'connected':'needs-attention');
        }
        if(lastSync)lastSync.textContent=dateLabel(account?.last_sync_at);
        if(note)note.hidden=!account?.sync_error;
        button.disabled=!connected||!!account?.busy;
        button.textContent=account?.busy?'Sync in progress':!connected?'Unavailable':'Sync now';
        return true;
    }catch(_){return false; /* Keep the last confirmed account status. */}
}
for(const button of document.querySelectorAll('.zoho-sync')){
    const accountId=Number(button.dataset.accountId);
    if(!Number.isSafeInteger(accountId)||accountId<=0||accountId>2147483647){button.disabled=true;continue;}
    const status=document.getElementById('zoho-sync-status-'+accountId);
    if(!status)continue;
    let inFlight=false;
    async function sync(){
        if(inFlight||button.disabled)return;
        inFlight=true;
        button.disabled=true;button.textContent='Syncing…';
        status.textContent='Importing Inbox and Sent email…';
        try{
            const response=await fetch('/api/zoho/sync',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({accountId})});
            if(response.status===409){status.textContent='Mailbox unavailable, requires reconnect, or is already syncing. Check account status and retry.';return;}
            if(!response.ok||response.redirected)throw Error('Sync request failed');
            const result=await response.json();
            if(!result||typeof result!=='object'||Array.isArray(result))throw Error('Invalid response');
            if(result.busy===true||result.busy>0){status.textContent='Mailbox already syncing. Try again later.';return;}
            if(result.error){status.textContent='Mailbox could not fully sync. Check account status and retry.';return;}
            const imported=Number.isSafeInteger(result.imported)&&result.imported>=0?result.imported:null;
            if(imported===null)throw Error('Invalid sync count');
            status.textContent=imported+' new messages imported.'+(result.errors>0?' Some older messages could not be imported. Check status and retry.':result.pending===true?' More Inbox/Sent pages may remain. Sync again; full mailbox history is not confirmed.':' Open Unified Inbox to review your messages.');
        }catch(_){status.textContent='Could not import Zoho Mail. Reconnect if needed and try again.';}
        finally{
            const refreshed=await refreshZohoState(accountId,button);
            if(!refreshed){button.disabled=false;button.textContent='Sync now';}
            inFlight=false;
        }
    }
    button.addEventListener('click',sync);
    // The server renders this marker only for a signed, unexpired intent
    // bound to the current authenticated workspace+session. Never inspect
    // query parameters or auto-start based on an account's "connected" status.
    if(button.dataset.initialSync==='true'){
        delete button.dataset.initialSync;
        void sync();
    }
}
