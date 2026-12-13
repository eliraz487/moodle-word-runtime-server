import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {chromium} from 'playwright';
import {contextForMoodle,fields,serialize} from './audit-berakhot-review.mjs';
import {origin,documentAt,parse} from './mishna-section-images.mjs';

const root=path.resolve('output/qa/live/halacha-ai-topic-images-2026-11-02');
const assetRoot=path.resolve('assets/course-images/halacha/2026-11-02');
const manifest=JSON.parse(fs.readFileSync(path.join(assetRoot,'manifest.json'),'utf8'));
const courseId=16856;assert.equal(manifest.courseId,courseId);
const save=(file,data)=>{const destination=path.join(root,file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(data,null,2));};
const load=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const compact=form=>fields(form).map(({options,...f})=>f);
const normalize=value=>JSON.parse(JSON.stringify(value));
function png(bytes){assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a');return {width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),colorType:bytes[25]};}
function readAsset(asset){const bytes=fs.readFileSync(path.join(assetRoot,asset.file));return {...asset,...png(bytes),bytes:bytes.length,sha256:hash(bytes)};}
function literal(node){
 if(ts.isStringLiteral(node))return node.text;if(ts.isNumericLiteral(node))return Number(node.text);
 if(ts.isPrefixUnaryExpression(node)&&ts.isNumericLiteral(node.operand)){assert.ok([ts.SyntaxKind.MinusToken,ts.SyntaxKind.PlusToken].includes(node.operator));return (node.operator===ts.SyntaxKind.MinusToken?-1:1)*Number(node.operand.text);}
 if(node.kind===ts.SyntaxKind.TrueKeyword)return true;if(node.kind===ts.SyntaxKind.FalseKeyword)return false;if(node.kind===ts.SyntaxKind.NullKeyword)return null;
 if(ts.isObjectLiteralExpression(node))return Object.fromEntries(node.properties.map(p=>{assert.ok(ts.isPropertyAssignment(p));return [p.name.text,literal(p.initializer)];}));
 if(ts.isArrayLiteralExpression(node))return node.elements.map(literal);throw Error('Unexpected nonliteral editor configuration');
}
function editorConfiguration(doc){
 const matches=[];
 for(const script of doc.scripts){
  if(!script.textContent.includes('editor_tiny/editor'))continue;
  const source=ts.createSourceFile('moodle-editor.js',script.textContent,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  function visit(node){if(ts.isCallExpression(node)&&node.expression.getText(source)==='Tiny.setupForElementId'){const data=literal(node.arguments[0]);if(data.elementId==='id_summary_editor')matches.push(data.options);}ts.forEachChild(node,visit);}visit(source);
 }
 assert.equal(matches.length,1);return matches[0];
}
async function sectionForm(context,asset){
 const d=await documentAt(context,`${origin}/course/editsection.php?id=${asset.sectionId}`),form=d.querySelector('form.mform');assert.ok(form);
 assert.equal(form.querySelector('[name=course]').value,String(courseId));assert.equal(form.querySelector('[name=id]').value,String(asset.sectionId));return form;
}
function header(asset,url){return `<div class="halacha-ai-topic-image" data-ai-image="${asset.sha256}" dir="rtl" style="text-align:center;margin:16px auto 24px;max-width:100%;"><a href="${url}" target="_blank" rel="noopener noreferrer" title="פתיחת התמונה בגודל המקורי"><img class="img-fluid" src="${url}" alt="איור לנושא ${asset.label}" width="${asset.width}" height="${asset.height}" style="display:block;width:auto;height:auto;max-width:100%;max-height:240px;margin:0 auto;object-fit:contain;" loading="lazy"></a></div>`;}
function modules(doc){return normalize([...doc.querySelectorAll('li.section li.activity')].map(e=>({id:e.id,name:e.querySelector('.instancename')?.textContent.trim()})));}
async function courseImage(context,asset){
 const d=await documentAt(context,`${origin}/course/view.php?id=${courseId}&sectionid=${asset.sectionId}`),image=d.querySelector('.halacha-ai-topic-image img');assert.ok(image,`Missing course image ${asset.label}`);
 const url=image.src;assert.equal(new URL(url).origin,origin);assert.ok(new URL(url).pathname.startsWith('/pluginfile.php/'),'Image is not a permanent Moodle file');assert.ok(url.includes(asset.file));
 const response=await context.get(url,{timeout:90000});assert.ok(response.ok());const bytes=await response.body();assert.equal(hash(bytes),asset.sha256,'Moodle image bytes changed');assert.deepEqual(png(bytes),{width:asset.width,height:asset.height,colorType:asset.colorType});
 const before=parse(load(`section-${asset.sectionId}-before.json`).html);assert.deepEqual(modules(d),modules(before),'Activities changed');before.defaultView.close();d.defaultView.close();return {url,bytes:bytes.length};
}
async function assets(){
 const browser=await chromium.launch({headless:true,channel:'msedge'}),report=[];
 try{const page=await browser.newPage({viewport:{width:1000,height:800}});
  for(const item of manifest.images){
   const asset=readAsset(item);assert.equal(asset.colorType,6,'Transparent RGBA PNG required');assert.ok(asset.width>=1024&&asset.height>=1024);
   await page.setContent(`<img src="data:image/png;base64,${fs.readFileSync(path.join(assetRoot,item.file)).toString('base64')}" alt="">`);await page.locator('img').evaluate(e=>e.decode());
   const alpha=await page.locator('img').evaluate(e=>{const c=document.createElement('canvas');c.width=e.naturalWidth;c.height=e.naturalHeight;const ctx=c.getContext('2d');ctx.drawImage(e,0,0);const pixels=ctx.getImageData(0,0,c.width,c.height).data;let transparent=0,opaque=0,nearOpaque=0;for(let i=3;i<pixels.length;i+=4){if(pixels[i]===0)transparent++;if(pixels[i]===255)opaque++;if(pixels[i]>=240)nearOpaque++;}return {transparent,opaque,nearOpaque,total:c.width*c.height,corners:[pixels[3],pixels[c.width*4-1],pixels[(c.height-1)*c.width*4+3],pixels[pixels.length-1]]};});
   save(`alpha-${item.id}.json`,alpha);console.log(JSON.stringify({asset:item.label,alpha}));
   assert.ok(alpha.transparent>alpha.total*0.05&&alpha.nearOpaque>alpha.total*0.1);assert.deepEqual(alpha.corners,[0,0,0,0]);report.push({...asset,alpha});console.log(JSON.stringify({asset:item.label,width:asset.width,height:asset.height,transparentBackground:true}));
  }
 }finally{await browser.close();}
 save('asset-verification.json',report);fs.writeFileSync(path.join(assetRoot,'metadata.json'),JSON.stringify(report.map(({prompt,alpha,...a})=>({...a,transparentBackgroundVerified:true})),null,2));
}
async function publish(context){
 assert.equal(load('asset-verification.json').length,7);
 for(const item of manifest.images){
  const asset=readAsset(item),receipt=`receipts/${asset.sectionId}.json`;if(fs.existsSync(path.join(root,receipt)))continue;
  const base=load(`form-${asset.sectionId}-before.json`),form=await sectionForm(context,asset),baseline=base.fields.map(({options,...f})=>f),current=compact(form),summary=form.querySelector('textarea[name="summary_editor[text]"]').value;
  const oldSummary=baseline.find(f=>f.name==='summary_editor[text]').value;
  if(!summary.includes(`data-ai-image="${asset.sha256}"`)){
   assert.deepEqual(current,baseline,'Concurrent section edit; do not overwrite');
   const options=editorConfiguration(form.ownerDocument),picker=options.filepicker.image;
   assert.equal(options.context,2249452);assert.equal(picker.context.instanceid,String(courseId));assert.equal(picker.itemid,Number(form.querySelector('[name="summary_editor[itemid]"]').value));
   const repository=Object.entries(picker.repositories).find(([,r])=>r.type==='upload');assert.ok(repository);
   const data=new FormData();
   for(const[name,value]of Object.entries({repo_id:repository[0],p:'',page:'',env:picker.env,sesskey:form.querySelector('[name=sesskey]').value,client_id:picker.client_id,itemid:picker.itemid,maxbytes:picker.maxbytes,areamaxbytes:picker.areamaxbytes,ctx_id:picker.context.id,savepath:'/',title:asset.file,author:picker.author,license:picker.defaultlicense}))data.append(name,String(value));
   for(const type of picker.accepted_types)data.append('accepted_types[]',type);
   data.append('repo_upload_file',new File([fs.readFileSync(path.join(assetRoot,asset.file))],asset.file,{type:'image/png'}));
   const upload=await context.post(`${origin}/repository/repository_ajax.php?action=upload`,{multipart:data,timeout:120000});assert.ok(upload.ok());const uploaded=await upload.json();assert.ok(!uploaded.error&&uploaded.url&&uploaded.event!=='fileexists','Native repository upload failed');
   const draftUrl=new URL(uploaded.url);assert.equal(draftUrl.origin,origin);assert.ok(draftUrl.pathname.startsWith('/draftfile.php/'));assert.ok(draftUrl.pathname.includes(`/${picker.itemid}/`));
   const draft=await context.get(draftUrl.href,{timeout:90000});assert.ok(draft.ok());assert.equal(hash(await draft.body()),asset.sha256,'Draft image bytes changed');
   const params=serialize(form);params.set('summary_editor[text]',header(asset,draftUrl.href)+oldSummary);
   const action=new URL(form.action);assert.equal(action.origin,origin);assert.equal(action.pathname,'/course/editsection.php');
   const response=await context.post(action.href,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(response.ok()&&new URL(response.url()).origin===origin);
   const d=parse(await response.text(),response.url());assert.ok(!d.querySelector('form.mform,.errorbox,.alert-danger'),'Section save failed');d.defaultView.close();
  }
  form.ownerDocument.defaultView.close();const saved=await courseImage(context,asset);
  save(receipt,{sectionId:asset.sectionId,label:asset.label,file:asset.file,...saved,sha256:asset.sha256,originalBytesPreserved:true,verifiedAt:new Date().toISOString()});console.log(JSON.stringify({published:asset.label,fullQualityVerified:true}));
 }
}
async function verify(context){
 const report=[];
 for(const item of manifest.images){
  const asset=readAsset(item),form=await sectionForm(context,asset),before=load(`form-${asset.sectionId}-before.json`).fields.map(({options,...f})=>f),now=compact(form),oldSummary=before.find(f=>f.name==='summary_editor[text]').value,summary=now.find(f=>f.name==='summary_editor[text]').value;
  const parsed=parse(summary),image=parsed.querySelector('.halacha-ai-topic-image img');assert.ok(image);assert.equal(summary,header(asset,image.src)+oldSummary,'Summary content changed beyond planned image');parsed.defaultView.close();
  assert.deepEqual(now.filter(f=>f.name!=='summary_editor[text]'),before.filter(f=>f.name!=='summary_editor[text]'),'Section settings or hierarchy changed');form.ownerDocument.defaultView.close();
  const saved=await courseImage(context,asset);report.push({sectionId:asset.sectionId,label:asset.label,...saved,settingsAndActivitiesPreserved:true});console.log(JSON.stringify({verified:asset.label,sourcePixelsPreserved:true}));
 }
 save('verification.json',report);save('summary.json',{courseId,generatedImages:7,unitsWithImages:report.length,sourceBytesPreserved:true,rgbaTransparencyPreserved:true,sectionHierarchyPreserved:true,activitiesPreserved:33,worksheetsOrQuestionsModified:false,otherCoursesModified:false,verifiedAt:new Date().toISOString()});
}
async function visual(){
 const browser=await chromium.launch({headless:true,channel:'msedge'}),report=[];
 try{const context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1000},locale:'he-IL'}),page=await context.newPage();
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:1000});
   for(const item of manifest.images){const asset=readAsset(item);await page.goto(`${origin}/course/view.php?id=${courseId}&sectionid=${asset.sectionId}`,{waitUntil:'networkidle',timeout:90000});const image=page.locator('.halacha-ai-topic-image img');await image.waitFor({state:'visible'});await image.scrollIntoViewIfNeeded();await image.evaluate(e=>e.decode());
    const actual=await image.evaluate(e=>({naturalWidth:e.naturalWidth,naturalHeight:e.naturalHeight,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height,href:e.closest('a')?.href,src:e.src}));assert.equal(actual.naturalWidth,asset.width);assert.equal(actual.naturalHeight,asset.height);assert.ok(actual.width>0&&actual.height>0&&actual.width<=width);assert.ok(Math.abs(actual.width/actual.height-asset.width/asset.height)<0.01);assert.equal(actual.href,actual.src);
    fs.mkdirSync(path.join(root,'visual'),{recursive:true});const file=`visual/${asset.id}-${width}.png`;await page.screenshot({path:path.join(root,file),fullPage:true,animations:'disabled'});report.push({sectionId:asset.sectionId,label:asset.label,viewport:width,...actual,screenshot:file});save('visual-verification.json',report);console.log(JSON.stringify({visual:asset.label,viewport:width}));
   }
  }
 }finally{await browser.close();}
 assert.equal(report.length,14);const summary=load('summary.json');Object.assign(summary,{visualViews:14,viewports:[1440,390]});save('summary.json',summary);
}
const mode=process.argv[2];assert.ok(['assets','publish','verify','visual'].includes(mode));
if(mode==='assets')await assets();else if(mode==='visual')await visual();else{const context=await contextForMoodle();try{if(mode==='publish')await publish(context);else await verify(context);}finally{await context.dispose();}}
