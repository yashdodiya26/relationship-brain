'use strict';
const $=id=>document.getElementById(id);
let pending=null;
const option=(value,label)=>{const o=document.createElement('option');o.value=value;o.textContent=label;return o;};
const status=message=>$('status').textContent=message;
async function api(url,body){
 const res=await fetch(url,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 let data;try{data=await res.json();}catch(_){throw Error('Request unavailable.');}if(!res.ok)throw Error(data.error||'Request failed.');return data;
}
function reset(){pending=null;$('review').hidden=true;$('confirm').checked=false;}
for(const id of ['file','order','offset'])$(id).addEventListener('change',reset);
$('preview').addEventListener('click',async()=>{
 reset();$('preview').disabled=true;status('Reading export…');
 try{
  const file=$('file').files[0];if(!file||file.size>30000)throw Error('Choose a .txt export up to 30 KB.');
  const text=await file.text(),options={dateOrder:$('order').value,offsetMinutes:Number($('offset').value)};
  const [data,clients]=await Promise.all([api('/api/whatsapp/import/preview',{text,options}),api('/api/clients')]);
  if(!Array.isArray(clients))throw Error('Customer list unavailable.');
  $('own').replaceChildren(option('','Select your sender'),...data.participants.map(x=>option(x,x)));
  $('customer').replaceChildren(option('','Select customer'),...clients.map(c=>option(c.id,c.name||c.email||c.phone||'Customer '+c.id)));
  $('count').textContent=data.count+' supported text messages';
  $('samples').textContent=data.samples.map(r=>r.timestamp+' — '+r.sender+': '+r.text.slice(0,200)).join('\n\n');
  pending={text,options};$('review').hidden=false;status('Review customer and sender before importing.');
 }catch(e){status(e.message);}finally{$('preview').disabled=false;}
});
$('save').addEventListener('click',async()=>{
 if(!pending||!$('own').value||!$('customer').value||!$('confirm').checked){status('Choose sender, customer and confirm authorization.');return;}
 $('save').disabled=true;$('preview').disabled=true;
 try{const data=await api('/api/whatsapp/import',{...pending,clientId:Number($('customer').value),ownSender:$('own').value,confirm:true});status('Imported '+data.inserted+' messages; '+data.skipped+' skipped. Open Customer 360 to review.');reset();}
 catch(e){status(e.message);}finally{$('save').disabled=false;$('preview').disabled=false;}
});
