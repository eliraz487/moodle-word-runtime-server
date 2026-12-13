import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {catalog,doc,parse,slots,origin,value,canonical,digest} from './mishna-cross-unit-review.mjs';
import {textOf} from './mishna-cross-unit-format.mjs';

export const root=path.resolve(process.env.MISHNA_RECORDING_OUTPUT??'output/qa/live/mishna-recording-editor-2026-11-08');
process.env.MISHNA_DETAIL_OUTPUT=root;
const {apply:applyFields,semantic,expected}=await import('./mishna-detailed-review.mjs');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save=(name,data)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data,null,2));};
const exists=name=>fs.existsSync(path.join(root,name));
export const recordingText=text=>/(?:הקליטו|הקליטי|הקליט\/י|(?:נא|עליכם|עליכן|יש)\s+להקליט|צלמ[וי]\s+(?:את\s+עצמ(?:כם|כן|ך)|סרטון))/u.test(text)||/^(?:\d+[.)]\s*)?(?:משימת\s+)?הקלטת\s+ויד(?:או|יאו)(?:\s|:|$)/u.test(text);
export const isRecording=q=>/^qtype_essay(?:autograde)?$/u.test(q.type)&&recordingText(textOf(value(q.fields,'questiontext[text]')));
export function settings(q){
 const next={responseformat:'editorfilepicker',responserequired:'1',attachments:'0',attachmentsrequired:'0',minwordenabled:false,minwordlimit:'0',maxwordenabled:false,maxwordlimit:'0',enableautograde:'0',itemtype:'0',itemcount:'0'};
 return Object.fromEntries(Object.entries(next).filter(([n])=>q.fields.some(f=>f.name===n)));
}
async function editing(c,on){
 const d=await doc(c,`${origin}/course/view.php?id=16845`),was=d.body.classList.contains('editing');
 if(was!==on){const f=d.querySelector('form[action$="/editmode.php"]');assert.ok(f);const data=serialize(f);data.delete('submitbutton');if(on)data.set('setmode','on');else data.delete('setmode');const r=await c.post(f.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'}});assert.ok(r.ok()&&new URL(r.url()).origin===origin);}
 d.defaultView.close();return was;
}
async function bank(c,cmid){
 const d=await doc(c,`${origin}/question/edit.php?cmid=${cmid}&qperpage=1000`),rows=[...d.querySelectorAll('input[type=checkbox]')].filter(e=>/^q\d+$/u.test(e.name)).map(e=>{const history=e.closest('tr').querySelector('a[href*="/history/history.php"]')?.href;return{qid:e.name.slice(1),entryId:history?new URL(history).searchParams.get('entryid'):null};});d.defaultView.close();return rows;
}
async function bounded(items,fn){let cursor=0,failure;const result=[];await Promise.all(Array.from({length:Math.min(3,items.length)},async()=>{while(!failure&&cursor<items.length){const i=cursor++;try{result[i]=await fn(items[i]);}catch(e){failure??=e;}}}));if(failure)throw failure;return result;}
export async function audit(c){
 const sections=await catalog(c);if(exists('catalog.json'))assert.deepEqual(sections,read('catalog.json'),'Course changed during the audit');else save('catalog.json',sections);
 const approved=sections.find(s=>s.id==='215554'),protection={cmids:approved.modules.map(m=>m.cmid),qids:[],entryIds:[],contentIds:[]};
 for(const m of approved.modules.filter(m=>['moeworksheets','quiz'].includes(m.type))){const d=await doc(c,`${origin}/mod/${m.type}/edit.php?cmid=${m.cmid}`),qs=slots(d);protection.qids.push(...qs.map(q=>q.qid));d.defaultView.close();const rows=await bank(c,m.cmid);protection.entryIds.push(...rows.map(q=>q.entryId).filter(Boolean));save(`protected/module-${m.cmid}.json`,qs);}
 save('protected.json',protection);const result=[];
 for(const section of sections.filter(s=>s.number>0&&s.id!==approved.id))for(const module of section.modules.filter(m=>m.type==='moeworksheets')){
  const file=`before/module-${module.cmid}.json`;let m=exists(file)?read(file):null;
  if(!m){const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${module.cmid}`),list=slots(d);d.defaultView.close();const rows=await bank(c,module.cmid);
   m={...module,sectionId:section.id,unit:section.title,slots:list,questions:await bounded(list.filter(q=>/^qtype_essay(?:autograde)?$/u.test(q.type)),async q=>{const f=await readForm(c,q.url),data={...q,entryId:rows.find(r=>r.qid===q.qid)?.entryId??null,fields:fields(f)};f.ownerDocument.defaultView.close();return data;})};save(file,m);
  }
  result.push({cmid:m.cmid,unit:m.unit,type:m.type,open:m.questions.length,recordings:m.questions.filter(isRecording).length,questions:m.slots.length});save('audit.json',result);console.log(JSON.stringify(result.at(-1)));if(global.gc)global.gc();
 }
}
export function plan(){
 const protection=read('protected.json'),patches=[];
 for(const item of read('audit.json')){const m=read(`before/module-${item.cmid}.json`);for(const q of m.questions.filter(isRecording)){
  assert.ok(!protection.cmids.includes(m.cmid)&&q.entryId&&!protection.entryIds.includes(q.entryId)&&!protection.qids.includes(q.qid),'Protected bank entry must never change');
  const next=settings(q),values=Object.fromEntries(Object.entries(next).filter(([n,v])=>{const f=q.fields.find(f=>f.name===n);return(f.checked??f.value)!==v;}));
  if(Object.keys(values).length)patches.push({kind:'question',cmid:m.cmid,moduleType:'moeworksheets',slot:q.slot,qid:q.qid,entryId:q.entryId,url:q.url,beforeHash:digest(canonical(q.fields)),values,reasons:['recording-in-normal-rich-answer-without-separate-attachments']});
 }}
 save('field-plan.json',patches);console.log(JSON.stringify({recordingQuestions:read('audit.json').reduce((n,m)=>n+m.recordings,0),changes:patches.length,worksheets:new Set(patches.map(p=>p.cmid)).size}));
}
export async function verify(c){
 assert.deepEqual(await catalog(c),read('catalog.json'),'Course order unchanged');const receipts=read('field-receipts.json'),result=[];
 for(const item of read('audit.json')){
  const m=read(`before/module-${item.cmid}.json`),d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${m.cmid}`),current=slots(d);d.defaultView.close();
  const structure=list=>list.map(({qid,url,previewUrl,...rest})=>rest);assert.deepEqual(structure(current),structure(m.slots),'Do not change question order, marks, page or type');
  for(const q of m.slots.filter(q=>!m.questions.some(o=>o.slot===q.slot)))assert.equal(current.find(c=>c.slot===q.slot).qid,q.qid,'Other question versions unchanged');
  for(const q of m.questions){const next=current.find(c=>c.slot===q.slot),f=await readForm(c,next.url),ff=fields(f),patch=receipts.find(r=>r.cmid===m.cmid&&r.slot===q.slot);f.ownerDocument.defaultView.close();assert.deepEqual(semantic(ff),expected(q.fields,patch?.values??{}),'Only the approved recording settings may change');if(!patch)assert.equal(next.qid,q.qid);else save(`after/${m.cmid}-${q.slot}.json`,{...next,fields:ff});}
  result.push({cmid:m.cmid,openQuestions:m.questions.length,totalQuestions:m.slots.length,updated:receipts.filter(r=>r.cmid===m.cmid).length,verified:true});save('verification.json',result);console.log(JSON.stringify(result.at(-1)));if(global.gc)global.gc();
 }
 for(const module of read('catalog.json').find(s=>s.id==='215554').modules.filter(m=>['moeworksheets','quiz'].includes(m.type))){const d=await doc(c,`${origin}/mod/${module.type}/edit.php?cmid=${module.cmid}`);assert.deepEqual(slots(d),read(`protected/module-${module.cmid}.json`),'Approved Berakhot question versions unchanged');d.defaultView.close();}
 save('protection-verification.json',{approvedUnitUnchanged:true,courseOrderUnchanged:true});
}
async function main(){
 const mode=process.argv[2];if(mode==='plan')return plan();assert.ok(['audit','apply','verify'].includes(mode));if(mode==='apply')assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle();let was;
 try{was=await editing(c,true);if(mode==='audit')await audit(c);else if(mode==='apply')await applyFields(c);else await verify(c);}finally{if(was!==undefined)await editing(c,was);await c.dispose();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))try{await main();}catch(e){console.error(JSON.stringify({error:e.name,message:e.message.split('\n')[0]}));process.exitCode=1;}
