'use strict';
const path=require('node:path');
const {parseChat,allowed,importChat,ImportError}=require('../services/whatsappChatImport');
function mountChatImport(app,pool){
  function gate(req,res,next){
    if(process.env.WHATSAPP_CHAT_IMPORT_ENABLED!=='true')return res.sendStatus(404);
    if(!allowed(req.workspace,pool.currentWorkspace()))return res.sendStatus(403);
    res.setHeader('Cache-Control','private, no-store');return next();
  }
  app.get('/whatsapp-import',gate,(req,res)=>res.sendFile(path.join(__dirname,'../dashboard/public/whatsapp-import.html')));
  app.post('/api/whatsapp/import/preview',gate,(req,res)=>{
    try{const data=parseChat(req.body?.text,req.body?.options);res.json({participants:data.participants,count:data.records.length,samples:data.records.slice(0,5)});}
    catch(e){res.status(e instanceof ImportError?e.status:400).json({error:e instanceof ImportError?e.message:'Invalid export.'});}
  });
  app.post('/api/whatsapp/import',gate,async(req,res)=>{
    try{res.json(await importChat(pool,req.workspace,req.body));}
    catch(e){res.status(e instanceof ImportError?e.status:503).json({error:e instanceof ImportError?e.message:'Import unavailable.'});}
  });
}
module.exports={mountChatImport};
