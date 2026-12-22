'use strict';
const {createHash}=require('node:crypto');
const MAX_BYTES=30000, MAX_MESSAGES=300;
class ImportError extends Error {constructor(status,message){super(message);this.status=status;}}
function stamp(day,month,year,hour,min,sec,meridiem,offset){
  let y=Number(year);if(year.length===2)y+=2000;
  let h=Number(hour);const m=Number(min),s=Number(sec||0),d=Number(day),mo=Number(month);
  if(y<2000||y>2100||m>59||s>59||d<1||mo<1||mo>12||h>23||meridiem&&(h<1||h>12))throw new ImportError(400,'Invalid chat date. Check the selected date format.');
  if(meridiem)h=h%12+(meridiem.toUpperCase()==='PM'?12:0);
  const ms=Date.UTC(y,mo-1,d,h,m,s);
  const check=new Date(ms);
  if(check.getUTCDate()!==d||check.getUTCMonth()!==mo-1)throw new ImportError(400,'Invalid date. Check day/month order.');
  return new Date(ms-offset*60000).toISOString();
}
function parseChat(text,opts={}){
  if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text,'utf8')>MAX_BYTES)throw new ImportError(400,'Upload a non-empty text export up to 30 KB.');
  const {dateOrder='DMY',offsetMinutes=330}=opts;
  if(!['DMY','MDY'].includes(dateOrder)||!Number.isInteger(offsetMinutes)||offsetMinutes< -720||offsetMinutes>840)throw new ImportError(400,'Invalid date or timezone setting.');
  const records=[], names=new Set();let current=null;
  // Common Android and iOS text exports, English AM/PM. Unrecognized headers
  // are rejected instead of being silently attached to a preceding message.
  const header=/^\[?(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2}|\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?:\]\s*|\s+-\s+)(.*)$/i;
  for(const raw of text.replace(/\r\n/g,'\n').split('\n')){
    const line=raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,'').replace(/\u202f/g,' ');
    const h=line.match(header);
    if(h){
      current=null;
      const body=h[8];const split=body.indexOf(': ');
      if(split<1)continue; // system notices without sender
      const sender=body.slice(0,split).trim(),message=body.slice(split+2);
      if(!sender||sender.length>160)throw new ImportError(400,'Unsupported sender label.');
      const time=stamp(dateOrder==='DMY'?h[1]:h[2],dateOrder==='DMY'?h[2]:h[1],h[3],h[4],h[5],h[6],h[7],offsetMinutes);
      names.add(sender);
      current={sender,text:message,timestamp:time};records.push(current);
      if(records.length>MAX_MESSAGES)throw new ImportError(400,'Maximum 300 messages per import.');
    }else if(/^\[?\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4},?\s+\d/.test(line)){
      throw new ImportError(400,'Unrecognized timestamp format.');
    }else if(current) current.text+='\n'+line;
  }
  if(!records.length)throw new ImportError(400,'No supported WhatsApp messages found.');
  if(names.size!==2)throw new ImportError(400,'Only two-participant one-to-one exports are supported; no group or single-sender imports.');
  const filtered=records.map(r=>({...r,text:r.text.trimEnd()})).filter(r=>r.text && !/^<?(?:Media omitted|This message was deleted)>?$/i.test(r.text));
  if(!filtered.length)throw new ImportError(400,'No text messages available.');
  return {participants:[...names],records:filtered};
}
function prepareImport(text,opts,ownSender,workspaceId,clientId){
  const parsed=parseChat(text,opts);
  if(typeof ownSender!=='string'||!parsed.participants.includes(ownSender))throw new ImportError(400,'Choose your own sender name exactly as shown in the preview.');
  if(!Number.isSafeInteger(clientId)||clientId<1||clientId>2147483647)throw new ImportError(400,'Choose an existing customer.');
  const seen=new Map();
  return parsed.records.map(r=>{
    const direction=r.sender===ownSender?'outbound':'inbound';
    const fingerprint=JSON.stringify([workspaceId,clientId,r.sender,r.timestamp,r.text,direction]);
    const occurrence=(seen.get(fingerprint)||0)+1;seen.set(fingerprint,occurrence);
    return {direction,external_id:'wa-export:'+createHash('sha256').update(fingerprint+':'+occurrence).digest('hex'),raw_text:r.text,message_ts:r.timestamp,sender_email:'import:'+r.sender};
  });
}
function allowed(workspace,current){return !!workspace?.id&&workspace.id===current?.id&&workspace.role===current.role&&['owner','admin'].includes(workspace.role);}
const INSERT_SQL="WITH target AS (SELECT id FROM clients WHERE organization_id=$1 AND id=$2), added AS ("+
  "INSERT INTO messages(organization_id,client_id,channel,direction,external_id,raw_text,subject,message_ts,sender_email) "+
  "SELECT $1,target.id,'whatsapp',r.direction,r.external_id,r.raw_text,'Imported WhatsApp chat',r.message_ts,r.sender_email "+
  "FROM target CROSS JOIN jsonb_to_recordset($3::jsonb) AS r(direction text,external_id text,raw_text text,message_ts timestamptz,sender_email text) "+
  "ON CONFLICT DO NOTHING RETURNING id) SELECT EXISTS(SELECT 1 FROM target) AS found,(SELECT count(*)::int FROM added) AS inserted";
async function importChat(pool,workspace,body){
  if(!allowed(workspace,pool.currentWorkspace()))throw new ImportError(403,'Workspace administrator required.');
  if(body?.confirm!==true)throw new ImportError(400,'Confirm authorized one-to-one business chat import.');
  const clientId=body.clientId;
  const records=prepareImport(body.text,body.options,body.ownSender,workspace.id,clientId);
  const {rows}=await pool.query(INSERT_SQL,[workspace.id,clientId,JSON.stringify(records)]);
  if(!rows[0]?.found)throw new ImportError(404,'Customer not found.');
  return {parsed:records.length,inserted:rows[0].inserted,skipped:records.length-rows[0].inserted};
}
module.exports={parseChat,prepareImport,allowed,importChat,ImportError,INSERT_SQL};
