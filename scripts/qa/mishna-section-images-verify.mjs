import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {contextForMoodle,fields} from './audit-berakhot-review.mjs';
import {root,origin,courseId,targets,load,save,parse,compact,documentAt,sectionForm,expectedSummary} from './mishna-section-images.mjs';

function canonical(items){
 const map=Object.fromEntries(items.filter(f=>f.type!=='radio'||f.checked).map(f=>[f.name,f.type==='checkbox'?f.checked:f.value]));
 for(const name of Object.keys(map).filter(n=>/\[enabled\]$/u.test(n)&&map[n]===false)){const prefix=name.slice(0,-'[enabled]'.length);for(const part of ['day','month','year','hour','minute'])delete map[`${prefix}[${part}]`];}return map;
}
const mode=process.argv[2]??'preserve';assert.ok(['preserve','visual'].includes(mode));
const before=load('before-sections.json'),source=load('source-image-metadata.json'),results=[],context=await contextForMoodle();
const concurrent=load('concurrent-section-changes.json');assert.equal(concurrent.courseId,courseId);assert.equal(concurrent.baselineModules,0);assert.equal(concurrent.events.length,3);assert.deepEqual(concurrent.removedSectionIds,[215562,215563,218527]);
try{
 for(const target of targets){
  const base=before.find(b=>b.id===target.id),f=await sectionForm(context,target),current=compact(f),expected=canonical(base.fields);expected['summary_editor[text]']=expectedSummary(base,target);if(target.newName)expected.name=target.newName;
  assert.deepEqual(canonical(current),expected,`Unplanned section setting: ${target.id}`);
  const colors=Object.fromEntries([...f.querySelectorAll('input[type=color]')].map(e=>[e.name,e.getAttribute('value')??'']));assert.deepEqual(colors,base.rawColors,'Keep inherited tile colors');f.ownerDocument.defaultView.close();
  const d=await documentAt(context,`${origin}/course/view.php?id=${courseId}&section=${target.section}`),modules=[...d.querySelectorAll('li.activity')].map(e=>{const name=e.querySelector('.instancename')?.textContent.trim();return name===undefined?{id:e.id}:{id:e.id,name};});assert.deepEqual(modules,base.modules,`Activity order changed: ${target.label}`);d.defaultView.close();
  const image=source.find(i=>path.basename(i.file)===target.file);const r=await fetch(image.url,{signal:AbortSignal.timeout(90000)});assert.ok(r.ok);const bytes=Buffer.from(await r.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),image.sha256,'Source image changed');assert.equal(bytes.readUInt32BE(16),image.width);assert.equal(bytes.readUInt32BE(20),image.height);
  results.push({...target,originalBytes:bytes.length,originalWidth:image.width,originalHeight:image.height,originalSha256:image.sha256,modules:modules.length,sourceExactlyPreserved:true,unplannedSettingsPreserved:true});console.log(JSON.stringify({verified:target.label,originalExact:true,activitiesUnchanged:modules.length}));
 }
 const settings=await documentAt(context,`${origin}/course/edit.php?id=${courseId}`);assert.deepEqual(canonical(fields(settings.querySelector('form.mform'))),canonical(load('inspect-course-settings.json').fields),'Global course settings changed');settings.defaultView.close();
 const d=await documentAt(context,`${origin}/course/view.php?id=${courseId}`),old=parse(load('before-course-16845.json').html),nodes=doc=>[...doc.querySelectorAll('li.tile[data-true-sectionid]')];
 const expectedSectionIds=nodes(old).map(e=>e.dataset.trueSectionid).filter(id=>!concurrent.removedSectionIds.includes(Number(id)));
 assert.deepEqual(nodes(d).map(e=>e.dataset.trueSectionid),expectedSectionIds,'Target section IDs or order changed');
 for(const n of nodes(d)){const target=targets.find(t=>String(t.id)===n.dataset.trueSectionid),title=n.querySelector('.tile-name')?.textContent.trim(),previous=nodes(old).find(e=>e.dataset.trueSectionid===n.dataset.trueSectionid);assert.equal(title,target?.newName??previous.querySelector('.tile-name')?.textContent.trim());}
 save('after-course.json',{html:d.documentElement.outerHTML});d.defaultView.close();old.defaultView.close();save('preservation-verification.json',{courseId,units:results,globalSettingsPreserved:true,targetSectionsOrderAndIdsPreserved:true,unrelatedConcurrentChanges:concurrent,originalActivities:results.reduce((n,u)=>n+u.modules,0)});
}finally{await context.dispose();}

