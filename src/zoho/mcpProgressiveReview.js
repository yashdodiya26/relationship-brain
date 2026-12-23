'use strict';

const {createHash}=require('node:crypto');
// Official Zoho progressive server documents these five operations. The
// singular execution name is also listed in the official Claude marketplace.
// This module reviews metadata ONLY; none of these tools are called here.
const WRAPPERS=Object.freeze([
    'ZohoMCP_listProducts','ZohoMCP_getFeatures','ZohoMCP_listTools',
    'ZohoMCP_getSchema','ZohoMCP_executeTools','ZohoMCP_executeTool'
]);
const IDS=new Set([
    'product','products','productName','productNames','product_name','product_names','productId','product_id','productIds','product_ids',
    'service','services','serviceName','service_name','serviceId','service_id','feature','features','featureName','featureNames','feature_name','feature_names','featureId','feature_id',
    'tool','tools','toolName','toolNames','tool_name','tool_names','toolId','toolIds','tool_ids','tool_id',
    'name','names','id','ids','operation','action','parameters','params','arguments','args','input','inputs','data','payload','body','query','search','searchTerm','search_term',
    'filters','schema','limit','offset','page','pageSize','page_size','cursor','category','domain','group','accountId','account_id',
    'productKey','product_key','featureKey','feature_key','toolKey','tool_key','include','includeSchema','include_schema','type','value',
    'toolParams','tool_params','toolArguments','tool_arguments','request','requestBody','request_body','path','pathParams','path_params','queryParams','query_params','bodyParams','body_params',
    'module','moduleName','module_name','scope','fields','required','options','headers','variables','inputSchema','input_schema','method',
    'groups','groupName','group_name','parent_group','parentGroup','service_names','serviceNames'
]);
const TYPE=Object.freeze(['object','array','string','number','integer','boolean','null','unknown']);
const HASH=/^[a-f0-9]{64}$/;
const MAX_FIELDS=6;
const MAIL_SERVICE_NAMES=Object.freeze(['mail','Mail','ZohoMail','zohomail','Zoho Mail','zoho_mail','ZOHO_MAIL']);
const PRODUCT_STATES=new Set(['mail_found','not_confirmed','schema_unverified','unavailable']);
function productReviewValid(review){
    if(!plainObject(review)||!PRODUCT_STATES.has(review.state)||Object.keys(review).length!==2)return false;
    return review.state==='mail_found'?MAIL_SERVICE_NAMES.includes(review.serviceName):review.serviceName===null;
}
function canListProducts(tools){
    if(!Array.isArray(tools))return false;
    const matches=tools.filter(tool=>tool?.name==='ZohoMCP_listProducts');
    if(matches.length!==1)return false;
    const schema=matches[0].inputSchema;
    if(!plainObject(schema)||schema.type!=='object'||!plainObject(schema.properties??{})||Object.keys(schema.properties??{}).length!==0||
       !Array.isArray(schema.required??[])||(schema.required??[]).length!==0)return false;
    // Whitelist harmless JSON Schema keywords: reject unknown constraints
    // (including any composition, reference or dependent required keys).
    const known=new Set(['type','properties','required','additionalProperties','title','description','$schema']);
    return Object.keys(schema).every(k=>known.has(k))&&
        (schema.additionalProperties===undefined||typeof schema.additionalProperties==='boolean');
}
function readProductReview(result){
    const none={state:'not_confirmed',serviceName:null};
    if(!plainObject(result)||result.isError===true)return {state:'unavailable',serviceName:null};
    const found=new Set();let nodes=0;
    function scan(value,depth){
        if(++nodes>3000||depth>16)throw Error('Bounded metadata review');
        if(Array.isArray(value)){for(const v of value)scan(v,depth+1);return;}
        if(!plainObject(value))return;
        for(const [k,v] of Object.entries(value)){
            if((k==='service_name'||k==='serviceName')&&MAIL_SERVICE_NAMES.includes(v))found.add(v);
            if(typeof v==='object'&&v!==null)scan(v,depth+1);
        }
    }
    try{
        if(result.structuredContent!==undefined)scan(result.structuredContent,0);
        if(Array.isArray(result.content))for(const entry of result.content){
            if(entry?.type==='text'&&typeof entry.text==='string'&&entry.text.length<=65536){
                let parsed;try{parsed=JSON.parse(entry.text);}catch(_){continue;}
                scan(parsed,0);
            }
        }
        return found.size===1?{state:'mail_found',serviceName:[...found][0]}:none;
    }catch(_){return none;}
}
function plainObject(v){return !!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));}
function shape(schema){
    // No unknown provider-supplied strings, values, examples, descriptions,
    // defaults, enum entries, URLs or references ever enter the report.
    if(!plainObject(schema)||schema.type!=='object'||!plainObject(schema.properties??{})||
       !Array.isArray(schema.required??[])||!(schema.required??[]).every(v=>typeof v==='string'))return ['',[],0];
    const props=schema.properties??{},required=new Set(schema.required??[]);
    const names=Object.keys(props).sort().filter(k=>IDS.has(k)).slice(0,MAX_FIELDS);
    const fields=names.map(k=>[k,TYPE.includes(props[k]?.type)?props[k].type:'unknown',required.has(k)?1:0]);
    // Only top-level structural names are shown. Unknown, nested or capped
    // metadata is still bound by the fingerprint, and requires further review.
    const hidden=Math.min(999,Object.keys(props).length-fields.length);
    if(Buffer.byteLength(JSON.stringify(schema))>32768)return ['',[],hidden];
    return [createHash('sha256').update(JSON.stringify(schema)).digest('hex'),fields,hidden];
}
function reviewProgressive(tools){
    if(!Array.isArray(tools)||tools.length>250)return null;
    const recognized=new Map();
    for(const tool of tools){
        if(!tool||!WRAPPERS.includes(tool.name))continue;
        if(recognized.has(tool.name))return null;
        recognized.set(tool.name,tool);
    }
    if(!recognized.size)return null;
    const rows=WRAPPERS.filter(n=>recognized.has(n)).map(name=>[name,...shape(recognized.get(name).inputSchema)]);
    return {state:'PROGRESSIVE_REVIEW_REQUIRED',wrappers:rows};
}
function encodeProgressive(report){
    if(!report||report.state!=='PROGRESSIVE_REVIEW_REQUIRED'||!Array.isArray(report.wrappers)||
       !report.wrappers.length||report.wrappers.length>WRAPPERS.length)return null;
    let last=-1;
    for(const row of report.wrappers){
        if(!Array.isArray(row)||row.length!==4)return null;
        const [name,hash,fields,hidden]=row;
        const pos=WRAPPERS.indexOf(name);
        if(pos<=last||!(hash===''||typeof hash==='string'&&HASH.test(hash))||!Array.isArray(fields)||fields.length>MAX_FIELDS||
          !Number.isSafeInteger(hidden)||hidden<0||hidden>999||(!hash&&fields.length))return null;
        last=pos;
        let prev='';
        for(const f of fields){
            if(!Array.isArray(f)||f.length!==3||!IDS.has(f[0])||f[0]<=prev||!TYPE.includes(f[1])||![0,1].includes(f[2]))return null;
            prev=f[0];
        }
    }
    const withProduct=Object.hasOwn(report,'productReview');
    if(withProduct&&!productReviewValid(report.productReview))return null;
    const encoded=(withProduct?'P2~':'P~')+Buffer.from(JSON.stringify(withProduct?[report.wrappers,report.productReview]:report.wrappers)).toString('base64url');
    return encoded.length<=2800?encoded:null;
}
function decodeProgressive(encoded){
    if(typeof encoded!=='string'||encoded.length>2800||!/^P2?~[A-Za-z0-9_-]+$/.test(encoded))return null;
    try{
        const withProduct=encoded.startsWith('P2~'),parsed=JSON.parse(Buffer.from(encoded.slice(withProduct?3:2),'base64url').toString('utf8'));
        if(withProduct&&(!Array.isArray(parsed)||parsed.length!==2))return null;
        const report={state:'PROGRESSIVE_REVIEW_REQUIRED',wrappers:withProduct?parsed[0]:parsed};
        if(withProduct)report.productReview=parsed[1];
        return encodeProgressive(report)===encoded?report:null;
    }catch(_){return null;}
}
module.exports={WRAPPERS,reviewProgressive,encodeProgressive,decodeProgressive,canListProducts,readProductReview,productReviewValid};
