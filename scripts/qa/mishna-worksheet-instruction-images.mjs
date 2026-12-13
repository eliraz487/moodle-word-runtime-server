import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {JSDOM,VirtualConsole} from 'jsdom';
import {chromium} from 'playwright';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {origin,courseId as defaultCourseId,targets as defaultUnits,documentAt,parse,load as sourceLoad} from './mishna-section-images.mjs';

const configFile=process.argv[3];
const config=configFile?JSON.parse(fs.readFileSync(configFile,'utf8')):null;
const courseId=config?.courseId??defaultCourseId,units=config?.units??defaultUnits;
assert.ok([16845,16856].includes(courseId),'Unsupported course scope');
assert.ok(units.every(unit=>Number.isInteger(unit.id)&&Number.isInteger(unit.section)));
const root=path.resolve(config?.output??'output/qa/live/worksheet-instruction-images-2026-11-02');
assert.ok(root.startsWith(path.resolve('output/qa/live')+path.sep),'Audit output must remain under ignored live artifacts');
const introName='introeditor[text]';
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const normalize=value=>String(value).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
const save=(file,data)=>{const destination=path.join(root,file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(data,null,2));};
const load=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
const exists=file=>fs.existsSync(path.join(root,file));
function settings(form){
 const values=Object.fromEntries(fields(form).filter(f=>f.type!=='radio'||f.checked).map(f=>[f.name,f.type==='checkbox'?f.checked:normalize(f.value)]));
 for(const [name,value]of Object.entries(values))if(name.endsWith('[enabled]')&&value===false){const prefix=name.slice(0,-'[enabled]'.length);for(const part of ['day','month','year','hour','minute'])delete values[`${prefix}[${part}]`];}
 const protectedValues=[...form.querySelectorAll('input[type=password]')].map(e=>[e.name,hash(e.value)]);
 return {...values,__protectedFields:protectedValues};
}
async function formFor(context,target){
 const form=await readForm(context,`${origin}/course/modedit.php?update=${target.cmid}&return=1`);
 assert.equal(form.querySelector('[name=course]').value,String(courseId));assert.equal(form.querySelector('[name=update]').value,String(target.cmid));
 assert.equal(form.querySelector('[name=modulename]').value,'moeworksheets');return form;
}
async function discover(context){
 const result=[];
 for(const unit of units){
  const d=await documentAt(context,`${origin}/course/view.php?id=${courseId}&section=${unit.section}`);
  const section=d.querySelector(`#section-${unit.section}`);assert.ok(section,`Missing unit ${unit.section}`);
  for(const activity of section.querySelectorAll('li.activity')){
   const anchor=[...activity.querySelectorAll('a[href]')].find(a=>new URL(a.href).pathname==='/mod/moeworksheets/view.php');if(!anchor)continue;
   const expectedImage=unit.imageUrl??`https://lomdot.education.gov.il/sulamot/toshba/${unit.file}`;
   assert.ok([origin,'https://lomdot.education.gov.il'].includes(new URL(expectedImage).origin),'Unexpected image host');
   result.push({cmid:Number(new URL(anchor.href).searchParams.get('id')),name:activity.querySelector('.instancename')?.textContent.trim(),section:unit.section,sectionId:unit.id,unit:unit.label,expectedImage});
  }
  d.defaultView.close();
 }
 assert.equal(new Set(result.map(t=>t.cmid)).size,result.length);assert.equal(result.length,config?.expectedWorksheets??22,'Unexpected course inventory');return result;
}
function replacement(html,target){
 const dom=new JSDOM(html,{includeNodeLocations:true,virtualConsole:new VirtualConsole()}),doc=dom.window.document;
 try{
  const images=[...doc.querySelectorAll('img[src]')],header=doc.querySelector('.word-toshba-worksheet-intro');
  const candidates=header?[...header.querySelectorAll('img[src]')]:images.filter(i=>i.src.startsWith('https://lomdot.education.gov.il/sulamot/toshba/')||i.src===target.expectedImage);
  assert.equal(candidates.length,1,`Need one explicit topic image in worksheet ${target.cmid}`);
  const image=candidates[0],source=image.getAttribute('src');
  if(source===target.expectedImage)return {before:source,after:source,changed:false,html,images:images.map(i=>i.getAttribute('src'))};
  const location=dom.nodeLocation(image).attrs.src,attribute=html.slice(location.startOffset,location.endOffset);
  assert.equal(attribute.split(source).length,2,'Replace the source value only');
  const updated=html.slice(0,location.startOffset)+attribute.replace(source,target.expectedImage)+html.slice(location.endOffset);
  const after=parse(updated);assert.equal(after.body.textContent,doc.body.textContent,'Instruction text changed');after.defaultView.close();
  return {before:source,after:target.expectedImage,changed:true,html:updated,images:images.map(i=>i.getAttribute('src'))};
 }finally{dom.window.close();}
}
async function snapshot(context,cmid){
 const edit=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`),layout=[],connections=[];
 let page=null;
 for(const e of edit.querySelectorAll('li.page,li.slot')){
  if(e.classList.contains('page')){page=e.id;layout.push({id:e.id,title:e.querySelector('h4')?.textContent.trim(),contentName:e.querySelector('span')?.textContent.trim()??''});continue;}
  const question=e.querySelector('.activityinstance a[href]'),preview=e.querySelector('a.preview[href]');assert.ok(question);
  layout.push({id:e.id,page,questionId:new URL(question.href).searchParams.get('id'),type:[...e.classList].find(c=>c.startsWith('qtype_')),name:e.querySelector('.questionname')?.textContent.trim(),mark:preview?new URL(preview.href).searchParams.get('maxmark'):null,versions:[...e.querySelectorAll('select.version-selection option')].map(o=>({value:o.value,selected:o.selected}))});
 }
 const links=[...edit.querySelectorAll('a[href]')].filter(a=>new URL(a.href).pathname==='/mod/moeworksheets/connect.php').map(a=>a.href);edit.defaultView.close();
 for(const link of [...new Set(links)]){const d=await documentAt(context,link),select=d.querySelector('select[name=contents]');assert.ok(select);connections.push({page:new URL(link).searchParams.get('page'),contentId:select.value});d.defaultView.close();}
 const list=await documentAt(context,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`),contentLinks=[...list.querySelectorAll('a[href]')].filter(a=>new URL(a.href).pathname==='/mod/moeworksheets/editcontent.php'&&new URL(a.href).searchParams.has('id')).map(a=>a.href);list.defaultView.close();
 const content=[];
 for(const link of [...new Set(contentLinks)]){
  const d=await documentAt(context,link),html=d.querySelector('textarea[name="html_editor[text]"]')?.value;assert.notEqual(html,undefined);
  content.push({id:new URL(link).searchParams.get('id'),name:d.querySelector('[name=additionalcontentname]')?.value,type:d.querySelector('[name=contenttype]:checked')?.value,html:normalize(html)});d.defaultView.close();
 }
 return JSON.parse(JSON.stringify({layout,connections,content}));
}
async function audit(context){
 assert.ok(!exists('audit-complete.json'),'Keep the immutable audit baseline');
 const worksheets=await discover(context),report=[];
 if(exists('inventory.json'))assert.deepEqual(worksheets,load('inventory.json'));else save('inventory.json',worksheets);
 for(const target of worksheets){
  const file=`before/${target.cmid}.json`;if(exists(file)){report.push(load(file));continue;}
  const form=await formFor(context,target),intro=form.querySelector(`textarea[name="${introName}"]`).value,plan=replacement(intro,target);
  const record={...target,settings:settings(form),originalIntro:intro,plannedIntro:plan.html,imageBefore:plan.before,imageAfter:plan.after,changed:plan.changed,settingsHtml:form.ownerDocument.documentElement.outerHTML};form.ownerDocument.defaultView.close();
  if(plan.changed)record.snapshot=await snapshot(context,target.cmid);
  save(file,record);report.push(record);console.log(JSON.stringify({worksheet:target.name,unit:target.unit,correctImage:!plan.changed,currentImage:plan.before.split('/').at(-1),expectedImage:plan.after.split('/').at(-1)}));
 }
 const summary={courseId,worksheets:report.length,corrections:report.filter(r=>r.changed).map(r=>({cmid:r.cmid,name:r.name,unit:r.unit,before:r.imageBefore,after:r.imageAfter})),unchanged:report.filter(r=>!r.changed).length};save('audit-complete.json',summary);console.log(JSON.stringify({audited:summary.worksheets,toCorrect:summary.corrections.length,unchanged:summary.unchanged}));
}
async function apply(context){
 const audit=load('audit-complete.json');assert.equal(audit.courseId,courseId);assert.deepEqual(await discover(context),load('inventory.json'),'Course inventory changed');
 for(const target of audit.corrections){
  const receipt=`receipts/${target.cmid}.json`;if(exists(receipt))continue;
  const before=load(`before/${target.cmid}.json`),form=await formFor(context,target),current=settings(form),expected={...before.settings,[introName]:normalize(before.plannedIntro)};
  if(JSON.stringify(current)!==JSON.stringify(expected)){
   assert.deepEqual(current,before.settings,'Concurrent settings edit; do not overwrite');
   const payload=serialize(form);payload.set(introName,before.plannedIntro);payload.delete('repaginatenow');
   for(const e of form.querySelectorAll('input[type=color]'))payload.set(e.name,e.getAttribute('value')??'');
   const action=new URL(form.action);assert.equal(action.origin,origin);assert.equal(action.pathname,'/course/modedit.php');
   const response=await context.post(action.href,{data:payload.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(response.ok()&&new URL(response.url()).origin===origin,'Settings save failed');
   const d=parse(await response.text(),response.url());assert.ok(!d.querySelector('form.mform [name=update],.alert-danger,.errorbox'),'Native form validation failed');d.defaultView.close();
  }
  form.ownerDocument.defaultView.close();const after=await formFor(context,target);assert.deepEqual(settings(after),expected,'Unexpected setting change');after.ownerDocument.defaultView.close();
  save(receipt,{cmid:target.cmid,onlyChangedField:introName,onlyChangedAttribute:'src',instructionTextPreserved:true,otherSettingsPreserved:true,imageUrl:target.after,verifiedAt:new Date().toISOString()});console.log(JSON.stringify({updated:target.name,image:target.after.split('/').at(-1)}));
 }
}
async function verify(context){
 const audit=load('audit-complete.json');assert.deepEqual(await discover(context),load('inventory.json'));
 const checked=[];
 for(const target of load('inventory.json')){
  const before=load(`before/${target.cmid}.json`),form=await formFor(context,target),actual=settings(form),expected={...before.settings,[introName]:normalize(before.plannedIntro)};
  assert.deepEqual(actual,expected,`Unplanned setting change: ${target.cmid}`);form.ownerDocument.defaultView.close();
  if(before.changed)assert.deepEqual(await snapshot(context,target.cmid),before.snapshot,`Content, question version, weight or page assignment changed: ${target.cmid}`);
  checked.push({cmid:target.cmid,name:target.name,unit:target.unit,changed:before.changed,correctImage:true,otherSettingsPreserved:true,contentAndQuestionStructureVerified:before.changed});save('verified-worksheets.json',checked);
  console.log(JSON.stringify({verified:target.name,imageCorrect:true,contentPreserved:true}));
 }
 const summary={courseId,worksheets:checked.length,corrected:audit.corrections.length,untouched:audit.unchanged,instructionTextAndMarkupPreserved:true,otherSettingsPreserved:true,questionVersionsWeightsAndOrderPreserved:true,contentPagesAndAssignmentsPreserved:true,otherModulesModified:false,verifiedAt:new Date().toISOString()};save('summary.json',summary);console.log(JSON.stringify(summary));
}
async function visual(){
 const browser=await chromium.launch({headless:true,channel:'msedge'}),report=[];
 try{
  const context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1000},locale:'he-IL'}),page=await context.newPage();
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:1000});
   for(const target of load('inventory.json')){
    await page.goto(`${origin}/mod/moeworksheets/view.php?id=${target.cmid}`,{waitUntil:'networkidle',timeout:90000});assert.equal(new URL(page.url()).origin,origin);
    const image=page.locator('#intro img').filter({visible:true});assert.equal(await image.count(),1,`Missing intro image: ${target.cmid}`);await image.scrollIntoViewIfNeeded();await image.evaluate(e=>e.decode());
    const result=await image.evaluate(e=>({src:e.src,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height,naturalWidth:e.naturalWidth,naturalHeight:e.naturalHeight,objectFit:getComputedStyle(e).objectFit}));assert.equal(result.src,target.expectedImage);assert.ok(result.naturalWidth>0&&result.naturalHeight>0&&result.width>0&&result.height>0);assert.ok(result.width<=width);
    const original=(config?.sourceImages??sourceLoad('source-image-metadata.json')).find(i=>i.url===target.expectedImage);assert.ok(original);assert.equal(result.naturalWidth,original.width);assert.equal(result.naturalHeight,original.height);
    assert.ok(Math.abs(result.width/result.height-original.width/original.height)<0.01,'Distorted topic image');
    fs.mkdirSync(path.join(root,'visual'),{recursive:true});const file=`visual/worksheet-${target.cmid}-${width}.png`;await page.screenshot({path:path.join(root,file),fullPage:true,animations:'disabled'});report.push({cmid:target.cmid,viewport:width,...result,screenshot:file});save('visual-verification.json',report);console.log(JSON.stringify({visual:target.name,viewport:width,imageLoaded:true}));
   }
  }
 }finally{await browser.close();}
 const summary=load('summary.json');summary.visualViews=report.length;summary.viewports=[1440,390];save('summary.json',summary);
}
const mode=process.argv[2];assert.ok(['audit','apply','verify','visual'].includes(mode));
if(mode==='visual')await visual();else{const context=await contextForMoodle();try{if(mode==='audit')await audit(context);else if(mode==='apply')await apply(context);else await verify(context);}finally{await context.dispose();}}
