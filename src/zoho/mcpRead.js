'use strict';
const {createHash}=require('node:crypto');
// Source-reviewed exact metadata fingerprints observed on 2026-12-23 from
// the live ZohoMail India progressive server. Schema drift disables reading.
const REVIEWED=Object.freeze({
 getMailAccounts:['ZohoMail_list_accounts','5d57290bfe2106d931ef7a5851b2dcb7ab5defc19083aeaf6b6a460d477e7600'],
 getAccountDetails:['ZohoMail_get_account','49d7154b7168e8a6e5f57f27bd8e871d389649dc58df4ad73407139e5e4fa145'],
 getAllFolders:['ZohoMail_list_folders','b8474fe7d94ffe5a3081552a6118e77832809020bd662ea0a77a1220f68b7c5e'],
 listEmails:['ZohoMail_list_mails','5e2696dfefb541831c1f4a4156bb5719563c5454df167bc9db8c845342189a46'],
 getMessageContent:['ZohoMail_get_mail_plain_content','30c4ce2ebd1495720fae7afdb0e7c4ea93ac8193773e7d29b40d60a61154d600']
});
const WRAPPER_HASH='b8907b7160f1f9e6d627108b57a7fa028a9181da9fe5da8bf53875954d3eb73c';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const fail=stage=>Object.assign(new Error('Zoho read unavailable'),{stage});
const idValue=v=>typeof v==='string'&&/^\d{1,30}$/.test(v)?v:Number.isSafeInteger(v)&&v>=0?String(v):null;
const str=(v,max)=>typeof v==='string'&&v.length<=max?v:null;
const paramNames={accountId:'accountId',account_id:'accountId',folderId:'folderId',folder_id:'folderId',messageId:'messageId',message_id:'messageId',limit:'limit',start:'start'};
function buildArguments(schema,values){
 function build(rule,depth){
  if(!plain(rule)||rule.type!=='object'||!plain(rule.properties??{})||depth>2||!Array.isArray(rule.required??[]))throw fail('arguments');
  const args={};
  for(const [key,child] of Object.entries(rule.properties??{})){
   if(Object.hasOwn(paramNames,key)&&Object.hasOwn(values,paramNames[key])){
    const value=values[paramNames[key]];
    if(child.type==='string'&&typeof value==='string')args[key]=value;
    else if(['integer','number'].includes(child.type)&&Number.isSafeInteger(value))args[key]=value;
    else throw fail('arguments');
    if(child.enum&&!child.enum.includes(args[key])||Object.hasOwn(child,'const')&&child.const!==args[key]||
       typeof args[key]==='string'&&(child.minLength!==undefined&&args[key].length<child.minLength||child.maxLength!==undefined&&args[key].length>child.maxLength)||
       typeof args[key]==='number'&&(child.minimum!==undefined&&args[key]<child.minimum||child.maximum!==undefined&&args[key]>child.maximum))throw fail('arguments');
   }else if(child?.type==='object'&&['path_params','pathParams','path_variables','pathVariables','path_parameters','pathParameters','path','path_args','pathArgs','query_params','queryParams','url_params','urlParams','parameters'].includes(key)){
    const nested=build(child,depth+1);
    if(Object.keys(nested).length||rule.required?.includes(key))args[key]=nested;
   }
  }
  if((rule.required??[]).some(k=>!Object.hasOwn(args,k)))throw fail('arguments');
  return args;
 }
 return build(schema,0);
}
// Debug only response shape, never any mailbox string, sender, token or ID.
function responseShape(result){
  const fields=new Set(),errors=new Set();let objects=0,arrays=0,nodes=0;
  const known=new Set(['structuredContent','content','data','result','status','code','message','isError','text','type','accounts','mailAccounts','accountId','account_id','accountName','accountType','isPrimary','isDefault','isDefaultAccount','primary','emailAddress','emailId','emailAddressList','folders','folderList','folderId','folderName','folderType','folder_id','folder_name','name','messages','mails','emails','messageId','message_id','subject','fromAddress','fromEmail','from','sender','receivedTime','sentTime','messageTime','timestamp','plainText','plainContent','messageContent','body','summary','response','responseData','executionResult','toolResult','output']);
  function scan(v,key='',depth=0){
    if(++nodes>500||depth>9)return;
    if(typeof v==='string'){
      if(v.length<=1024*1024&&/^[\s]*[\[{]/.test(v)){try{scan(JSON.parse(v),key,depth+1);return;}catch(_){}}
      if(result?.isError===true&&['text','message'].includes(key))for(const word of ['invalid','permission','denied','not found','required','unsupported','missing','unknown','failed','argument','token','scope','error'])if(v.toLowerCase().includes(word))errors.add(word);
      return;
    }
    if(Array.isArray(v)){arrays++;for(const item of v.slice(0,3))scan(item,key,depth+1);return;}
    if(!plain(v))return;
    objects++;
    for(const [k,x] of Object.entries(v)){if(known.has(k))fields.add(k+':'+(Array.isArray(x)?'array':typeof x));scan(x,k,depth+1);}
  }scan(result);
  return {isError:result?.isError===true,fields:[...fields].sort(),objects,arrays,errors:[...errors].sort()};
}
function unwrap(result){
 if(!plain(result)||result.isError===true)throw fail('provider');
 let root=result.structuredContent;
 if(root===undefined&&Array.isArray(result.content)){
  const text=result.content.find(x=>x?.type==='text'&&typeof x.text==='string')?.text;
  if(text)try{root=JSON.parse(text);}catch(_){root=text;}
 }
 for(let i=0;i<5;i++){
  if(typeof root==='string'&&/^[\s]*[\[{]/.test(root)){try{root=JSON.parse(root);continue;}catch(_){}}
  if(plain(root)&&Object.hasOwn(root,'data')){root=root.data;continue;}
  if(plain(root)&&Object.hasOwn(root,'result')){root=root.result;continue;}
  if(plain(root)&&Object.hasOwn(root,'response')){root=root.response;continue;}
  if(plain(root)&&Object.hasOwn(root,'responseData')){root=root.responseData;continue;}
  if(plain(root)&&Object.hasOwn(root,'output')){root=root.output;continue;}
  break;
 }
 return root;
}
function records(result,keys){
 const v=unwrap(result);
 if(Array.isArray(v))return v.filter(plain);
 if(plain(v)){
  for(const key of keys)if(Array.isArray(v[key]))return v[key].filter(plain);
  if(v.accountId||v.folderId||v.messageId)return [v];
 }
 throw fail('response_shape');
}
function email(value){
 if(typeof value!=='string'||value.length>1024)return null;
 const match=value.match(/<([^<>]+)>$/),candidate=(match?match[1]:value).trim().toLowerCase();
 return /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(candidate)?candidate:null;
}
function date(value){
 let n=typeof value==='string'&&/^\d{10,13}$/.test(value)?Number(value):value;
 if(typeof n==='number'&&n<1e12)n*=1000;
 const d=new Date(n);
 return Number.isFinite(d.getTime())?d.toISOString():null;
}
function content(result){
 const data=unwrap(result);
 if(typeof data==='string')return data.slice(0,65536);
 if(plain(data))for(const key of ['content','plainText','plainContent','messageContent','text','body'])if(typeof data[key]==='string')return data[key].slice(0,65536);
 throw fail('content_shape');
}
// Only the five pinned read operations can be executed, and only arguments
// built from IDs returned by the same authorized account. The caller never
// supplies a tool name, mailbox ID, query, email body, or provider endpoint.
async function readInbox({schemas,wrapper,invoke,limit=5}){
 if(hash(wrapper)!==WRAPPER_HASH||Object.keys(REVIEWED).some(n=>!schemas[n]||hash(schemas[n])!==REVIEWED[n][1]))throw fail('schema_drift');
 async function read(name,values={}){
  const schema=schemas[name],wire=REVIEWED[name][0];
  let args;
  try{args=buildArguments(schema,values);}catch(_){
    const shape=Object.entries(schema.properties??{}).map(([key,rule])=>({key,type:rule.type,required:(schema.required??[]).includes(key),fields:Object.entries(rule.properties??{}).map(([k,r])=>({key:k,type:r.type,required:(rule.required??[]).includes(k)}))}));
    console.info('Zoho read argument structure',JSON.stringify({name,shape}));
    throw fail('arguments_'+name);
  }
  const supplied=new Set();
  function collect(v){for(const [k,x] of Object.entries(v)){if(plain(x))collect(x);else if(Object.hasOwn(paramNames,k))supplied.add(paramNames[k]);}}
  collect(args);
  const needed={getMailAccounts:[],getAccountDetails:['accountId'],getAllFolders:['accountId'],listEmails:['accountId','folderId','limit'],getMessageContent:['accountId','messageId']}[name];
  if(needed.some(k=>!supplied.has(k)))throw fail('arguments_'+name);
  try{const result=await invoke(wire,args);console.info('Zoho read response shape',JSON.stringify({name,...responseShape(result)}));return result;}catch(_){throw fail('provider_'+name);}
 }
 let accounts;try{accounts=records(await read('getMailAccounts'),['accounts','mailAccounts']);}catch(err){throw fail('accounts_'+(typeof err.stage==='string'?err.stage:'response'));}
 const valid=accounts.map(a=>({obj:a,id:idValue(a.accountId??a.account_id)})).filter(a=>a.id);
 const primary=valid.filter(a=>a.obj.isPrimary===true||a.obj.primary===true||a.obj.isDefault===true||a.obj.isDefaultAccount===true);
 const account=valid.length===1?valid[0]:primary.length===1?primary[0]:null;
 if(!account)throw fail('mailbox_selection');
 const accountId=account.id;
 let folders;try{folders=records(await read('getAllFolders',{accountId}),['folders','folderList']);}catch(err){throw fail(err.stage==='arguments_getAllFolders'?err.stage:'folders_response');}
 const inbox=folders.filter(f=>String(f.folderName??f.folder_name??f.name??f.folderType??'').toLowerCase()==='inbox');
 if(inbox.length!==1)throw fail('inbox_selection');
 const folderId=idValue(inbox[0].folderId??inbox[0].folder_id);
 if(!folderId)throw fail('folder_identity');
 let rows;try{rows=records(await read('listEmails',{accountId,folderId,limit:Math.min(5,limit),start:1}),['messages','mails','emails']);}catch(err){throw fail(err.stage==='arguments_listEmails'?err.stage:'messages_response');}
 const messages=[];
 for(const row of rows.slice(0,Math.min(5,limit))){
  const messageId=idValue(row.messageId??row.message_id);
  const sender=email(row.fromAddress??row.fromEmail??row.from??row.sender);
  const messageTs=date(row.receivedTime??row.sentTime??row.messageTime??row.timestamp);
  if(!messageId||!sender||!messageTs)continue;
  const rawText=content(await read('getMessageContent',{accountId,folderId,messageId}));
  messages.push({accountId,messageId,sender,subject:str(row.subject,4096)??'',messageTs,rawText});
 }
 if(rows.length&&!messages.length)throw fail('message_shape');
 return {fetched:rows.length,messages};
}
async function storeInbox(pool,workspace,region,messages){
 if(!workspace||pool.currentWorkspace()?.id!==workspace.id||!['owner','admin'].includes(workspace.role)||pool.currentWorkspace()?.role!==workspace.role||region!=='IN')throw fail('workspace');
 let created=0;
 for(const m of messages){
  // The existing global channel/external_id key must not collide across
  // workspaces or mailboxes. A hash avoids leaking external identifiers.
  const externalId=hash([workspace.id,region,m.accountId,m.messageId]);
  const result=await pool.query("INSERT INTO messages(organization_id,channel,direction,external_id,raw_text,subject,message_ts,sender_email,gmail_mailbox_key) VALUES($1,'zoho','inbound',$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id",
   [workspace.id,externalId,m.rawText,m.subject,m.messageTs,m.sender,'zoho:'+hash([region,m.accountId])]);
  created+=result.rowCount;
 }
 return created;
}
module.exports={responseShape,REVIEWED,WRAPPER_HASH,hash,buildArguments,readInbox,storeInbox};
