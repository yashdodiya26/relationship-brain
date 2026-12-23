'use strict';
const {syncZohoAccount,zohoStatus,ZohoSyncError}=require('../zoho/sync');
function mountZohoSync(app,pool,deps={}){
    const wrap=fn=>async(req,res)=>{
        res.set('Cache-Control','private, no-store');
        try{return res.json(await fn(req));}
        catch(err){
            if(err instanceof ZohoSyncError)return res.status(err.status).json({error:err.message});
            return res.status(503).json({error:'Zoho Mail is temporarily unavailable'});
        }
    };
    app.get('/api/zoho/status',wrap(req=>zohoStatus(pool,req.workspace,deps)));
    const sync=wrap(req=>syncZohoAccount(pool,req.workspace,req.body?.accountId,deps));
    app.post('/api/zoho/sync',sync);
    app.post('/api/sync/zoho',sync);
}
module.exports={mountZohoSync};
