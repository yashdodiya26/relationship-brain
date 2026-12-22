'use strict';
const k=window.KnowledgeSearch, $=id=>document.getElementById(id);
let docs=[],nextId=1,loading=false;
const node=(tag,text='',css='')=>{const el=document.createElement(tag);el.textContent=text;if(css)el.className=css;return el;};
const size=bytes=>Math.max(1,Math.ceil(bytes/1024))+' KB';
function status(id,message,error=false){$(id).textContent=message;$(id).classList.toggle('error',error);}
function clearResults(){$('results').replaceChildren();status('result-status',docs.length?'Enter a keyword or phrase to find evidence.':'Select documents to begin.');}
function renderDocs(){
    const root=$('documents');root.replaceChildren();
    for(const doc of docs){
        const card=node('div','','doc row'),summary=node('div');
        summary.append(node('h3',doc.name),node('p',size(doc.bytes)+' · '+doc.chunks.length+' sections','muted'));
        const remove=node('button','Remove');remove.type='button';remove.disabled=loading;
        remove.setAttribute('aria-label','Remove '+doc.name);remove.addEventListener('click',()=>{
            docs=docs.filter(value=>value.id!==doc.id);renderDocs();clearResults();status('upload-status',docs.length?'Document removed.':'No documents selected.');
        });card.append(summary,remove);root.append(card);
    }
    $('clear').disabled=loading||!docs.length;
    $('query').disabled=loading||!docs.length;$('search').disabled=loading||!docs.length;
    $('files').disabled=loading||docs.length>=k.MAX_DOCUMENTS;
}
$('files').addEventListener('change',async()=>{
    if(loading)return;loading=true;const input=$('files'),files=Array.from(input.files||[]);input.value='';renderDocs();
    let added=0;const errors=[];
    try{
        for(const file of files){
            if(docs.length>=k.MAX_DOCUMENTS){errors.push('Maximum document count reached.');break;}
            if(file.size>k.MAX_BYTES){errors.push(file.name+': File exceeds 1 MB.');continue;}
            if(docs.reduce((sum,d)=>sum+d.bytes,0)+file.size>k.MAX_TOTAL_BYTES){errors.push(file.name+': Total size exceeds 4 MB.');continue;}
            try{
                const bytes=new Uint8Array(await file.arrayBuffer());
                docs.push(k.createDocument(file.name,bytes,nextId++));added++;
            }catch(err){errors.push(file.name+': '+(err?.message||'Unreadable document.'));}
        }
    }finally{loading=false;renderDocs();clearResults();status('upload-status',[added?added+' document(s) indexed locally.':'No documents added.',...errors].join('\n'),errors.length>0);}
});
$('clear').addEventListener('click',()=>{if(loading)return;docs=[];$('query').value='';renderDocs();clearResults();status('upload-status','All local documents cleared.');});
$('search-form').addEventListener('submit',event=>{
    event.preventDefault();if(loading||!docs.length)return;
    const root=$('results');root.replaceChildren();
    try{
        const hits=k.search(docs,$('query').value);
        status('result-status',hits.length?hits.length+' matching passages shown.':'No matching passages. Try different keywords.');
        for(const hit of hits){
            const article=node('article','','result');
            const line=hit.startLine===hit.endLine?'line '+hit.startLine:'lines '+hit.startLine+'–'+hit.endLine;
            article.append(node('h3',hit.document),node('span',line,'citation'),node('p',hit.text),node('div','Matched: '+hit.matched.join(', '),'keywords'));
            root.append(article);
        }
    }catch(err){status('result-status',err.message||'Search unavailable.',true);}
});
renderDocs();
