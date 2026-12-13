import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {documentFor,textOf} from './mishna-cross-unit-format.mjs';

export const output=path.resolve(process.env.MISHNA_DETAIL_OUTPUT??'output/qa/live/mishna-detailed-review-2026-11-04');
const apiOrigin=process.env.SCRIPTURE_API_ORIGIN??'https://www.sefaria.org';
const books=[['Genesis',50],['Exodus',40],['Leviticus',27],['Numbers',36],['Deuteronomy',34],['Joshua',24],['Judges',21],['I Samuel',31],['II Samuel',24],['I Kings',22],['II Kings',25],['Isaiah',66],['Jeremiah',52],['Ezekiel',48],['Hosea',14],['Joel',4],['Amos',9],['Obadiah',1],['Jonah',4],['Micah',7],['Nahum',3],['Habakkuk',3],['Zephaniah',3],['Haggai',2],['Zechariah',14],['Malachi',3],['Psalms',150],['Proverbs',31],['Job',42],['Song of Songs',8],['Ruth',4],['Lamentations',5],['Ecclesiastes',12],['Esther',10],['Daniel',12],['Ezra',10],['Nehemiah',13],['I Chronicles',29],['II Chronicles',36]];
export function save(name,value){const file=path.join(output,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2));}
export function load(name){return JSON.parse(fs.readFileSync(path.join(output,name),'utf8'));}
export const consonants=text=>String(text??'').normalize('NFD').replace(/\p{M}/gu,'').replace(/[^א-ת]/gu,'');
export function canonicalWord(text){
 let s=consonants(text);
 if(/['׳’]$/u.test(text)&&/^([ובכלמש]?)(ה)$/u.test(s))return s.replace(/ה$/u,'יהוה');
 return s.replace(/^([ובכלמש]?)(אלו?ק)/u,'$1אלה');
}
export function tokens(text){return [...String(text).matchAll(/[א-ת][א-ת\u0591-\u05BD\u05BF-\u05C7]*(?:['׳’](?![א-ת]))?/gu)].map(m=>({text:m[0],key:canonicalWord(m[0]),start:m.index,end:m.index+m[0].length}));}
const withoutCantillation=text=>text.replace(/[\u0591-\u05AF\u05BD]/gu,'').normalize('NFC');
export async function downloadCorpus(){
 assert.equal(new URL(apiOrigin).protocol,'https:');let cursor=0;
 await Promise.all(Array.from({length:2},async()=>{
  while(cursor<books.length){
   const [book,chapters]=books[cursor++],name=`scripture/${book.replaceAll(' ','-')}.json`;if(fs.existsSync(path.join(output,name)))continue;
   const url=new URL(`/api/texts/${encodeURIComponent(`${book}.1-${chapters}`)}`,apiOrigin);for(const [k,v]of Object.entries({context:'0',commentary:'0',lang:'he',vhe:'Tanach with Nikkud'}))url.searchParams.set(k,v);
   const r=await fetch(url,{signal:AbortSignal.timeout(45000)});assert.ok(r.ok,`Scripture source HTTP ${r.status}: ${book}`);const data=await r.json();
   assert.equal(data.heVersionTitle,'Tanach with Nikkud',`Do not silently change scripture editions: ${book}`);assert.equal(data.heLicense,'Public Domain');
   let he=data.he;if(chapters===1&&typeof he?.[0]==='string')he=[he];assert.ok(Array.isArray(he)&&he.length===chapters&&he.every(c=>Array.isArray(c)&&c.every(v=>typeof v==='string')),`Incomplete book: ${book}`);
   save(name,{book,chapters,version:data.heVersionTitle,license:data.heLicense,versionSource:data.heVersionSource,url:url.href,he,sha256:createHash('sha256').update(JSON.stringify(he)).digest('hex')});console.log(JSON.stringify({downloaded:book,chapters,verses:he.flat().length}));
  }
 }));
 save('scripture/corpus-manifest.json',books.map(([book])=>{const {he,...meta}=load(`scripture/${book.replaceAll(' ','-')}.json`);return{...meta,verses:he.flat().length};}));
}
export function buildVerseIndex(corpus){
 const index=new Map();
 for(const source of corpus)for(const [ci,chapter]of source.he.entries())for(const [vi,html]of chapter.entries()){
  const words=tokens(withoutCantillation(html.includes('<')?textOf(html):html)),verse={ref:`${source.book} ${ci+1}:${vi+1}`,url:`${apiOrigin}/${encodeURIComponent(source.book.replaceAll(' ','_'))}.${ci+1}.${vi+1}`,words};
  for(let at=0;at<=words.length-3;at++){const key=words.slice(at,at+3).map(t=>t.key).join(' ');if(!index.has(key))index.set(key,[]);index.get(key).push({verse,at});}
 }
 return index;
}
export function loadVerseIndex(corpusRoot=output){return buildVerseIndex(books.map(([book])=>JSON.parse(fs.readFileSync(path.join(corpusRoot,`scripture/${book.replaceAll(' ','-')}.json`),'utf8'))));}
const referencePattern=/בראשית|שמות|ויקרא|במדבר|דברים|תהלים|תהילים|משלי|ישעיהו|ירמיהו|יחזקאל|הושע|יואל|עמוס|עובדיה|יונה|מיכה|נחום|חבקוק|צפניה|חגי|זכריה|מלאכי|יהושע|שופטים|שמואל|מלכים|איוב|רות|אסתר|דניאל|קהלת|איכה|נחמיה|עזרא|דברי הימים/u;
export function vocalizeHtml(html,index,{gapfill=false}={}){
 const d=documentFor(html),edits=[],ambiguous=[];
 // Work inside leaf paragraphs: never align words across unrelated source blocks.
 let blocks=[...d.body.querySelectorAll('p,li,td,th')].filter(e=>!e.querySelector('p,li,td,th'));
 if(!blocks.length)blocks=[d.body];
 for(const block of blocks){
  if(block.closest('.word-toshba-segment-title,.word-toshba-page-title,.word-toshba-section-title,.mishna-recording-help,.mishna-template-help'))continue;
  const walker=d.createTreeWalker(block,4),nodes=[];let n,total=0;
  while(n=walker.nextNode()){if(n.parentElement.closest('script,style'))continue;nodes.push({node:n,start:total,end:total+n.data.length});total+=n.data.length;}
  const plain=nodes.map(n=>n.node.data).join(''),words=tokens(plain),replacements=[];
  const hasReference=referencePattern.test(plain);
  const gaps=gapfill?[...plain.matchAll(/\[[^\]]*\]/gu)].map(m=>({start:m.index,end:m.index+m[0].length})):[];
  for(let i=0;i<=words.length-3;){
   const key=words.slice(i,i+3).map(t=>t.key).join(' '),candidates=[];
   for(const candidate of index.get(key)??[]){let count=0;while(i+count<words.length&&candidate.at+count<candidate.verse.words.length&&words[i+count].key===candidate.verse.words[candidate.at+count].key)count++;if(count>=3)candidates.push({...candidate,count});}
   if(!candidates.length){i++;continue;}
   const longest=Math.max(...candidates.map(c=>c.count)),best=candidates.filter(c=>c.count===longest);
   const quoted=/(?:^|[\s:(])(?:["“״])[^"”״]*$/u.test(plain.slice(0,words[i].start));
   if(longest<(hasReference||quoted?5:7)){i++;continue;}
   const variants=new Set(best.map(c=>c.verse.words.slice(c.at,c.at+longest).map(t=>t.text).join(' ')));
   if(variants.size>1){ambiguous.push({text:plain.slice(words[i].start,words[i+longest-1].end),references:best.map(c=>c.verse.ref)});i+=longest;continue;}
   const chosen=best[0],changed=[];
   for(let j=0;j<longest;j++){
    const original=words[i+j],vocal=chosen.verse.words[chosen.at+j].text;
    if(consonants(original.text)!==consonants(vocal)||original.text===vocal||gaps.some(g=>original.start>=g.start&&original.end<=g.end))continue;
    if(!nodes.some(n=>original.start>=n.start&&original.end<=n.end))continue;
    replacements.push({...original,replacement:vocal});changed.push({before:original.text,after:vocal});
   }
   if(changed.length)edits.push({ref:chosen.verse.ref,url:chosen.verse.url,quoted,hasReference,before:plain.slice(words[i].start,words[i+longest-1].end),words:changed});i+=longest;
  }
  for(const entry of nodes){let text=entry.node.data;for(const replacement of replacements.filter(r=>r.start>=entry.start&&r.end<=entry.end).sort((a,b)=>b.start-a.start))text=text.slice(0,replacement.start-entry.start)+replacement.replacement+text.slice(replacement.end-entry.start);entry.node.data=text;}
 }
 const result=edits.length?d.body.innerHTML:html;d.defaultView.close();assert.equal(consonants(textOf(result)),consonants(textOf(html)),'Vocalization must not change consonants');
 return{html:result,edits,ambiguous};
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 const mode=process.argv[2];assert.equal(mode,'download','Choose download');await downloadCorpus();
}
