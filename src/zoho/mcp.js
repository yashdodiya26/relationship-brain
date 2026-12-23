'use strict';

// Public OAuth client registered for the exact production callback. No secret
// or customer-specific API credentials are used. All network destinations
// are fixed official Zoho endpoints; callback input never selects a URL.
const {metadataTrace,canListProducts,readProductReview,planMetadataArgs,reviewMailMetadata}=require('./mcpProgressiveReview');
const CLIENT_ID='1000.74OGCXOVDQ7CEELAD7VUSDCCDS433P';
const REDIRECT_URI='https://relationship-brain-seven.vercel.app/oauth2callback/zoho-mcp';
const SCOPE='ZohoMCP.tool.execute';
const regions=Object.freeze({
    IN:Object.freeze({
        resource:'https://mail.zohomcp.in/mcp/message',
        authorizationEndpoint:'https://mcp.zoho.in/mcp-client/b2e8b1058843ad76c30a574ff6a30b01/zservices/oauth',
        tokenEndpoint:'https://mcp.zoho.in/baas/mcp/v1/oauth/b2e8b1058843ad76c30a574ff6a30b01/zservices/token'
    }),
    US:Object.freeze({
        resource:'https://mail.zohomcp.com/mcp/message',
        authorizationEndpoint:'https://mcp.zoho.com/mcp-client/1ce39ee4be50d86050ae795187f4b08b/zservices/oauth',
        tokenEndpoint:'https://mcp.zoho.com/baas/mcp/v1/oauth/1ce39ee4be50d86050ae795187f4b08b/zservices/token'
    })
});
const PROTOCOL_VERSION='2025-03-26';
const ACCEPTED_PROTOCOLS=new Set(['2024-11-05','2025-03-26','2025-06-18','2025-11-25']);
const RESPONSE_LIMIT=1024*1024;
const MAX_TOOLS=250;
const MAX_PAGES=5;
const REQUEST_TIMEOUT=7000;
const DISCOVERY_DEADLINE=26000;

class ZohoMcpError extends Error {
    constructor(code='ZOHO_MCP_UNAVAILABLE'){
        super('Zoho Mail MCP is temporarily unavailable');
        this.name='ZohoMcpError';
        this.code=code;
    }
}
function regionConfig(region){
    if(typeof region!=='string'||!Object.hasOwn(regions,region))throw new ZohoMcpError('ZOHO_MCP_REGION');
    return regions[region];
}
const boundedOAuth=v=>typeof v==='string'&&/^[A-Za-z0-9._~-]{1,4096}$/.test(v);
const pkceVerifier=v=>typeof v==='string'&&/^[A-Za-z0-9._~-]{43,128}$/.test(v);
const pkceChallenge=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
const accessToken=v=>typeof v==='string'&&/^[A-Za-z0-9._~+\/-]{1,8192}={0,2}$/.test(v);
const safeHeader=v=>typeof v==='string'&&/^[!-~]{1,1024}$/.test(v);
function createAuthorizationUrl(region,{state,challenge}={}){
    const cfg=regionConfig(region);
    if(!boundedOAuth(state)||state.length<16||!pkceChallenge(challenge))throw new ZohoMcpError('ZOHO_MCP_STATE');
    const url=new URL(cfg.authorizationEndpoint);
    url.search=new URLSearchParams({response_type:'code',client_id:CLIENT_ID,redirect_uri:REDIRECT_URI,
        scope:SCOPE,state,code_challenge:challenge,code_challenge_method:'S256',resource:cfg.resource}).toString();
    return url.href;
}

