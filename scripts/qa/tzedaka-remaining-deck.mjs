import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {contextForMoodle,fields,serialize,readForm} from './audit-berakhot-review.mjs';
import {catalog,doc,slots,snapshot,origin,value,canonical,digest,parse} from './mishna-cross-unit-review.mjs';
import {documentFor,textOf,resourceSignature} from './mishna-cross-unit-format.mjs';

export const root=path.resolve(process.env.TZEDAKA_REMAINING_OUTPUT??'output/qa/live/tzedaka-remaining-deck-2026-11-08');
process.env.MISHNA_DETAIL_OUTPUT=root;
const {apply:applyFields,semantic,expected,oneAttempt}=await import('./mishna-detailed-review.mjs');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save=(name,data)=>{const p=path.join(root,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(data,null,2));};
const exists=name=>fs.existsSync(path.join(root,name));
const cmids=[1847723,1847726,1847730,1847736,1847741,1847745];
export function finalSourceDetails(html,{cmid,slot,contentId,field}){
 const palette=cmid===1847723&&slot==='slot-190503'&&field==='questiontext[text]';
 const verse=cmid===1847741&&contentId==='72220'&&field==='html_editor[text]';
 if(!palette&&!verse)return{html,reasons:[]};const d=documentFor(html),reasons=[];
 try{
  if(palette){const instruction=d.querySelector('.word-moemarker-instruction');assert.ok(instruction);const source=d.querySelector('.word-moemarker-source')?.outerHTML;const walker=d.createTreeWalker(instruction,4);let n,changed=false;while(n=walker.nextNode()){const next=n.data.replace('סמנו בצבע סגול שני דברים','סמנו בצבע כתום שני דברים');if(next!==n.data){n.data=next;changed=true;}}if(changed){assert.equal(d.querySelector('.word-moemarker-source')?.outerHTML,source);reasons.push('slide-5-use-existing-orange-marker-palette');}}
  if(verse){const walker=d.createTreeWalker(d.body,4);let n,changed=false;while(n=walker.nextNode()){if(n.parentElement.closest('script,style'))continue;const next=n.data.replaceAll('מֵאֱלֹקיךָ','מֵאֱלֹקֶיךָ').replaceAll('אֱלֹקיכֶם','אֱלֹקֵיכֶם').replaceAll("כי אני ה' א-להיכם","כִּי אֲנִי ה' אֱ-לֹהֵיכֶם");if(next!==n.data){n.data=next;changed=true;}}if(changed){const consonants=s=>textOf(s).normalize('NFD').replace(/[^א-ת]/gu,'');assert.equal(consonants(d.body.innerHTML),consonants(html));reasons.push('complete-visible-leviticus-quote-keep-divine-name-spelling');}}
  if(!reasons.length)return{html,reasons};assert.deepEqual(resourceSignature(d.body.innerHTML),resourceSignature(html));return{html:d.body.innerHTML,reasons};
 }finally{d.defaultView.close();}
}
export async function editing(c,on){
 const d=await doc(c,`${origin}/course/view.php?id=16845`),was=d.body.classList.contains('editing');
 if(was!==on){const f=d.querySelector('form[action$="/editmode.php"]');assert.ok(f);const data=serialize(f);data.delete('submitbutton');if(on)data.set('setmode','on');else data.delete('setmode');const r=await c.post(f.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'}});assert.ok(r.ok()&&new URL(r.url()).origin===origin);}
 d.defaultView.close();return was;
}
async function audit(c){
 const current=await catalog(c);if(exists('catalog.json'))assert.deepEqual(current,read('catalog.json'));else save('catalog.json',current);
 const approved=current.find(s=>s.id==='215554');assert.ok(approved);const protectedData=JSON.parse(fs.readFileSync('output/qa/live/mishna-recording-editor-2026-11-08/protected.json','utf8'));
 assert.deepEqual(approved.modules.map(m=>m.cmid),protectedData.cmids);save('protected.json',protectedData);
 for(const m of approved.modules.filter(m=>['moeworksheets','quiz'].includes(m.type))){const file=`protected/module-${m.cmid}.json`;if(exists(file))continue;const d=await doc(c,`${origin}/mod/${m.type}/edit.php?cmid=${m.cmid}`);save(file,slots(d));d.defaultView.close();}
 const section=current.find(s=>s.id==='218525');assert.ok(section&&/צדקה/u.test(section.title));
 for(const cmid of cmids){const file=`before/module-${cmid}.json`;if(!exists(file)){const module=section.modules.find(m=>m.cmid===cmid);assert.ok(module?.type==='moeworksheets');save(file,await snapshot(c,module,section));}const m=read(file);console.log(JSON.stringify({audited:cmid,questions:m.questions.length,contents:m.content.length,pages:m.connections.length}));if(global.gc)global.gc();}
}
async function plan(){
 const helpers=await Promise.all(['12','34','56'].map(n=>import(`./tzedaka-remaining-lessons${n}.mjs`))),protection=read('protected.json'),patches=[];
 for(const cmid of cmids){const m=read(`before/module-${cmid}.json`);assert.ok(!protection.cmids.includes(cmid));
  const applyHtml=(html,context)=>{const reasons=[];for(const helper of [...helpers,{transform:finalSourceDetails}]){const result=helper.transform(html,context);html=result.html;reasons.push(...result.reasons);}return{html,reasons:[...new Set(reasons)]};};
  for(const q of m.questions){assert.ok(q.entryId&&!protection.entryIds.includes(q.entryId));const values={},reasons=[];
   for(const field of q.fields.filter(f=>/^(questiontext|subquestions\[\d+\])\[text\]$/u.test(f.name)&&f.value)){const next=applyHtml(field.value,{cmid,slot:q.slot,field:field.name});if(next.html!==field.value){values[field.name]=next.html;reasons.push(...next.reasons);}}
   if(cmid===1847741&&q.slot==='slot-190637'){Object.assign(values,oneAttempt(q.fields));if(Object.keys(oneAttempt(q.fields)).length)reasons.push('slide-56-single-answer-attempt');}
   if(Object.keys(values).length)patches.push({kind:'question',cmid,moduleType:m.type,slot:q.slot,qid:q.qid,entryId:q.entryId,url:q.url,beforeHash:digest(canonical(q.fields)),values,reasons:[...new Set(reasons)]});
  }
  const connected=new Set(m.connections.map(c=>c.contentId));
  for(const p of m.content.filter(p=>connected.has(p.id))){const field='html_editor[text]',before=value(p.fields,field),next=applyHtml(before,{cmid,contentId:p.id,field});if(next.html!==before)patches.push({kind:'content',cmid,moduleType:m.type,id:p.id,url:p.url,beforeHash:digest(canonical(p.fields)),values:{[field]:next.html},reasons:next.reasons});}
 }
 if(exists('field-receipts.json'))assert.deepEqual(patches,read('field-plan.json'),'Never replace an applied plan');else save('field-plan.json',patches);
 console.log(JSON.stringify({patches:patches.length,questions:patches.filter(p=>p.kind==='question').length,content:patches.filter(p=>p.kind==='content').length,details:patches.map(p=>({cmid:p.cmid,slot:p.slot,id:p.id,reasons:p.reasons,fields:Object.keys(p.values)}))}));
}
async function verify(c){
 assert.deepEqual(await catalog(c),read('catalog.json'),'Course modules/order changed');const ledger=read('field-receipts.json'),result=[];
 for(const cmid of cmids){const m=read(`before/module-${cmid}.json`),d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`),now=slots(d);d.defaultView.close();
  assert.deepEqual(now.map(({qid,url,previewUrl,...rest})=>rest),m.slots.map(({qid,url,previewUrl,...rest})=>rest),'Question structure must remain identical before the separate page-split stage');
  for(const q of m.questions){const current=now.find(x=>x.slot===q.slot),patch=ledger.find(p=>p.kind==='question'&&p.cmid===cmid&&p.slot===q.slot);if(!patch){assert.equal(current.qid,q.qid);continue;}const f=await readForm(c,current.url),ff=fields(f);assert.deepEqual(semantic(ff),expected(q.fields,patch.values));save(`after/${cmid}-${q.slot}.json`,{...current,entryId:q.entryId,fields:ff});f.ownerDocument.defaultView.close();}
  for(const p of m.content){const d=await doc(c,p.url),f=d.querySelector('[name="html_editor[text]"]')?.form;assert.ok(f);const ff=fields(f),patch=ledger.find(x=>x.kind==='content'&&x.cmid===cmid&&x.id===p.id);assert.deepEqual(semantic(ff),expected(p.fields,patch?.values??{}));save(`after/content-${p.id}.json`,{...p,fields:ff});d.defaultView.close();}
  for(const connection of m.connections){const d=await doc(c,`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${connection.page}`);assert.equal(d.querySelector('[name=contents]')?.value,connection.contentId);d.defaultView.close();}
  result.push({cmid,questions:m.questions.length,content:m.content.length,pages:m.connections.length,updated:ledger.filter(p=>p.cmid===cmid).length,verified:true});save('verification.json',result);console.log(JSON.stringify(result.at(-1)));if(global.gc)global.gc();
 }
 for(const m of read('catalog.json').find(s=>s.id==='215554').modules.filter(m=>['moeworksheets','quiz'].includes(m.type))){const d=await doc(c,`${origin}/mod/${m.type}/edit.php?cmid=${m.cmid}`);assert.deepEqual(slots(d),read(`protected/module-${m.cmid}.json`));d.defaultView.close();}
 save('protection-verification.json',{approvedBerakhotUnchanged:true,questionsNotReplaced:true,gradesPreserved:true,courseOrderPreserved:true,verifiedAt:new Date().toISOString()});
}
async function main(){const mode=process.argv[2];if(mode==='plan')return plan();assert.ok(['audit','apply','verify'].includes(mode));if(mode==='apply')assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle();let was;try{was=await editing(c,true);if(mode==='audit')await audit(c);else if(mode==='apply')await applyFields(c);else await verify(c);}finally{if(was!==undefined)await editing(c,was);await c.dispose();}}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))try{await main();}catch(e){console.error(JSON.stringify({error:e.name,message:e.message.split('\n')[0]}));process.exitCode=1;}
