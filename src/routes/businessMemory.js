'use strict';

const { searchMemory, canRead, MemoryInputError, SOURCE_SQL } = require('../services/businessMemory');
const path = require('node:path');
const {privateConfig,answerMemory}=require('../services/privateOllama');

function mountBusinessMemory(app,pool) {
    const enabled = ()=>process.env.BUSINESS_MEMORY_ENABLED==='true';
    function gate(req,res,next) {
        if(!enabled()) return res.status(404).json({error:'Not found'});
        if(!canRead(req.workspace,pool.currentWorkspace())) return res.status(403).json({error:'Workspace administrator required'});
        res.set('Cache-Control','private, no-store');
        next();
    }
    app.get('/business-memory.html',gate,(req,res)=>res.redirect('/memory'));
    app.get('/memory',gate,(req,res)=>res.sendFile(path.join(__dirname,'../dashboard/public/business-memory.html')));
    app.post('/api/memory/search',gate,async(req,res)=>{
        try {res.json(await searchMemory(pool,req.workspace,req.body));}
        catch(err){
            if(err instanceof MemoryInputError) return res.status(400).json({error:err.message});
            return res.status(503).json({error:'Memory search unavailable.'});
        }
    });
    const active = new Set(); // best-effort per server instance; private gateway must enforce global limits
    app.get('/api/memory/capabilities',gate,(req,res)=>{
        res.json({privateAnswerConfigured:!!privateConfig(req.workspace)});
    });
    app.post('/api/memory/answer',gate,async(req,res)=>{
        if(!privateConfig(req.workspace))return res.status(503).json({error:'Private AI is not configured for this workspace.'});
        if(req.body?.consent!==true)return res.status(400).json({error:'Confirm private inference before generating an answer.'});
        const id=req.workspace.id;
        if(active.has(id))return res.status(429).json({error:'A private AI request is already in progress.'});
        active.add(id);
        try{res.json(await answerMemory(pool,req.workspace,req.body));}
        catch(err){
            if(err instanceof MemoryInputError)return res.status(400).json({error:err.message});
            return res.status(503).json({error:'Private AI unavailable or answer validation failed. Evidence search remains available.'});
        }finally{active.delete(id);}
    });
    app.get('/api/memory/sources/:id',gate,async(req,res)=>{
        const id=Number(req.params.id);
        if(!/^\d+$/.test(req.params.id)||!Number.isSafeInteger(id)||id<=0||id>2147483647)
            return res.status(400).json({error:'Invalid source'});
        try {
            const {rows}=await pool.query(SOURCE_SQL,[req.workspace.id,id]);
            if(rows.length!==1)return res.status(404).json({error:'Source not found'});
            res.json({citation:'M'+id,...rows[0]});
        }catch(_){res.status(503).json({error:'Source unavailable'});}
    });
}
module.exports={mountBusinessMemory};
