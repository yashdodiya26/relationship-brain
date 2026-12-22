/* Local-only deterministic document retrieval for TXT, MD and CSV. */
(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports) module.exports=factory();
    else root.KnowledgeSearch=factory();
})(typeof globalThis==='object'?globalThis:this,function(){
    'use strict';
    const MAX_BYTES=1024*1024, MAX_DOCUMENTS=12, MAX_TOTAL_BYTES=4*MAX_BYTES, CHUNK_SIZE=1800, MAX_CHUNKS=20000;
    function fail(message){throw Error(message);}
    function normalize(s){return s.normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu,' ').trim();}
    function terms(value){return [...new Set(normalize(value).match(/[\p{L}\p{N}\p{M}]+/gu)||[])];}
    function validateName(name){
        if(typeof name!=='string'||name.length>255||!/^[^/\\\u0000-\u001f]+\.(txt|md|csv)$/i.test(name))fail('Use a TXT, MD, or CSV document.');
        return name.split('.').pop().toLowerCase();
    }
    function decodeBytes(bytes){
        if(!(bytes instanceof Uint8Array)||bytes.byteLength>MAX_BYTES)fail('Document exceeds the 1 MB limit.');
        let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch(_){fail('Document must use valid UTF-8 text.');}
        if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text))fail('Binary or unsupported control content detected.');
        return text.replace(/\r\n?/g,'\n');
    }
    // CSV reader handles quoted commas, doubled quotes, and quoted line breaks.
    // Citations preserve original physical line ranges, not generated row numbers.
    function parseCSV(text){
        const rows=[];let fields=[],field='',quoted=false,closed=false,line=1,start=1;
        function pushField(){fields.push(field);field='';closed=false;if(fields.length>200)fail('CSV row has too many columns.');}
        function pushRow(){pushField();if(fields.some(v=>v.trim()))rows.push({fields,startLine:start,endLine:line});fields=[];if(rows.length>MAX_CHUNKS)fail('Too many CSV rows.');}
        for(let i=0;i<text.length;i++){
            const ch=text[i];
            if(quoted){
                if(ch==='"'){
                    if(text[i+1]==='"'){field+='"';i++;}
                    else{quoted=false;closed=true;}
                }else{field+=ch;if(ch==='\n')line++;}
            }else if(closed && ch!==',' && ch!=='\n'){
                fail('Malformed CSV: text after closing quote.');
            }else if(ch==='"'){
                if(field!=='')fail('Malformed CSV: unexpected quote.');
                quoted=true;
            }else if(ch===',')pushField();
            else if(ch==='\n'){pushRow();line++;start=line;}
            else field+=ch;
        }
        if(quoted)fail('Malformed CSV: unclosed quoted field.');
        if(field||fields.length||closed)pushRow();
        return rows;
    }
    function addChunk(chunks,text,startLine,endLine){
        if(!text.trim())return;
        for(let i=0;i<text.length;i+=CHUNK_SIZE){
            const part=text.slice(i,i+CHUNK_SIZE);
            if(part.trim())chunks.push({text:part,startLine,endLine});
            if(chunks.length>MAX_CHUNKS)fail('Too many document sections.');
        }
    }
    function textChunks(text){
        const chunks=[],lines=text.split('\n');let content=[],length=0,start=1;
        function flush(end){if(content.length)addChunk(chunks,content.join('\n'),start,end);content=[];length=0;}
        for(let i=0;i<lines.length;i++){
            const line=lines[i];
            if(content.length&&(content.length>=10||length+line.length+1>CHUNK_SIZE)){flush(i);start=i+1;}
            if(!content.length)start=i+1;
            if(line.length>CHUNK_SIZE){addChunk(chunks,line,i+1,i+1);continue;}
            content.push(line);length+=line.length+1;
        }
        flush(lines.length);
        return chunks;
    }
    function createDocument(name,bytes,id){
        const kind=validateName(name),text=decodeBytes(bytes);
        const chunks=[];
        if(kind==='csv'){
            for(const row of parseCSV(text))addChunk(chunks,row.fields.join(' | '),row.startLine,row.endLine);
        }else chunks.push(...textChunks(text));
        if(!chunks.length)fail('Document contains no searchable text.');
        return {id,name,kind,bytes:bytes.byteLength,chunks};
    }
    function search(documents,query,limit=15){
        if(typeof query!=='string'||query.length>200)fail('Search must be at most 200 characters.');
        const phrase=normalize(query),words=terms(query);
        if(!words.length)fail('Enter a word or phrase to search.');
        if(words.length>20)fail('Search at most 20 distinct terms.');
        if(!Number.isInteger(limit)||limit<1||limit>30)fail('Invalid search limit.');
        const result=[];
        for(const doc of documents)for(let i=0;i<doc.chunks.length;i++){
            const chunk=doc.chunks[i],normalized=normalize(chunk.text),tokenSet=new Set(terms(chunk.text));
            const matched=words.filter(word=>tokenSet.has(word));
            if(!matched.length)continue;
            const score=matched.length*10+(normalized.includes(phrase)?25:0);
            result.push({docId:doc.id,document:doc.name,startLine:chunk.startLine,endLine:chunk.endLine,text:chunk.text,score,matched,chunkIndex:i});
        }
        return result.sort((a,b)=>b.score-a.score||a.document.localeCompare(b.document)||a.startLine-b.startLine||a.chunkIndex-b.chunkIndex).slice(0,limit);
    }
    return Object.freeze({MAX_BYTES,MAX_DOCUMENTS,MAX_TOTAL_BYTES,createDocument,parseCSV,search});
});
