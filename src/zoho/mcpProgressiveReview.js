'use strict';

const {createHash}=require('node:crypto');
const {REQUIRED_TOOLS}=require('./mcpImportContract');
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
    'groups','groupName','group_name','parent_group','parentGroup','service_names','serviceNames',
    'message_id','messageId','folder_id','folderId','start','startIndex','start_index','endIndex','end_index','sort','sortBy','sort_by','sortOrder','sort_order','searchKey','search_key','fromDate','from_date','toDate','to_date','includeContent','include_content','receivedTime','received_time','from','to','includeBlockContent','include_block_content'
]);
const TYPE=Object.freeze(['object','array','string','number','integer','boolean','null','unknown']);
const HASH=/^[a-f0-9]{64}$/;
const MAX_FIELDS=6;
const MAIL_GROUPS=Object.freeze(['Accounts','Folders','Messages']);
// Exact wire names observed from production's read-only group list, mapped
// to the existing documented semantic operations. No other names are allowed.
const MAIL_WIRE_NAMES=Object.freeze({
    getMailAccounts:'ZohoMail_list_accounts',
    getAccountDetails:'ZohoMail_get_account',
    getAllFolders:'ZohoMail_list_folders',
    listEmails:'ZohoMail_list_mails',
    getMessageContent:'ZohoMail_get_mail_plain_content'
});
const wireName=name=>REQUIRED_TOOLS.includes(name)?name:REQUIRED_TOOLS.find(n=>MAIL_WIRE_NAMES[n]===name||'ZohoMail_'+n===name)??null;
const MAIL_SERVICE_NAMES=Object.freeze(['mail','Mail','ZohoMail','zohomail','Zoho Mail','zoho_mail','ZOHO_MAIL']);
const PRODUCT_STATES=new Set(['mail_found','not_confirmed','schema_unverified','unavailable']);
const MAIL_STAGES=new Set(['features_unverified','tools_unverified','tools_incomplete','schemas_unverified','schemas_discovered','metadata_error']);
function mailReviewValid(review){
    if(!plainObject(review)||Object.keys(review).length!==3||!MAIL_STAGES.has(review.stage)||
       !Array.isArray(review.tools)||!Array.isArray(review.schemas)||review.tools.length>REQUIRED_TOOLS.length||review.schemas.length>REQUIRED_TOOLS.length)return false;
    if(review.tools.some((name,i)=>!REQUIRED_TOOLS.includes(name)||(i>0&&REQUIRED_TOOLS.indexOf(name)<=REQUIRED_TOOLS.indexOf(review.tools[i-1]))))return false;
    if(!validateRows(review.schemas,REQUIRED_TOOLS)||review.schemas.some(row=>!review.tools.includes(row[0])))return false;
    return review.stage!=='schemas_discovered'||(review.tools.length===REQUIRED_TOOLS.length&&review.schemas.length===REQUIRED_TOOLS.length&&review.schemas.every(row=>!!row[1]));
}
function productReviewValid(review){
    if(!plainObject(review)||!PRODUCT_STATES.has(review.state))return false;
    const mail=Object.hasOwn(review,'mailReview');
    if(Object.keys(review).length!==(mail?3:2)||mail&&(review.state!=='mail_found'||!mailReviewValid(review.mailReview)))return false;
    return review.state==='mail_found'?MAIL_SERVICE_NAMES.includes(review.serviceName):review.serviceName===null;
}
function validArgs(schema,args,depth=0){
    if(depth>1)return false;
    if(!plainObject(schema)||schema.type!=='object'||!plainObject(schema.properties)||!plainObject(args)||
       !Array.isArray(schema.required??[])||!(schema.required??[]).every(k=>typeof k==='string')||
       !(schema.required??[]).every(k=>Object.hasOwn(args,k)))return false;
    const common=['title','description','$schema','default','examples'];
    const envelope=new Set([...common,'type','properties','required','additionalProperties']);
    if(!Object.keys(schema).every(k=>envelope.has(k))||(schema.additionalProperties!==undefined&&typeof schema.additionalProperties!=='boolean'))return false;
    function matches(rule,value){
        if(!plainObject(rule))return false;
        if(rule.type==='object')return depth===0&&validArgs(rule,value,depth+1);
        const allowed=new Set([...common,'type','enum','const','minLength','maxLength','minItems','maxItems','items','uniqueItems','minimum','maximum']);
        if(!Object.keys(rule).every(k=>allowed.has(k)))return false;
        if(Object.hasOwn(rule,'enum')&&(!Array.isArray(rule.enum)||!rule.enum.includes(value)))return false;
        if(Object.hasOwn(rule,'const')&&rule.const!==value)return false;
        if(rule.type==='string')return typeof value==='string'&&
            (rule.minLength===undefined||Number.isInteger(rule.minLength)&&value.length>=rule.minLength)&&
            (rule.maxLength===undefined||Number.isInteger(rule.maxLength)&&value.length<=rule.maxLength)&&
            ['minItems','maxItems','items','uniqueItems','minimum','maximum'].every(k=>!Object.hasOwn(rule,k));
        if(rule.type==='integer'||rule.type==='number')return Number.isSafeInteger(value)&&
            (rule.minimum===undefined||Number.isFinite(rule.minimum)&&value>=rule.minimum)&&
            (rule.maximum===undefined||Number.isFinite(rule.maximum)&&value<=rule.maximum)&&
            ['minItems','maxItems','items','uniqueItems','minLength','maxLength'].every(k=>!Object.hasOwn(rule,k));
        if(rule.type==='array')return Array.isArray(value)&&value.length<=REQUIRED_TOOLS.length&&
            (rule.minItems===undefined||Number.isInteger(rule.minItems)&&value.length>=rule.minItems)&&
            (rule.maxItems===undefined||Number.isInteger(rule.maxItems)&&value.length<=rule.maxItems)&&
            (rule.uniqueItems===undefined||typeof rule.uniqueItems==='boolean'&&(!rule.uniqueItems||new Set(value).size===value.length))&&
            value.every(v=>matches(rule.items,v))&&['minimum','maximum','minLength','maxLength'].every(k=>!Object.hasOwn(rule,k));
        return false;
    }
    return Object.keys(args).every(k=>Object.hasOwn(schema.properties,k)&&matches(schema.properties[k],args[k]));
}
function planMetadataArgs(tools,name,serviceName,toolNames=[],options={}){
    if(!['ZohoMCP_getFeatures','ZohoMCP_listTools','ZohoMCP_getSchema'].includes(name)||
       !MAIL_SERVICE_NAMES.includes(serviceName)||!Array.isArray(tools))return null;
    const matches=tools.filter(tool=>tool?.name===name);
    if(matches.length!==1)return null;
    const schema=matches[0].inputSchema;
    if(!plainObject(schema?.properties)||!Array.isArray(schema.required??[]))return null;
    // Live Zoho progressive wrappers may nest the fixed metadata arguments
    // under query_params. Only the exact observed envelope is supported.
    const nested=Object.hasOwn(schema.properties,'query_params');
    const target=nested?schema.properties.query_params:schema;
    if(!plainObject(target)||target.type!=='object'||!plainObject(target.properties)||!Array.isArray(target.required??[]))return null;
    if(nested&&['service_name','serviceName','service_names','serviceNames','tool_names','toolNames','tool_name','toolName'].some(k=>Object.hasOwn(schema.properties,k)))return null;
    const serviceKeys=['service_name','serviceName','service_names','serviceNames'].filter(k=>Object.hasOwn(target.properties,k));
    if(serviceKeys.length!==1)return null;
    const serviceKey=serviceKeys[0];
    const serviceRule=target.properties[serviceKey];
    if(!['string','array'].includes(serviceRule?.type))return null;
    const args={[serviceKey]:serviceRule.type==='array'?[serviceName]:serviceName};
    if(name==='ZohoMCP_listTools'){
        if(options.page!==undefined){
            if(!Number.isInteger(options.page)||options.page<1||options.page>3||!Object.hasOwn(target.properties,'page'))return null;
            args.page=options.page;
        }else if((target.required??[]).includes('page'))args.page=1;
        if(options.groups!==undefined){
            if(!Array.isArray(options.groups)||!options.groups.length||options.groups.length>MAIL_GROUPS.length||
               options.groups.some((g,i)=>!MAIL_GROUPS.includes(g)||(i>0&&MAIL_GROUPS.indexOf(g)<=MAIL_GROUPS.indexOf(options.groups[i-1])))||
               !Object.hasOwn(target.properties,'groups'))return null;
            args.groups=options.groups;
        }
        if(options.pageSize!==undefined){
            if(![25,50,100].includes(options.pageSize)||!Object.hasOwn(target.properties,'page_size'))return null;
            args.page_size=options.pageSize;
        }
    }
    if(name==='ZohoMCP_getSchema'){
        if(!Array.isArray(toolNames)||!toolNames.length||toolNames.length>REQUIRED_TOOLS.length||
           new Set(toolNames.map(wireName)).size!==toolNames.length||toolNames.some(v=>!wireName(v)))return null;
        // Live getSchema advertises both singular and plural optional keys.
        // Choose the one fixed key supported by the live schema, never both.
        const arrays=['tool_names','toolNames'].filter(k=>Object.hasOwn(target.properties,k));
        const singles=['tool_name','toolName'].filter(k=>Object.hasOwn(target.properties,k));
        if(arrays.length>1||singles.length>1)return null;
        for(const key of options.singular?[...singles]:[...arrays,...singles]){
            const rule=target.properties[key];
            const value=rule?.type==='array'?toolNames:rule?.type==='string'&&toolNames.length===1?toolNames[0]:null;
            if(value===null)continue;
            const candidate={...args,[key]:value};
            const envelope=nested?{query_params:candidate}:candidate;
            if(validArgs(schema,envelope))return envelope;
        }
        return null;
    }
    const envelope=nested?{query_params:args}:args;
    return validArgs(schema,envelope)?envelope:null;
}
function metadataObjects(result){
    if(!plainObject(result)||result.isError===true)return null;
    const roots=[];
    if(result.structuredContent!==undefined)roots.push(result.structuredContent);
    if(Array.isArray(result.content))for(const entry of result.content){
        if(entry?.type==='text'&&typeof entry.text==='string'&&entry.text.length<=65536){
            try{roots.push(JSON.parse(entry.text));}catch(_){}
        }
    }
    if(!roots.length)return null;
    let count=0;const objects=[];
    function scan(value,depth){
        if(++count>3000||depth>16)throw Error('Bounded metadata review');
        if(typeof value==='string'&&value.length<=65536&&/^[\s]*[\[{]/.test(value)){
            let parsed;try{parsed=JSON.parse(value);}catch(_){return;}
            scan(parsed,depth+1);return;
        }
        if(Array.isArray(value)){for(const v of value)scan(v,depth+1);return;}
        if(!plainObject(value))return;
        objects.push(value);
        for(const v of Object.values(value))if(v&&typeof v==='object'||typeof v==='string')scan(v,depth+1);
    }
    try{for(const root of roots)scan(root,0);return objects;}catch(_){return null;}
}
// Temporary engineering trace only for metadata operations. Never log raw
// provider messages, account identifiers, tokens, arbitrary values or schemas.
function metadataTrace(result){
    const fields=new Set(),readNames=new Set(),groups=new Set(),errors=new Set();
    const allowedFields=new Set([...IDS,'data','result','results','items','code','status','message','content','text','type','isError','structuredContent','toolIdentifier','tool_identifier','api_name','apiName','group_name','groupName','subgroups','sub_groups','subGroups','parent_group','total','total_count','has_more','hasMore','pagination','next_page','tool_list','feature_list','featureName','display_name','displayName','operation_name','operationName','input','input_schema','parameters']);
    let nodes=0,arrays=0,objects=0;
    function scan(v,key='',depth=0){
        if(++nodes>1200||depth>12)return;
        if(typeof v==='string'){
            if(v.length<=65536&&/^[\s]*[\[{]/.test(v)){try{scan(JSON.parse(v),key,depth+1);return;}catch(_){}}
            if(['tool_name','toolName','name','api_name','apiName','operation_name','operationName','tools','tool_names','toolNames','tool_list'].includes(key)&&
                /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(v)&&/(?:get|list|search|fetch|retrieve)/i.test(v)&&/(mail|folder|message|account)/i.test(v))readNames.add(v);
            if(['group','group_name','groupName','feature','feature_name','featureName','groups','name','parent_group'].includes(key)&&
                /^[A-Za-z][A-Za-z0-9_ -]{0,39}$/.test(v)&&/(mail|folder|message|account|email)/i.test(v))!readNames.has(v)&&groups.add(v);
            if(['message','text','error'].includes(key)){
                for(const word of ['invalid','permission','denied','not found','unauthorized','required','unsupported','missing','unknown','failed','group','tool','service','schema','limit','error'])if(v.toLowerCase().includes(word))errors.add(word);
            }
            return;
        }
        if(Array.isArray(v)){arrays++;for(const x of v.slice(0,100))scan(x,key,depth+1);return;}
        if(!plainObject(v))return;
        objects++;
        for(const [k,x] of Object.entries(v)){
            if(allowedFields.has(k))fields.add(k);
            scan(x,k,depth+1);
        }
    }
    scan(result);
    return {isError:result?.isError===true,fields:[...fields].sort().slice(0,45),readNames:[...readNames].sort().slice(0,25),groups:[...groups].sort().slice(0,15),objects,arrays,errors:[...errors].sort()};
}
function readMailTools(result){
    const objects=metadataObjects(result);
    if(!objects)return null;
    const names=new Map();
    function add(name){
        const canonical=wireName(name);
        if(!canonical)return;
        // Prefer the prefixed name returned by the current progressive Zoho
        // endpoint. Both variants are exact fixed read-only catalogue names.
        if(!names.has(canonical)||name===MAIL_WIRE_NAMES[canonical]||name==='ZohoMail_'+canonical&&names.get(canonical)!==MAIL_WIRE_NAMES[canonical])names.set(canonical,name);
    }
    for(const item of objects){
        for(const k of ['tool_name','toolName','name'])add(item[k]);
        for(const k of ['tools','tool_names','toolNames','data','result','items'])if(Array.isArray(item[k]))for(const tool of item[k]){
            add(typeof tool==='string'?tool:tool?.name??tool?.tool_name??tool?.toolName);
        }
    }
    return names;
}
function observedGroups(result){
    const objects=metadataObjects(result)||[];
    const found=new Set();
    for(const item of objects){
        for(const key of ['name','group','group_name','groupName'])if(MAIL_GROUPS.includes(item[key]))found.add(item[key]);
        if(Array.isArray(item.groups))for(const group of item.groups)if(typeof group==='string'&&MAIL_GROUPS.includes(group))found.add(group);
    }
    return MAIL_GROUPS.filter(g=>found.has(g));
}
function readMailSchemas(result,expected,capture){
    const objects=metadataObjects(result);
    if(!objects)return null;
    const byName=new Map();
    const expectedNames=expected.map(wireName);
    function record(name,raw){
        const canonical=wireName(name);
        if(!canonical||!expectedNames.includes(canonical))return true;
        let schema=raw;
        if(typeof schema==='string'&&schema.length<=32768){try{schema=JSON.parse(schema);}catch(_){return true;}}
        const row=[canonical,...shape(schema)];
        if(!row[1])return true;
        if(byName.has(canonical)&&JSON.stringify(byName.get(canonical))!==JSON.stringify(row))return false;
        byName.set(canonical,row);
        if(capture)capture[canonical]=schema;
        return true;
    }
    for(const item of objects){
        const name=item.tool_name??item.toolName??item.name;
        if(!record(name,item.inputSchema??item.input_schema??item.schema??item.parameters))return null;
        // Some metadata responses key a schema object by the exact tool name.
        for(const key of [...expected,...expectedNames])if(Object.hasOwn(item,key)){
            const value=item[key];
            if(!record(key,value?.inputSchema??value?.input_schema??value?.schema??value?.parameters??value))return null;
        }
    }
    return REQUIRED_TOOLS.filter(name=>byName.has(name)).map(name=>byName.get(name));
}
async function reviewMailMetadata(tools,serviceName,call,capture){
    let review={stage:'features_unverified',tools:[],schemas:[]};
    const features=planMetadataArgs(tools,'ZohoMCP_getFeatures',serviceName);
    if(!features)return review;
    try{
        const featureResult=await call('ZohoMCP_getFeatures',features);
        if(!metadataObjects(featureResult))return {...review,stage:'metadata_error'};
        const groups=observedGroups(featureResult);
        review.stage='tools_unverified';
        const groupOptions=groups.length?{groups}:{};
        let list=planMetadataArgs(tools,'ZohoMCP_listTools',serviceName,[],groupOptions)??planMetadataArgs(tools,'ZohoMCP_listTools',serviceName);
        if(!list)return review;
        // Ask for one explicit, larger first page when the exact advertised
        // constraints permit it; no guessed group names nor mailbox calls.
        let pageSize;
        for(const size of [100,50,25]){
            const planned=planMetadataArgs(tools,'ZohoMCP_listTools',serviceName,[],{...groupOptions,page:1,pageSize:size});
            if(planned){list=planned;pageSize=size;break;}
        }
        const first=readMailTools(await call('ZohoMCP_listTools',list));
        if(!first)return {...review,stage:'metadata_error'};
        let aliases=first;
        let names=REQUIRED_TOOLS.filter(n=>aliases.has(n));
        // Additional pages only when we got at least one exact read tool
        // already and need others; request budget remains capped.
        if(pageSize&&names.length>0&&names.length<REQUIRED_TOOLS.length){
            for(const page of [2,3]){
                const next=planMetadataArgs(tools,'ZohoMCP_listTools',serviceName,[],{...groupOptions,page,pageSize});
                if(!next)break;
                const found=readMailTools(await call('ZohoMCP_listTools',next));
                if(!found||![...found.keys()].some(n=>!aliases.has(n)))break;
                for(const [name,wire] of found)aliases.set(name,wire);
                names=REQUIRED_TOOLS.filter(n=>aliases.has(n));
                if(names.length===REQUIRED_TOOLS.length)break;
            }
        }
        review={stage:'tools_incomplete',tools:names,schemas:[]};
        // ListTools may paginate by provider-defined groups. getSchema is a
        // read-only metadata operation for the exact documented read names;
        // request those names even when the first listing is incomplete.
        // Only actual returned schemas can add names to the result.
        const prefixed=[...aliases.values()].some(n=>n.startsWith('ZohoMail_'))||groups.length>0;
        const requested=REQUIRED_TOOLS.map(n=>aliases.get(n)??(prefixed?MAIL_WIRE_NAMES[n]:n));
        let args=planMetadataArgs(tools,'ZohoMCP_getSchema',serviceName,requested);
        review.stage='schemas_unverified';
        if(args){
            try{
                const rows=readMailSchemas(await call('ZohoMCP_getSchema',args),requested,capture);
                if(rows)review.schemas=rows;
            }catch(_){}
        }
        if(!review.schemas.length){
            // The provider offers singular as well as plural. Try the fixed
            // documented getMailAccounts schema once if the batch is absent.
            // When singular is the only supported format, keep the original
            // bounded five-name discovery path.
            const fallback=args?[requested[0]]:requested;
            for(const name of fallback){
                args=planMetadataArgs(tools,'ZohoMCP_getSchema',serviceName,[name],{singular:true});
                if(!args)return review;
                const rows=readMailSchemas(await call('ZohoMCP_getSchema',args),[name],capture);
                if(!rows)return {...review,stage:'metadata_error'};
                review.schemas.push(...rows);
                review.tools=REQUIRED_TOOLS.filter(n=>names.includes(n)||review.schemas.some(row=>row[0]===n));
            }
        }
        review.tools=REQUIRED_TOOLS.filter(name=>names.includes(name)||review.schemas.some(row=>row[0]===name));
        if(review.schemas.length===REQUIRED_TOOLS.length)review.stage='schemas_discovered';
        else if(review.tools.length<REQUIRED_TOOLS.length)review.stage='tools_incomplete';
        return review;
    }catch(_){return {...review,stage:'metadata_error'};}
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
    const fields=[];let total=Object.keys(props).length;
    const field=(name,rule,needed)=>[name,TYPE.includes(rule?.type)?rule.type:'unknown',needed?1:0];
    for(const name of Object.keys(props).sort()){
        if(IDS.has(name))fields.push(field(name,props[name],required.has(name)));
        // Only one level of known provider parameter envelopes, with an
        // allowlist for both segments; no data, descriptions or examples.
        if(['query_params','body'].includes(name)&&plainObject(props[name]?.properties)){
            const children=props[name].properties,req=new Set(Array.isArray(props[name].required)?props[name].required:[]);
            total+=Object.keys(children).length;
            for(const key of Object.keys(children).sort())if(IDS.has(key))fields.push(field(name+'.'+key,children[key],req.has(key)));
        }
    }
    fields.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
    fields.splice(MAX_FIELDS);
    const hidden=Math.min(999,total-fields.length);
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
function validFieldName(name){
    if(typeof name!=='string')return false;
    if(IDS.has(name))return true;
    const [parent,child,...rest]=name.split('.');
    return rest.length===0&&['query_params','body'].includes(parent)&&IDS.has(child);
}
function validateRows(rows,allowed){
    if(!Array.isArray(rows)||rows.length>allowed.length)return false;
    let last=-1;
    for(const row of rows){
        if(!Array.isArray(row)||row.length!==4)return false;
        const [name,hash,fields,hidden]=row;
        const pos=allowed.indexOf(name);
        if(pos<=last||!(hash===''||typeof hash==='string'&&HASH.test(hash))||!Array.isArray(fields)||fields.length>MAX_FIELDS||
          !Number.isSafeInteger(hidden)||hidden<0||hidden>999||(!hash&&fields.length))return false;
        last=pos;
        let prev='';
        for(const f of fields){
            if(!Array.isArray(f)||f.length!==3||!validFieldName(f[0])||f[0]<=prev||!TYPE.includes(f[1])||![0,1].includes(f[2]))return false;
            prev=f[0];
        }
    }
    return true;
}
function encodeProgressive(report){
    if(!report||report.state!=='PROGRESSIVE_REVIEW_REQUIRED'||!Array.isArray(report.wrappers)||!report.wrappers.length||!validateRows(report.wrappers,WRAPPERS))return null;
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
module.exports={metadataTrace,WRAPPERS,reviewProgressive,encodeProgressive,decodeProgressive,canListProducts,readProductReview,productReviewValid,planMetadataArgs,reviewMailMetadata,validArgs};
