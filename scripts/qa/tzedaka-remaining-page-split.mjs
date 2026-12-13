import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {contextForMoodle,fields,serialize} from './audit-berakhot-review.mjs';
import {doc,origin,slots,value,canonical,digest,parse} from './mishna-cross-unit-review.mjs';
import {documentFor,textOf,resourceSignature} from './mishna-cross-unit-format.mjs';
import {root,read,save,editing} from './tzedaka-remaining-deck.mjs';
const cmid=1847745;
const sourceId='72237';
const name='דברי הרב שמואל ואזנר על איסור העתקה במבחנים';
export function splitContent(html){
 const d=documentFor(html),source=d.querySelector('.word-toshba-late-commentary'),video=d.querySelector('.word-toshba-video'),title=d.querySelector('.word-toshba-segment-title');
 assert.ok(source&&video&&title);assert.match(source.textContent,/נלמד את דבריו של הרב שמואל/u);assert.ok(!source.querySelector('img,video,audio,iframe,source'),'Text-only split avoids draft-file migration');
 const sourceHtml=source.outerHTML,sourceText=textOf(sourceHtml),newHtml=title.outerHTML+sourceHtml;source.remove();const videoHtml=d.body.innerHTML;
 assert.equal(textOf(newHtml).endsWith(sourceText),true);assert.equal(textOf(videoHtml).includes(sourceText),false);assert.deepEqual(resourceSignature(videoHtml),resourceSignature(html));
 d.defaultView.close();return{videoHtml,newHtml,sourceText};
}
async function post(c,form,values){const data=serialize(form);for(const [n,v]of Object.entries(values))data.set(n,v);const r=await c.post(form.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:90000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);const d=parse(await r.text(),r.url());assert.ok(!d.querySelector('form.mform,.alert-danger,.errorbox'),'Native content validation failed');d.defaultView.close();}
async function content(c,id){const d=await doc(c,`${origin}/mod/moeworksheets/editcontent.php?cmid=${cmid}&id=${id}`),f=d.querySelector('[name="html_editor[text]"]')?.form;assert.ok(f);return{d,f,fields:fields(f)};}
async function connect(c,page,id){const url=`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${page}`,d=await doc(c,url),form=d.querySelector('[name=contents]')?.form;assert.ok(form);if(form.querySelector('[name=contents]').value!==id)await post(c,form,{contents:id});d.defaultView.close();const after=await doc(c,url);assert.equal(after.querySelector('[name=contents]').value,id);after.defaultView.close();}
export async function verifySplit(c,state){
 const before=read(`before/module-${cmid}.json`),d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`),current=slots(d);d.defaultView.close();const splitIndex=before.slots.findIndex(q=>q.slot==='slot-190676');assert.ok(splitIndex>0);
 const expected=before.slots.map((q,i)=>({slot:q.slot,type:q.type,maxmark:q.maxmark,page:i>=splitIndex?q.page+1:q.page}));
 assert.deepEqual(current.map(({slot,type,maxmark,page})=>({slot,type,maxmark,page})),expected);
 const left=await content(c,sourceId),right=await content(c,state.contentId);assert.equal(value(left.fields,'html_editor[text]'),state.videoHtml);assert.equal(value(right.fields,'html_editor[text]'),state.newHtml);left.d.defaultView.close();right.d.defaultView.close();
 const wanted=before.connections.map(p=>({...p,page:p.page>=8?p.page+1:p.page}));wanted.push({page:8,contentId:state.contentId});
 for(const p of wanted){const d=await doc(c,`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${p.page}`);assert.equal(d.querySelector('[name=contents]').value,p.contentId);d.defaultView.close();}
 save('page-split-verification.json',{cmid,pagesBefore:Math.max(...before.slots.map(q=>q.page)),pagesAfter:Math.max(...current.map(q=>q.page)),questions:current.length,videoPage:7,sourcePage:8,finalTaskPage:9,allMarksAndSlotsPreserved:true,allConnectionsVerified:true,studentAttemptsDeleted:0,verifiedAt:new Date().toISOString()});
}
async function apply(c){
 assert.equal(read('verification.json').length,6,'Verify field-only changes before structural changes');assert.ok(read('protection-verification.json').approvedBerakhotUnchanged);
 const report=await doc(c,`${origin}/mod/moeworksheets/report.php?id=${cmid}&mode=overview`);assert.match(report.querySelector('#region-main').textContent,/ניסיונות מענה:\s*0/u,'Existing attempts require a separate migration policy');report.defaultView.close();
 let state=fs.existsSync(path.join(root,'page-split-state.json'))?read('page-split-state.json'):null;
 if(!state){const old=await content(c,sourceId);state={...splitContent(value(old.fields,'html_editor[text]')),beforeFields:old.fields,beforeHash:digest(canonical(old.fields)),createdAt:new Date().toISOString()};old.d.defaultView.close();save('page-split-state.json',state);}
 if(!state.contentId){
  const list=await doc(c,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`),rows=[...list.querySelectorAll('.content a[href*="editcontent.php"][href*="id="]')],candidate=rows.filter(a=>a.closest('.content')?.textContent.includes(name));
  assert.equal(candidate.length,0,'Possible partially created content: inspect before retrying');const add=list.querySelector('a[href*="editcontent.php"][href*="action=edit"]');assert.ok(add);const url=add.href,beforeIds=rows.map(a=>new URL(a.href).searchParams.get('id'));list.defaultView.close();
  const d=await doc(c,url),form=d.querySelector('[name="html_editor[text]"]')?.form;assert.ok(form);save('page-split-new-form.json',fields(form));await post(c,form,{additionalcontentname:name,'html_editor[text]':state.newHtml});d.defaultView.close();
  const after=await doc(c,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`),ids=[...new Set([...after.querySelectorAll('.content a[href*="editcontent.php"][href*="id="]')].map(a=>new URL(a.href).searchParams.get('id')))].filter(id=>!beforeIds.includes(id));assert.equal(ids.length,1);state.contentId=ids[0];save('page-split-state.json',state);after.defaultView.close();
 }
 if(!state.breakAdded){
  const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`),current=slots(d),before=read(`before/module-${cmid}.json`).slots;
  assert.deepEqual(current.map(({slot,page})=>({slot,page})),before.map(({slot,page})=>({slot,page})),'Pagination changed since baseline');const a=d.querySelector('#slot-205023 a[href*="repaginate.php"]');assert.ok(a&&a.title==='הוספת מעבר עמוד');const url=a.href;assert.equal(new URL(url).origin,origin);d.defaultView.close();const r=await c.get(url);assert.ok(r.ok()&&new URL(r.url()).origin===origin);state.breakAdded=true;save('page-split-state.json',state);
 }
 const old=await content(c,sourceId);if(value(old.fields,'html_editor[text]')!==state.videoHtml){assert.equal(digest(canonical(old.fields)),state.beforeHash,'Preserve concurrent edits to source content');await post(c,old.f,{'html_editor[text]':state.videoHtml});}old.d.defaultView.close();
 const before=read(`before/module-${cmid}.json`);for(const p of before.connections)await connect(c,p.page>=8?p.page+1:p.page,p.contentId);await connect(c,8,state.contentId);
 await verifySplit(c,state);state.complete=true;save('page-split-state.json',state);console.log(JSON.stringify(read('page-split-verification.json')));
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))try{assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle();let was;try{was=await editing(c,true);await apply(c);}finally{if(was!==undefined)await editing(c,was);await c.dispose();}}catch(e){console.error(JSON.stringify({error:e.name,message:e.message.split('\n')[0]}));process.exitCode=1;}
