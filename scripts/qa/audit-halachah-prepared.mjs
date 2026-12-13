import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {chromium} from 'playwright';

const root='output/qa/live/halacha-transfer-2026-10-19',units=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));
if(!process.env.HALACHA_FILE_ID){
 const reports=[];
 for(const u of units)for(const l of u.lessons.filter(l=>l.fileId)){
  const r=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url)],{stdio:'inherit',env:{...process.env,HALACHA_FILE_ID:l.fileId}});assert.equal(r.status,0,l.name);
  reports.push(JSON.parse(fs.readFileSync(path.join(root,u.key,'prepared',`lesson-${l.number}.qa.json`))));
  fs.writeFileSync(path.join(root,'prepared-qa.json'),JSON.stringify(reports,null,2));
 }
 process.exit(0);
}
const key=s=>String(s??'').normalize('NFD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const htmlDom=new JSDOM('<body/>'),doc=htmlDom.window.document;
const plain=s=>{doc.body.innerHTML=String(s??'');doc.querySelectorAll('[hidden],script,style').forEach(e=>e.remove());return doc.body.textContent;};
for(const u of units)for(const l of u.lessons.filter(l=>l.fileId===process.env.HALACHA_FILE_ID)){
 const out=path.join(root,u.key,'prepared'),render=JSON.parse(fs.readFileSync(path.join(out,`lesson-${l.number}.render.json`))),source=JSON.parse(fs.readFileSync(path.join(root,u.key,`${l.fileId}.source.json`)));
 const parsed=JSON.parse(fs.readFileSync(path.join(out,`lesson-${l.number}.parsed.json`)));
 const xdom=new JSDOM(render.moduleXml,{contentType:'text/xml'}),xml=xdom.window.document;
 const externalOptions=[...xml.querySelectorAll('questiontext > text')].flatMap(t=>{doc.body.innerHTML=t.textContent;return [...doc.querySelectorAll('[data-word-external-options]')].flatMap(e=>JSON.parse(e.getAttribute('data-word-external-options')));});
 const body=render.previewPages.map(p=>plain(p.html)).join('\n');
 const choiceParts=[...xml.querySelectorAll('question[type=multichoice] questiontext > text, question[type=multichoice] answer > text')].map(t=>key(plain(t.textContent))).sort((a,b)=>b.length-a.length);
 const full=key(body+'\n'+[...xml.querySelectorAll('text')].map(t=>plain(t.textContent)).join('\n')+'\n'+externalOptions.join('\n')+'\n'+JSON.stringify(parsed.meta));
 const firstPage=source.find(p=>/^\[(?:עמוד|עמ[׳']|מקטע)\s*\d+/u.test(p.text.trim()))?.index??0;
 const coverage=source.filter(p=>p.index>=firstPage&&p.text.length>35).filter(p=>{
  const text=p.text.replace(/^\[[^\]]+\]/u,'').replace(/^[א-ת\d]+[.)]\s*/u,'').replace(/(?:נכון\s*\/\s*לא\s*נכון|כן\s*\/\s*לא)\s*\.?$/u,'');
  if(key(text).length<25)return false;
  if(/[אבגד]\./u.test(p.text)){
   let remainder=key(text);
   for(const part of choiceParts)if(part.length>=3)remainder=remainder.replace(part,'');
   if(/^[אבגד]{0,4}$/u.test(remainder))return false;
  }
  const segments=/א\..*ב\./su.test(text)?text.split(/(?<![\p{L}\p{N}])[אבגד]\.[\s]*/u):[text];
  const chunks=segments.flatMap(segment=>key(segment).match(/.{1,65}/gu)??[]);
  return chunks.some(chunk=>chunk.length>15&&!full.includes(chunk));
 }).map(p=>({index:p.index,text:p.text}));
 const unauthorized=[...new Set(render.previewPages.flatMap(p=>[...p.html.matchAll(/https?:\/\/lomdot\.education\.gov\.il\/sulamot\/[^\s"'<>]+/gu)].map(m=>m[0])))].filter(s=>!/^https:\/\/lomdot\.education\.gov\.il\/sulamot\/toshba\/(?:menora\.png|shabat\.png|food\.png|refael\.jpeg)$/u.test(s));
 const emptyQuestions=[...xml.querySelectorAll('question:not([type=category])')].filter(q=>!q.querySelector('questiontext > text').textContent.includes('data-word-content-page-anchor=')&&key(plain(q.querySelector('questiontext > text').textContent)).length<3).map(q=>q.querySelector('name > text').textContent);
 const unknownMarkers=[...new Set([...body.matchAll(/\[[^\[\]\n]{2,45}\]/gu)].map(m=>m[0]))];
 const visuals=[];
 if(process.env.HALACHA_VISUAL_QA==='true'){
  const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1440,height:1000}});
  try{for(const p of render.previewPages){
   await page.setContent(p.html,{waitUntil:'domcontentloaded',timeout:45000});
   await page.evaluate(()=>Promise.race([Promise.all([...document.images].map(i=>i.complete?null:new Promise(r=>{i.onload=r;i.onerror=r;}))),new Promise(r=>setTimeout(r,4000))]));
   await page.evaluate(()=>document.fonts.ready);
   const metrics=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,brokenImages:[...document.images].filter(i=>!i.complete||!i.naturalWidth).map(i=>i.src.startsWith('data:')?'embedded-image':i.src),text:document.body.innerText.length}));
   await page.screenshot({path:path.join(out,`lesson-${l.number}-page-${p.pageNumber}.png`),fullPage:true});
   visuals.push({page:p.pageNumber,...metrics});
  }}finally{await browser.close();}
 }
 const report={unit:u.key,lesson:Number(l.number),coverage,unauthorized,emptyQuestions,unknownMarkers,visuals};
 fs.writeFileSync(path.join(out,`lesson-${l.number}.qa.json`),JSON.stringify(report,null,2));
 console.log(JSON.stringify({...report,visuals:visuals.filter(v=>v.overflow||v.brokenImages.length)}));
 xdom.window.close();
}
htmlDom.window.close();
