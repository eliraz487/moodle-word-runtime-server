import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {root,origin,courseId,targets,save,parse} from './mishna-section-images.mjs';

const browser=await chromium.launch({headless:true,channel:'msedge'});
try{
 const context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1280,height:1000},locale:'he-IL'}),page=await context.newPage();
 for(const target of targets){
  const receipt=`receipts/tile-${target.id}.json`;if(fs.existsSync(path.join(root,receipt)))continue;
  console.log(JSON.stringify({uploading:target.label}));
  try{
  const file=path.join(root,'thumbnails',target.file),name=`unit-${target.id}-${target.file}`,editor=`${origin}/course/format/moetiles/editor/editimage.php?sectionid=${target.id}`;
  await page.goto(editor,{waitUntil:'networkidle',timeout:90000});assert.equal(new URL(page.url()).origin,origin);
  assert.equal(await page.locator('input[name=contextid]').inputValue(),'2241822');assert.equal(await page.locator('input[name=sectionid]').inputValue(),String(target.id));
  const existingImage=page.locator('.existingtilephoto');const existing=await existingImage.count()?await existingImage.getAttribute('src'):null;
  const alreadyUploaded=existing?.includes(`unit-${target.id}-${target.file.replace(/\.png$/u,'')}`);
  if(!alreadyUploaded){
   await page.locator('.fp-btn-choose').click();await page.getByText('העלאת קובץ',{exact:true}).first().click();
   await page.waitForLoadState('networkidle');
   await page.locator('input[type=file][name=repo_upload_file]').waitFor({state:'visible'});
   // The legacy picker can rebuild its form between async UI actions; select and submit atomically.
   await page.evaluate(({name,base64})=>{
    const input=document.querySelector('input[type=file][name=repo_upload_file]'),title=document.querySelector('.fp-upload-form input[name=title]');
    const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],name,{type:'image/png'}));input.files=transfer.files;title.value=name;
    if(input.files.length!==1||!input.value)throw Error('Native upload selection failed');
    document.querySelector('.fp-upload-btn').click();
   },{name,base64:fs.readFileSync(file).toString('base64')});
   await page.waitForFunction(filename=>[...document.querySelectorAll('.filepicker-filename')].some(e=>e.textContent.includes(filename)),name,{timeout:20000});
   await page.locator('#id_submitbutton').click();await page.waitForLoadState('networkidle');assert.equal(new URL(page.url()).origin,origin);
   assert.equal(await page.locator('.alert-danger,.errorbox').count(),0,'Native image upload failed');
  }
  const response=await context.request.get(editor,{timeout:60000});assert.ok(response.ok()&&new URL(response.url()).origin===origin);const d=parse(await response.text(),response.url());
  const imageUrl=d.querySelector('.existingtilephoto')?.src;assert.ok(imageUrl?.includes(`unit-${target.id}-`),'Wrong section thumbnail after upload');d.defaultView.close();
  const image=await context.request.get(imageUrl,{timeout:60000});assert.ok(image.ok());const bytes=await image.body();assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a');
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);assert.equal(width,360);assert.equal(height,244);
  save(receipt,{courseId,section:target.section,sectionId:target.id,label:target.label,imageUrl,sourceFile:target.file,width,height,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),nativeThumbnail:true,verified:true});
  console.log(JSON.stringify({section:target.label,thumbnailSaved:true,width,height}));
  }catch(error){
   save(`upload-failure-${target.id}.json`,{sectionId:target.id,url:page.url(),text:await page.locator('body').innerText()});
   await page.screenshot({path:path.join(root,`upload-failure-${target.id}.png`),fullPage:true});
   throw error;
  }
 }
}finally{await browser.close();}
