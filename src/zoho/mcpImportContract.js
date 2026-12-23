'use strict';

const {createHash}=require('node:crypto');

// Official Zoho Mail MCP tool catalogue (not a claim that the public endpoint
// currently exposes these exact names): zoho.com/mail/help/mcp/zoho-mail-mcp-tools.html.
// Only these read operations may form the eventual inbox import contract.
const REQUIRED_TOOLS=Object.freeze([
    'getMailAccounts','getAccountDetails','getAllFolders','listEmails','getMessageContent'
]);
const MAX_TOOLS=250,MAX_SCHEMA_BYTES=64*1024,MAX_DEPTH=24,MAX_NODES=4000;
const FINGERPRINT=/^[a-f0-9]{64}$/;

// Deliberately source-controlled and EMPTY. Never learn an approved contract
// from the network or environment. An actual sanitized discovery transcript,
// reviewed input/output schemas and response fixtures must be reviewed together
// before adding a region-specific version here.
const REVIEWED_CONTRACTS=Object.freeze({});

function canonicalJson(value){
    let nodes=0;
    function encode(v,depth){
        if(++nodes>MAX_NODES||depth>MAX_DEPTH)throw Error('Schema exceeds safe limits');
        if(v===null||typeof v==='boolean'||typeof v==='string')return JSON.stringify(v);
        if(typeof v==='number'&&Number.isFinite(v))return JSON.stringify(v);
        if(Array.isArray(v))return '['+v.map(x=>encode(x,depth+1)).join(',')+']';
        if(!v||typeof v!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(v)))
            throw Error('Schema is not plain JSON');
        return '{'+Object.keys(v).sort().map(key=>JSON.stringify(key)+':'+encode(v[key],depth+1)).join(',')+'}';
    }
    const result=encode(value,0);
    if(Buffer.byteLength(result)>MAX_SCHEMA_BYTES)throw Error('Schema exceeds safe limits');
    return result;
}

function metadataFingerprint(tool){
    if(!tool||!tool.inputSchema||tool.inputSchema.type!=='object'||
        Array.isArray(tool.inputSchema)||typeof tool.inputSchema!=='object')
        throw Error('Missing or invalid input schema');
    if(Object.hasOwn(tool,'outputSchema')&&
        (!tool.outputSchema||typeof tool.outputSchema!=='object'||Array.isArray(tool.outputSchema)||
        tool.outputSchema.type!=='object'))throw Error('Invalid output schema');
    return createHash('sha256').update(canonicalJson({
        name:tool.name,
        inputSchema:tool.inputSchema,
        outputSchema:Object.hasOwn(tool,'outputSchema')?tool.outputSchema:null
    })).digest('hex');
}

// This reports a metadata gate, not mailbox identity, consent scope,
// current token validity or actual import readiness. Unknown server tools
// are never returned or allowlisted; presence of extra tools does not turn
// them into import permissions.
function inspectImportCapabilities(region,tools){
    if(!['IN','US'].includes(region)||!Array.isArray(tools)||tools.length>MAX_TOOLS)
        return {state:'INVALID_DISCOVERY',missing:[...REQUIRED_TOOLS],schemaFingerprints:{}};
    const seen=new Set(),recognized=new Map();
    for(const tool of tools){
        if(!tool||typeof tool.name!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(tool.name)||seen.has(tool.name))
            return {state:'INVALID_DISCOVERY',missing:[...REQUIRED_TOOLS],schemaFingerprints:{}};
        seen.add(tool.name);
        if(REQUIRED_TOOLS.includes(tool.name))recognized.set(tool.name,tool);
    }
    const missing=REQUIRED_TOOLS.filter(name=>!recognized.has(name));
    if(missing.length)return {state:'MISSING_READ_TOOLS',missing,schemaFingerprints:{}};
    const schemaFingerprints={};
    try{
        for(const name of REQUIRED_TOOLS)schemaFingerprints[name]=metadataFingerprint(recognized.get(name));
    }catch(_){
        // Never return server-provided schema, arbitrary tool names or errors.
        return {state:'UNVERIFIED_SCHEMAS',missing:[],schemaFingerprints:{}};
    }
    return {state:'SCHEMAS_DISCOVERED',missing:[],schemaFingerprints};
}

// The approved values must come from checked-in code, not a user, DB, OAuth
// callback, tool description or server-provided schema. A missing runtime
// output schema is included in the fingerprint; it still requires separately
// reviewed redacted real result fixtures and a versioned parser.
function matchesReviewedContract(discovery,contract){
    if(discovery?.state!=='SCHEMAS_DISCOVERED'||!contract||
        typeof contract.version!=='string'||!contract.version||
        typeof contract.responseFixtureVersion!=='string'||!contract.responseFixtureVersion||
        !contract.schemaFingerprints||Object.keys(contract.schemaFingerprints).length!==REQUIRED_TOOLS.length)return false;
    return REQUIRED_TOOLS.every(name=>
        Object.hasOwn(contract.schemaFingerprints,name)&&FINGERPRINT.test(contract.schemaFingerprints[name])&&
        discovery.schemaFingerprints?.[name]===contract.schemaFingerprints[name]);
}

function getImportContractStatus(region,tools){
    const discovery=inspectImportCapabilities(region,tools);
    if(discovery.state!=='SCHEMAS_DISCOVERED')return {ready:false,state:discovery.state,missing:discovery.missing};
    const reviewed=Object.hasOwn(REVIEWED_CONTRACTS,region)?REVIEWED_CONTRACTS[region]:null;
    if(!matchesReviewedContract(discovery,reviewed))
        return {ready:false,state:'REVIEW_REQUIRED',missing:[]};
    // Contract match is only a compatibility check; the importer, explicit
    // consent, storage and scheduler gates remain separate release work.
    return {ready:true,state:'CONTRACT_MATCHED',missing:[],version:reviewed.version};
}

module.exports={REQUIRED_TOOLS,inspectImportCapabilities,matchesReviewedContract,getImportContractStatus};