function boundedReader(response){
    const declared=Number(response.headers?.get?.('content-length')||0);
    if(declared>RESPONSE_LIMIT)throw new ZohoMcpError('ZOHO_MCP_RESPONSE_LIMIT');
    const reader=response.body?.getReader?.();
    if(!reader)throw new ZohoMcpError();
    let count=0;
    const decoder=new TextDecoder('utf-8',{fatal:true});
    return {
        async next(){
            const {done,value}=await reader.read();
            if(done)return {done,text:decoder.decode()};
            count+=value.byteLength;
            if(count>RESPONSE_LIMIT)throw new ZohoMcpError('ZOHO_MCP_RESPONSE_LIMIT');
            return {done,text:decoder.decode(value,{stream:true})};
        },
        async cancel(){try{await reader.cancel();}catch(_){}}
    };
}
async function boundedJson(response){
    const contentType=response.headers?.get?.('content-type')||'';
    if(!/^application\/json(?:;|$)/i.test(contentType))throw new ZohoMcpError();
    const reader=boundedReader(response);
    let text='';
    try{
        while(true){
            const chunk=await reader.next();
            text+=chunk.text;
            if(chunk.done)return JSON.parse(text);
        }
    }catch(err){
        if(err instanceof ZohoMcpError)throw err;
        throw new ZohoMcpError();
    }finally{await reader.cancel();}
}
async function exchangeCode(region,{code,verifier,persist=false,fetchImpl=fetch}={}){
    const cfg=regionConfig(region);
    if(!boundedOAuth(code)||!pkceVerifier(verifier))throw new ZohoMcpError('ZOHO_MCP_STATE');
    try{
        const response=await fetchImpl(cfg.tokenEndpoint,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(REQUEST_TIMEOUT),
            headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
            body:new URLSearchParams({grant_type:'authorization_code',client_id:CLIENT_ID,
                redirect_uri:REDIRECT_URI,code,code_verifier:verifier,resource:cfg.resource})
        });
        if(!response.ok)throw new ZohoMcpError('ZOHO_MCP_TOKEN');
        const data=await boundedJson(response);
        if(data?.error||!accessToken(data?.access_token)||
            (data.token_type!==undefined&&String(data.token_type).toLowerCase()!=='bearer'))
            throw new ZohoMcpError('ZOHO_MCP_TOKEN');
        // Consent-preview mode never returns a refresh token. Durable grants
        // require a separate opt-in and a validated refresh exchange.
        if(!persist)return {accessToken:data.access_token};
        if(!boundedOAuth(data.refresh_token))throw new ZohoMcpError('ZOHO_MCP_REFRESH_UNAVAILABLE');
        return {accessToken:data.access_token,refreshToken:data.refresh_token};
    }catch(err){
        if(err instanceof ZohoMcpError)throw err;
        throw new ZohoMcpError('ZOHO_MCP_TOKEN');
    }
}
// MCP OAuth uses the same regional token endpoint with the standard
// refresh_token grant. The runtime must prove this works before saving a grant.
async function refreshAccessToken(region,{refreshToken,fetchImpl=fetch}={}){
    const cfg=regionConfig(region);
    if(!boundedOAuth(refreshToken))throw new ZohoMcpError('ZOHO_MCP_REFRESH_UNAVAILABLE');
    try{
        const response=await fetchImpl(cfg.tokenEndpoint,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(REQUEST_TIMEOUT),
            headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
            body:new URLSearchParams({grant_type:'refresh_token',client_id:CLIENT_ID,
                refresh_token:refreshToken,resource:cfg.resource})
        });
        if(!response.ok)throw new ZohoMcpError('ZOHO_MCP_REFRESH_UNAVAILABLE');
        const data=await boundedJson(response);
        if(data?.error||!accessToken(data?.access_token)||
            (data.token_type!==undefined&&String(data.token_type).toLowerCase()!=='bearer')||
            (data.refresh_token!==undefined&&!boundedOAuth(data.refresh_token)))
            throw new ZohoMcpError('ZOHO_MCP_REFRESH_UNAVAILABLE');
        return {accessToken:data.access_token,refreshToken:data.refresh_token||refreshToken};
    }catch(err){
        if(err instanceof ZohoMcpError)throw err;
        throw new ZohoMcpError('ZOHO_MCP_REFRESH_UNAVAILABLE');
    }
}
// Only bounded structurally valid schemas are retained for separately
// reviewed import metadata. No tool descriptions execute as instructions.
function schemaObject(value){
    if(!value||typeof value!=='object'||Array.isArray(value)||value.type!=='object')return false;
    if(value.properties!==undefined&&(!value.properties||typeof value.properties!=='object'||Array.isArray(value.properties)))return false;
    if(value.required!==undefined&&(!Array.isArray(value.required)||!value.required.every(v=>typeof v==='string')))return false;
    return Buffer.byteLength(JSON.stringify(value))<=32768;
}
function matchingReply(value,id){
    if(!value||value.jsonrpc!=='2.0'||value.id!==id)return null;
    if(value.error||!Object.hasOwn(value,'result')||!value.result||typeof value.result!=='object')
        throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
    return value.result;
}
function sseReply(frame,id){
    const data=frame.split(/\r?\n/).filter(line=>line.startsWith('data:'))
        .map(line=>line.slice(5).replace(/^ /,'')).join('\n');
    if(!data)return null;
    return matchingReply(JSON.parse(data),id);
}
async function rpcReply(response,id){
    const contentType=response.headers?.get?.('content-type')||'';
    if(/^application\/json(?:;|$)/i.test(contentType)){
        const result=matchingReply(await boundedJson(response),id);
        if(result)return result;
        throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
    }
    if(!/^text\/event-stream(?:;|$)/i.test(contentType))throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
    const reader=boundedReader(response);
    let pending='';
    try{
        while(true){
            const chunk=await reader.next();pending+=chunk.text;
            // A stream can remain open after the matching result arrives.
            // Stop and release it immediately instead of waiting for EOF.
            let boundary;
            while((boundary=/\r?\n\r?\n/.exec(pending))){
                const frame=pending.slice(0,boundary.index);
                pending=pending.slice(boundary.index+boundary[0].length);
                const result=sseReply(frame,id);
                if(result)return result;
            }
            if(chunk.done){
                const result=pending?sseReply(pending,id):null;
                if(result)return result;
                throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
            }
        }
    }catch(err){
        if(err instanceof ZohoMcpError)throw err;
        throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
    }finally{await reader.cancel();}
}