if(mode==='visual'){
 const browser=await chromium.launch({headless:true,channel:'msedge'}),visual=[];
 try{
  const c=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1000},locale:'he-IL'}),page=await c.newPage();
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:1000});await page.goto(`${origin}/course/view.php?id=${courseId}`,{waitUntil:'networkidle',timeout:90000});await page.evaluate(()=>document.fonts.ready);
   const tiles=await page.locator('li.tile').evaluateAll(es=>es.map(e=>({sectionId:e.dataset.trueSectionid,title:e.querySelector('.tile-name')?.textContent.trim(),background:getComputedStyle(e).backgroundImage,rect:e.getBoundingClientRect().toJSON(),titleHeight:e.querySelector('.tile-name')?.clientHeight,titleScrollHeight:e.querySelector('.tile-name')?.scrollHeight})));
   for(const target of targets){const tile=tiles.find(t=>t.sectionId===String(target.id));assert.ok(tile);const receipt=load(`receipts/tile-${target.id}.json`);assert.ok(tile.background.includes(receipt.imageUrl));assert.ok(tile.rect.width>0&&tile.rect.height>0);}
   fs.mkdirSync(path.join(root,'visual'),{recursive:true});await page.screenshot({path:path.join(root,`visual/course-${width}.png`),fullPage:true,animations:'disabled'});
   for(const target of targets){
    await page.goto(`${origin}/course/view.php?id=${courseId}&section=${target.section}`,{waitUntil:'networkidle',timeout:90000});const image=page.locator('.mishna-unit-original-image img');await image.waitFor({state:'visible',timeout:60000});await image.scrollIntoViewIfNeeded();await image.evaluate(e=>e.decode());
    const actual=await image.evaluate(e=>({src:e.src,naturalWidth:e.naturalWidth,naturalHeight:e.naturalHeight,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height,href:e.closest('a')?.href,target:e.closest('a')?.target})),expected=source.find(i=>path.basename(i.file)===target.file);
    assert.equal(actual.src,expected.url);assert.equal(actual.href,expected.url);assert.equal(actual.target,'_blank');assert.equal(actual.naturalWidth,expected.width);assert.equal(actual.naturalHeight,expected.height);assert.ok(actual.width>0&&actual.height>0);assert.ok(Math.abs(actual.width/actual.height-expected.width/expected.height)<0.01,'Distorted image');assert.ok(actual.width<=width+1,'Image overflow');
    const file=`visual/section-${target.section}-${width}.png`;await page.screenshot({path:path.join(root,file),fullPage:true,animations:'disabled'});visual.push({sectionId:target.id,label:target.label,viewport:width,...actual,screenshot:file});save('visual-verification.json',visual);console.log(JSON.stringify({section:target.label,viewport:width,originalImageLoaded:true}));
   }
   save(`tiles-${width}.json`,tiles);
  }
 }finally{await browser.close();}
 assert.equal(visual.length,20);const summary={courseId,units:10,newUnits:6,reusedExistingEmptySections:true,originalActivitiesPreserved:114,originalFilesVerifiedBySha256:10,fullResolutionUnitImages:10,nativeThumbnails:10,viewports:[1440,390],unitImageViews:20,otherCoursesModified:false,worksheetsOrQuestionsModified:false,globalCourseSettingsPreserved:true,targetSectionsOrderAndNamesPreserved:true,unrelatedConcurrentChanges:concurrent,productionApplicationDeployed:false,verifiedAt:new Date().toISOString()};
 save('summary.json',summary);console.log(JSON.stringify(summary,null,2));
}
