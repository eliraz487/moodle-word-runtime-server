import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {root,read,save} from './israel-all-prepare.mjs';
import {contextForMoodle,fields,serialize} from './audit-berakhot-review.mjs';
import {doc,canonical,value} from './mishna-cross-unit-review.mjs';
import {section,origin,postNative,service} from './israel-all-publish.mjs';

export function jsonAt(s,start){while(/\s/u.test(s[start]))start++;assert.equal(s[start],'{');let depth=0,quoted=false,escaped=false;for(let i=start;i<s.length;i++){const ch=s[i];if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;}else if(ch==='"')quoted=true;else if(ch==='{')depth++;else if(ch==='}'&&!--depth)return JSON.parse(s.slice(start,i+1));}throw Error('Unterminated native editor JSON');}
async function images(c,n){
 const ledger=read(`live/lesson-${n}.ledger.json`);assert.equal(ledger.status,'verified');assert.ok(!read('before/section.json').items.some(m=>Number(m.cmid)===Number(ledger.cmid)));
 const list=await service().listContentPages({worksheetUrl:ledger.url}),receipts=[];
 for(const content of list.contentPages){
  const url=`${origin}/mod/moeworksheets/editcontent.php?cmid=${ledger.cmid}&id=${content.contentId}`,response=await c.get(url),body=await response.text(),d=new JSDOM(body,{url:response.url()}).window.document,f=d.querySelector('[name="html_editor[text]"]').form,before=fields(f),h=new JSDOM(value(before,'html_editor[text]')).window.document,targets=[...h.images].filter(i=>i.src.startsWith('data:image/'));
  if(!targets.length){h.defaultView.close();d.defaultView.close();continue;}
  const receipt=`live/images-${n}-${content.contentId}.json`;assert.ok(!fs.existsSync(path.join(root,receipt)),'Do not repeat a partially recorded upload');
  const start=body.indexOf('options: ',body.indexOf('Tiny.setupForElementId('));assert.ok(start>=0);const config=jsonAt(body,start+'options: '.length).filepicker.image,repo=Object.entries(config.repositories).find(([,r])=>r.type==='upload')?.[0],itemId=f.querySelector('[name="html_editor[itemid]"]').value,sesskey=f.querySelector('[name=sesskey]').value;assert.ok(repo);assert.equal(String(config.itemid),itemId);save(receipt,{status:'planned',before,count:targets.length});
  const uploads=[];
  for(const img of targets){
   const match=img.src.match(/^data:(image\/[^;]+);base64,(.+)$/su);assert.ok(match);const bytes=Buffer.from(match[2],'base64'),sha256=createHash('sha256').update(bytes).digest('hex'),ext=match[1]==='image/jpeg'?'jpg':match[1].split('/')[1],filename=`israel-${sha256.slice(0,24)}.${ext}`;
   const upload=await c.post(`${origin}/repository/repository_ajax.php?action=upload`,{multipart:{repo_upload_file:{name:filename,mimeType:match[1],buffer:bytes},title:filename,author:config.author,license:config.defaultlicense,itemid:itemId,repo_id:repo,p:'',page:'',env:config.env,sesskey,client_id:config.client_id,maxbytes:String(config.maxbytes),areamaxbytes:String(config.areamaxbytes),ctx_id:String(config.context.id),savepath:'/'},timeout:120000});assert.ok(upload.ok());const result=await upload.json();assert.ok(!result.error&&!result.warning,'Native media upload rejected');assert.equal(String(result.id),itemId);assert.ok(result.url&&new URL(result.url).origin===origin);const check=await c.get(result.url);assert.ok(check.ok());assert.equal(createHash('sha256').update(await check.body()).digest('hex'),sha256,'Source image bytes changed');img.src=result.url;uploads.push({sha256,bytes:bytes.length,filename});
  }
  const next=h.body.innerHTML,data=serialize(f);data.set('html_editor[text]',next);const saved=await postNative(c,f,data);saved.defaultView.close();const afterDoc=await doc(c,url),after=fields(afterDoc.querySelector('[name="html_editor[text]"]').form);const stable=ff=>canonical(ff.filter(v=>!v.name.startsWith('html_editor[')));assert.deepEqual(stable(after),stable(before));const afterHtml=new JSDOM(value(after,'html_editor[text]')).window.document;assert.equal(afterHtml.body.textContent,h.body.textContent);assert.ok([...afterHtml.images].every(i=>!i.src.startsWith('data:')));save(receipt,{status:'verified',before,uploads,contentId:content.contentId});receipts.push({contentId:content.contentId,images:uploads.length});console.log(JSON.stringify({lesson:n,content:content.contentId,images:uploads.length,bytesPreserved:true}));afterHtml.defaultView.close();afterDoc.defaultView.close();h.defaultView.close();d.defaultView.close();
 }
 save(`live/lesson-${n}.images.json`,receipts);
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle();try{for(const n of [3,4,5,6]){if(process.env.ISRAEL_ONLY_LESSON&&n!==Number(process.env.ISRAEL_ONLY_LESSON))continue;await images(c,n);}}finally{await c.dispose();}}