async function discoverTools(region,token,{fetchImpl=fetch,includeSchemas=false,reviewProducts=false,readInbox=false}={}){
    const cfg=regionConfig(region);
    if(!accessToken(token))throw new ZohoMcpError('ZOHO_MCP_TOKEN');
    const deadline=Date.now()+(readInbox?45000:DISCOVERY_DEADLINE);
    let sessionId=null,protocolVersion=null;
    let confirmedService=null,reviewedTools=null,approvedRead=null;
    async function request(method,id,params={}){
        // No application or provider input can choose a method here. Only the
        // initialization handshake and read-only metadata listing are allowed.
        const listProducts=reviewProducts&&method==='tools/call'&&params?.name==='ZohoMCP_listProducts'&&
            params.arguments&&typeof params.arguments==='object'&&!Array.isArray(params.arguments)&&Object.keys(params.arguments).length===0;
        const metadataNames=['ZohoMCP_getFeatures','ZohoMCP_listTools','ZohoMCP_getSchema'];
        let planned=null;
        if(reviewProducts&&method==='tools/call'&&metadataNames.includes(params?.name)&&confirmedService&&reviewedTools){
            const args=params?.arguments?.query_params??params?.arguments;
            const toolNames=args?.tool_names??args?.toolNames??args?.tool_name??args?.toolName;
            const singular=Object.hasOwn(args??{},'tool_name')||Object.hasOwn(args??{},'toolName');
            planned=planMetadataArgs(reviewedTools,params.name,confirmedService,typeof toolNames==='string'?[toolNames]:toolNames??[],{page:args?.page,pageSize:args?.page_size,groups:args?.groups,singular});
        }
        const metadataCall=planned!==null&&JSON.stringify(planned)===JSON.stringify(params.arguments);
        const readCall=readInbox&&method==='tools/call'&&approvedRead!==null&&JSON.stringify(params)===JSON.stringify(approvedRead);
        if(!['initialize','notifications/initialized','tools/list'].includes(method)&&!listProducts&&!metadataCall&&!readCall)throw new ZohoMcpError();
        const remaining=Math.min(REQUEST_TIMEOUT,deadline-Date.now());
        if(remaining<1)throw new ZohoMcpError('ZOHO_MCP_TIMEOUT');
        const headers={Authorization:'Bearer '+token,Accept:'application/json, text/event-stream','Content-Type':'application/json'};
        if(sessionId)headers['Mcp-Session-Id']=sessionId;
        if(protocolVersion)headers['MCP-Protocol-Version']=protocolVersion;
        const body={jsonrpc:'2.0',method,params};
        if(id!==undefined)body.id=id;
        const response=await fetchImpl(cfg.resource,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(remaining),headers,body:JSON.stringify(body)
        });
        if(!response.ok){
            if(metadataCall)console.info('Zoho MCP metadata trace',JSON.stringify({wrapper:params.name,http:response.status}));
            throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
        }
        const receivedSession=response.headers?.get?.('mcp-session-id');
        if(receivedSession!==null&&receivedSession!==undefined){
            if(!safeHeader(receivedSession)||(sessionId&&sessionId!==receivedSession))throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
            sessionId=receivedSession;
        }
        if(id===undefined){
            try{await response.body?.cancel?.();}catch(_){}
            return;
        }
        try{
            const result=await rpcReply(response,id);
            if(metadataCall)console.info('Zoho MCP metadata trace',JSON.stringify({wrapper:params.name,...metadataTrace(result)}));
            return result;
        }catch(err){
            if(metadataCall)console.info('Zoho MCP metadata trace',JSON.stringify({wrapper:params.name,rpcFailure:true}));
            throw err;
        }
    }
    try{
        const init=await request('initialize',1,{protocolVersion:PROTOCOL_VERSION,capabilities:{},clientInfo:{name:'Relationship Brain',version:'1.0.0'}});
        if(!ACCEPTED_PROTOCOLS.has(init.protocolVersion)||!init.capabilities||typeof init.capabilities!=='object'||
            !Object.hasOwn(init.capabilities,'tools'))throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
        protocolVersion=init.protocolVersion;
        await request('notifications/initialized',undefined);
        let cursor=null;
        const seenCursors=new Set(),names=new Map();
        for(let page=0;page<MAX_PAGES;page++){
            const result=await request('tools/list',page+2,cursor===null?{}:{cursor});
            if(!Array.isArray(result.tools)||result.tools.length>MAX_TOOLS)throw new ZohoMcpError('ZOHO_MCP_RESPONSE_LIMIT');
            for(const item of result.tools){
                if(typeof item?.name!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(item.name))
                    throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
                const metadata={name:item.name};
                if(includeSchemas){
                    if(schemaObject(item.inputSchema))metadata.inputSchema=item.inputSchema;
                    if(schemaObject(item.outputSchema))metadata.outputSchema=item.outputSchema;
                    if(names.has(item.name)&&JSON.stringify(names.get(item.name))!==JSON.stringify(metadata))throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
                }
                names.set(item.name,metadata);
                if(names.size>MAX_TOOLS)throw new ZohoMcpError('ZOHO_MCP_RESPONSE_LIMIT');
            }
            const next=result.nextCursor;
            if(next===undefined||next===null||next===''){
                const tools=[...names.values()];
                if(!reviewProducts)return tools;
                let productReview={state:'schema_unverified',serviceName:null};
                if(canListProducts(tools)){
                    try{
                        // Official progressive metadata-only first step. Same
                        // bounded regional MCP session; no caller-provided
                        // tool name, no executeTool(s), no mailbox access.
                        const product=await request('tools/call',1000,{name:'ZohoMCP_listProducts',arguments:{}});
                        productReview=readProductReview(product);
                        if(productReview.state==='mail_found'){
                            confirmedService=productReview.serviceName;reviewedTools=tools;
                            let metadataId=1001;
                            const capture=Object.create(null);
                            productReview.mailReview=await reviewMailMetadata(tools,confirmedService,(name,args)=>request('tools/call',metadataId++,{name,arguments:args}),capture);
                            if(readInbox&&productReview.mailReview.stage==='schemas_discovered'){
                                const read=require('./mcpRead');
                                const wrapper=tools.find(t=>t.name==='ZohoMCP_executeTool')?.inputSchema;
                                try{
                                    const result=await read.readInbox({schemas:capture,wrapper,invoke:async(wire,args)=>{
                                        approvedRead={name:'ZohoMCP_executeTool',arguments:{body:{service_name:'ZohoMail',tool_name:wire,arguments:args}}};
                                        try{return await request('tools/call',metadataId++,approvedRead);}finally{approvedRead=null;}
                                    }});
                                    return {tools,productReview,readResult:result};
                                }catch(err){console.info('Zoho read-only import stage',JSON.stringify({stage:typeof err.stage==='string'?err.stage:'unknown'}));}
                            }
                        }
                    }catch(_){productReview={state:'unavailable',serviceName:null};}
                }
                return {tools,productReview};
            }
            if(typeof next!=='string'||next.length>1024||/[\u0000-\u001f\u007f]/.test(next)||seenCursors.has(next))
                throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
            seenCursors.add(next);
            cursor=next;
        }
        throw new ZohoMcpError('ZOHO_MCP_RESPONSE_LIMIT');
    }catch(err){
        if(err instanceof ZohoMcpError)throw err;
        throw new ZohoMcpError('ZOHO_MCP_DISCOVERY');
    }
}
function discoverProgressiveProducts(region,token,{fetchImpl=fetch}={}){
    return discoverTools(region,token,{fetchImpl,includeSchemas:true,reviewProducts:true});
}
function readZohoInbox(region,token,{fetchImpl=fetch}={}){
    if(region!=='IN')throw new ZohoMcpError('ZOHO_MCP_REGION');
    return discoverTools(region,token,{fetchImpl,includeSchemas:true,reviewProducts:true,readInbox:true});
}
module.exports={readZohoInbox,discoverProgressiveProducts,regions,CLIENT_ID,REDIRECT_URI,SCOPE,ZohoMcpError,createAuthorizationUrl,exchangeCode,refreshAccessToken,discoverTools};

