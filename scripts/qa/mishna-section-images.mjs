import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {JSDOM,VirtualConsole} from 'jsdom';
import {chromium} from 'playwright';
import {contextForMoodle,fields,serialize} from './audit-berakhot-review.mjs';

export const root=path.resolve('output/qa/live/section-images-2026-11-02');
export const origin=process.env.MOODLE_ORIGIN??'https://artzi.lms.education.gov.il';
assert.equal(origin,'https://artzi.lms.education.gov.il');
export const courseId=16845;
export const targets=[
 {section:1,id:215554,label:'ברכות',file:'1d.png'},
 {section:2,id:218525,label:'צדקה אמת ויושר',file:'12.png'},
 {section:3,id:215555,label:'תורה ומצוות',file:'tora.png'},
 {section:4,id:218524,label:'תפילה',file:'10.png'},
 {section:5,id:215556,label:'מבואות',file:'massechet.png',newName:'מבואות'},
 {section:6,id:215557,label:'שבת',file:'8b.png',newName:'שבת'},
 {section:7,id:215558,label:'מועדים',file:'11.png',newName:'מועדים'},
 {section:8,id:215559,label:'בין אדם לחברו',file:'9b.png',newName:'בין אדם לחברו'},
 {section:9,id:215560,label:'כבודו של אדם',file:'hands.png',newName:'כבודו של אדם'},
 {section:10,id:215561,label:'ארץ ישראל ומצוות התלויות בארץ',file:'wheatb.png',newName:'ארץ ישראל ומצוות התלויות בארץ'},
];
export const load=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
export const save=(file,data)=>{const dest=path.join(root,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,JSON.stringify(data,null,2));};
export const parse=(html,url=origin)=>new JSDOM(html,{url,virtualConsole:new VirtualConsole()}).window.document;
export const compact=form=>fields(form).map(({options,...f})=>f);
export async function documentAt(context,url){const r=await context.get(url,{timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin,'Authenticated Moodle session required');return parse(await r.text(),r.url());}
export async function sectionForm(context,target){const d=await documentAt(context,`${origin}/course/editsection.php?id=${target.id}`),form=d.querySelector('form.mform');assert.ok(form);assert.equal(form.querySelector('[name=course]').value,String(courseId));assert.equal(form.querySelector('[name=id]').value,String(target.id));return form;}
function modules(d){return [...d.querySelectorAll('li.activity')].map(e=>({id:e.id,name:e.querySelector('.instancename')?.textContent.trim()}));}
export function imageHtml(image,label){return `<div class="mishna-unit-original-image" data-unit-image="${image.sha256}" dir="rtl" style="text-align:center;margin:0 auto 24px;max-width:100%;"><a href="${image.url}" target="_blank" rel="noopener noreferrer" title="פתיחת התמונה בגודל המקורי"><img class="img-fluid" src="${image.url}" alt="${label}" width="${image.width}" height="${image.height}" style="display:block;width:auto;height:auto;max-width:100%;max-height:240px;margin:0 auto;object-fit:contain;" loading="lazy"></a></div>`;}
export function expectedSummary(before,target){const images=load('source-image-metadata.json'),image=images.find(i=>path.basename(i.file)===target.file);assert.ok(image);assert.equal(image.label,target.label);const old=before.fields.find(f=>f.name==='summary_editor[text]').value;assert.ok(!old.includes('mishna-unit-original-image'),'Adopt an existing unit image explicitly');return imageHtml(image,target.label)+old;}
async function audit(context){
 assert.ok(!fs.existsSync(path.join(root,'before-sections.json')),'Keep the original baseline');const report=[];
 for(const target of targets){
  const form=await sectionForm(context,target),values=compact(form),rawColors=Object.fromEntries([...form.querySelectorAll('input[type=color]')].map(e=>[e.name,e.getAttribute('value')??'']));
  const d=await documentAt(context,`${origin}/course/view.php?id=${courseId}&section=${target.section}`),items=modules(d);
  if(target.newName){assert.equal(values.find(f=>f.name==='name').value,'','Reuse only an unnamed section');assert.equal(items.length,0,'Never rename a section containing activities');}
  report.push({...target,fields:values,rawColors,modules:items});save(`before-section-${target.id}.json`,{html:form.ownerDocument.documentElement.outerHTML,fields:values,rawColors,modules:items});
  form.ownerDocument.defaultView.close();d.defaultView.close();console.log(JSON.stringify({audited:target.label,existingActivities:items.length,preparedEmptySection:!!target.newName}));
 }
 save('before-sections.json',report);
}
async function apply(context){
 const before=load('before-sections.json');
 for(const target of targets){
  const file=`receipts/section-${target.id}.json`;if(fs.existsSync(path.join(root,file)))continue;
  const base=before.find(s=>s.id===target.id),summary=expectedSummary(base,target),form=await sectionForm(context,target),now=compact(form);
  assert.equal(now.find(f=>f.name==='summary_editor[text]').value,base.fields.find(f=>f.name==='summary_editor[text]').value,'Concurrent summary edit');
  assert.equal(now.find(f=>f.name==='name').value,base.fields.find(f=>f.name==='name').value,'Concurrent section rename');
  const params=serialize(form);params.set('summary_editor[text]',summary);if(target.newName)params.set('name',target.newName);
  // HTML color inputs turn an inherited empty value into black; preserve the raw stored value.
  for(const[name,value]of Object.entries(base.rawColors))params.set(name,value);
  const r=await context.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);const d=parse(await r.text(),r.url());
  assert.ok(!d.querySelector('form.mform,.alert-danger,.errorbox'),'Native section save failed');d.defaultView.close();form.ownerDocument.defaultView.close();
  const check=await sectionForm(context,target),after=compact(check);assert.equal(after.find(f=>f.name==='summary_editor[text]').value,summary);assert.equal(after.find(f=>f.name==='name').value,target.newName??base.fields.find(f=>f.name==='name').value);check.ownerDocument.defaultView.close();
  save(file,{...target,fields:after,originalSourceUrl:load('source-image-metadata.json').find(i=>path.basename(i.file)===target.file).url,verified:true});console.log(JSON.stringify({savedSection:target.label,reusedEmptySection:!!target.newName}));
 }
}
async function thumbnails(){
 const browser=await chromium.launch({headless:true,channel:'msedge'}),report=[];
 try{const page=await browser.newPage({viewport:{width:360,height:244},deviceScaleFactor:1});
  for(const image of load('source-image-metadata.json')){
   const b=fs.readFileSync(path.join(root,image.file));assert.equal(createHash('sha256').update(b).digest('hex'),image.sha256);
   // Render a navigation preview only; the full-resolution source is never rewritten.
   await page.setContent(`<style>html,body{margin:0;width:360px;height:244px;background:#fff}img{position:absolute;left:80px;top:35px;width:200px;height:110px;object-fit:contain}</style><img src="data:image/png;base64,${b.toString('base64')}" alt="">`);
   await page.locator('img').evaluate(e=>e.decode());const file=`thumbnails/${path.basename(image.file)}`;fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});await page.screenshot({path:path.join(root,file),animations:'disabled'});
   const bytes=fs.readFileSync(path.join(root,file));assert.ok(bytes.length<3*1024*1024);report.push({source:image.file,sourceSha256:image.sha256,file,width:360,height:244,bytes:bytes.length});
  }
 }finally{await browser.close();}save('thumbnail-manifest.json',report);console.log(JSON.stringify({navigationPreviews:report.length,originalsUnchanged:true}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 const mode=process.argv[2];if(mode==='thumbnails')await thumbnails();else{const context=await contextForMoodle();try{if(mode==='audit')await audit(context);else if(mode==='apply')await apply(context);else throw Error('Modes: audit, apply, thumbnails');}finally{await context.dispose();}}
}
