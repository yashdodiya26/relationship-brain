'use strict';

const {REQUIRED_TOOLS,inspectImportCapabilities,getImportContractStatus}=require('./mcpImportContract');
const {reviewProgressive,encodeProgressive,decodeProgressive}=require('./mcpProgressiveReview');
const STATES=new Set(['INVALID_DISCOVERY','MISSING_READ_TOOLS','UNVERIFIED_SCHEMAS','REVIEW_REQUIRED','CONTRACT_MATCHED']);
const FINGERPRINT=/^[a-f0-9]{64}$/;
const all=(1<<REQUIRED_TOOLS.length)-1;

// The only parts of a discovery response that may leave the server are a fixed
// status, known required tool names, and one-way fingerprints. Never return a
// tool definition, arbitrary provider string, tool output, token or mailbox.
function diagnoseImport(region,tools,productReview){
    const discovered=inspectImportCapabilities(region,tools);
    const contract=getImportContractStatus(region,tools);
    if(contract.state==='MISSING_READ_TOOLS'){
        const progressive=reviewProgressive(tools);
        if(progressive&&productReview!==undefined)progressive.productReview=productReview;
        if(encodeProgressive(progressive))return progressive;
        // Prioritize read-schema review over wrapper details if both exceed
        // the signed cookie bound. Only remove structural field names.
        if(progressive?.productReview?.mailReview){
            progressive.wrappers=progressive.wrappers.map(([name,hash,fields,hidden])=>[name,hash,[],Math.min(999,hidden+fields.length)]);
            if(encodeProgressive(progressive))return progressive;
            progressive.productReview.mailReview.schemas=progressive.productReview.mailReview.schemas.map(([name,hash,fields,hidden])=>[name,hash,fields.slice(0,3),Math.min(999,hidden+Math.max(0,fields.length-3))]);
            if(encodeProgressive(progressive))return progressive;
        }
    }
    return {state:contract.state,missing:discovered.missing,schemaFingerprints:discovered.schemaFingerprints};
}

function encodeDiagnostic(report){
    if(report?.state==='PROGRESSIVE_REVIEW_REQUIRED')return encodeProgressive(report);
    if(!report||!STATES.has(report.state)||!Array.isArray(report.missing)||
       !report.schemaFingerprints||typeof report.schemaFingerprints!=='object')return null;
    const missing=new Set(report.missing);
    if(missing.size!==report.missing.length||[...missing].some(name=>!REQUIRED_TOOLS.includes(name)))return null;
    const mask=REQUIRED_TOOLS.reduce((n,name,i)=>n|(missing.has(name)?1<<i:0),0);
    const complete=report.state==='REVIEW_REQUIRED'||report.state==='CONTRACT_MATCHED';
    if(report.state==='INVALID_DISCOVERY'&&mask!==all||
       report.state==='MISSING_READ_TOOLS'&&!mask||
       !['INVALID_DISCOVERY','MISSING_READ_TOOLS'].includes(report.state)&&mask!==0)return null;
    const keys=Object.keys(report.schemaFingerprints);
    if(keys.length!==(complete?REQUIRED_TOOLS.length:0))return null;
    const fingerprints=complete?REQUIRED_TOOLS.map(name=>report.schemaFingerprints[name]):[];
    if(fingerprints.some(value=>typeof value!=='string'||!FINGERPRINT.test(value)))return null;
    return [report.state,String(mask),...fingerprints].join('~');
}

function decodeDiagnostic(value){
    if(typeof value==='string'&&(value.startsWith('P~')||value.startsWith('P2~')))return decodeProgressive(value);
    if(typeof value!=='string'||value.length>400)return null;
    const [state,rawMask,...fingerprints]=value.split('~');
    if(!/^(0|[1-9][0-9]?)$/.test(rawMask||'')||Number(rawMask)>all)return null;
    const missing=REQUIRED_TOOLS.filter((_name,i)=>Number(rawMask)&(1<<i));
    if(fingerprints.length>REQUIRED_TOOLS.length)return null;
    const report={state,missing,schemaFingerprints:Object.fromEntries(fingerprints.map((fingerprint,i)=>[REQUIRED_TOOLS[i],fingerprint]))};
    return encodeDiagnostic(report)===value?report:null;
}

module.exports={diagnoseImport,encodeDiagnostic,decodeDiagnostic};
