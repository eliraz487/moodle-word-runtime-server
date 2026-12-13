import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {catalog,snapshot,parse,slots,value,canonical,digest,normalize,origin} from './mishna-cross-unit-review.mjs';
import {textOf,documentFor,resourceSignature} from './mishna-cross-unit-format.mjs';
import {loadVerseIndex,vocalizeHtml} from './mishna-scripture-review.mjs';

export const root=path.resolve(process.env.MISHNA_DETAIL_OUTPUT??'output/qa/live/mishna-detailed-review-2026-11-04');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save=(name,data)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data,null,2));};
const scoped=sections=>sections.filter(s=>s.number>0&&s.id!=='215560');
export async function audit(c){
 const original=scoped(read('before/catalog.json')),current=scoped(await catalog(c));
 assert.deepEqual(current,original,'An existing review unit changed; preserve concurrent work');
 const result=[];
 for(const section of original)for(const module of section.modules){
  const file=`before/module-${module.cmid}.json`;
  const m=fs.existsSync(path.join(root,file))?read(file):await snapshot(c,module,section);
  if(!fs.existsSync(path.join(root,file)))save(file,m);
  result.push({cmid:m.cmid,protected:m.protected,unit:m.unit,type:m.type,questions:m.questions.length,content:m.content.length});save('scoped-audit.json',result);
  console.log(JSON.stringify({audited:m.cmid,done:result.length}));
 }
 const approved=result.filter(m=>m.protected).map(m=>read(`before/module-${m.cmid}.json`));
 save('protected.json',{cmids:approved.map(m=>m.cmid),qids:[...new Set(approved.flatMap(m=>m.questions.map(q=>q.qid)))],entryIds:[...new Set(approved.flatMap(m=>m.bank.map(q=>q.entryId).filter(Boolean)))],contentIds:[...new Set(approved.flatMap(m=>m.content.map(p=>p.id)))]});
}
const activeHints=f=>f.some(x=>/^hint\[\d+\]\[text\]$/u.test(x.name)&&textOf(x.value))||f.some(x=>/^hint(?:clearwrong|shownumcorrect)\[/u.test(x.name)&&x.checked);
export function binary(q){
 const f=q.fields,labels=names=>f.filter(x=>names.test(x.name)&&textOf(x.value)).map(x=>textOf(x.value).trim()),bool=s=>['נכון','לא נכון','מתקיים','לא מתקיים'].includes(s);
 if(q.type==='qtype_truefalse')return true;
 if(q.type==='qtype_match'){const a=labels(/^subanswers\[\d+\]$/u);return a.length>0&&a.every(bool);}
 if(q.type==='qtype_multichoice'&&value(f,'single')==='1'){const a=labels(/^answer\[\d+\]\[text\]$/u);return a.length===2&&a.every(bool);}
 return false;
}
export function oneAttempt(f){const values={};if(f.some(x=>x.name==='penalty')&&value(f,'penalty')!=='1')values.penalty='1';for(const x of f){if(/^hint\[\d+\]\[text\]$/u.test(x.name)&&x.value)values[x.name]='';else if(/^hint(?:clearwrong|shownumcorrect)\[/u.test(x.name)&&x.checked)values[x.name]=false;}return values;}
const replaceText=(html,pattern,replacement)=>{if(!new RegExp(pattern.source,pattern.flags).test(html))return html;const d=documentFor(html),walker=d.createTreeWalker(d.body,4);let n,changed=false;while(n=walker.nextNode()){const next=n.data.replace(pattern,replacement);if(next!==n.data){n.data=next;changed=true;}}const result=changed?d.body.innerHTML:html;d.defaultView.close();return result;};
function specific(html,m,q,field){
 let result=html;
 if(m.cmid===1847723)result=replaceText(result,/קראו את (?:שני|2) המקרים(?: הנוספים)?|קראו 2 מקרים/gu,'קראו את המקרים הנוספים');
 if(m.cmid===1847726)result=replaceText(result,/\[מלתת לעני\.\]/gu,'[מלתת לעני].');
 if(m.cmid===1847730){result=replaceText(result,/(?:רבי|הרב) שמעון משאנ[ץז]|(?:רבי|הרב) שמשון משנץ/gu,'רבי שמשון משאנץ');result=replaceText(result,/קבעו אם כל היגד נכון או לא נכון\./gu,'קבעו אם ההיגד נכון או לא נכון.');}
 if(m.cmid===1847726&&q?.slot==='slot-204064'&&field==='questiontext[text]')result=replaceText(result,/קוראים את התוספתא/gu,'קוראים את הסיפור בגמרא');
 if(m.cmid===1847745){result=replaceText(result,/\[משהו אחר\.\]/gu,'[משהו אחר].');result=replaceText(result,/\[גניבת דעת,\]/gu,'[גניבת דעת],');if(q?.slot==='slot-190678'&&/^answer\[/u.test(field))result=replaceText(result,/בעיד/gu,'בעתיד');}
 if(m.cmid===1847736&&q?.slot==='slot-190614'&&field==='questiontext[text]'){
  const d=documentFor(result),url='https://www.yeshiva.org.il/wiki/index.php/%D7%A2%D7%9D_%D7%94%D7%90%D7%A8%D7%A5',walker=d.createTreeWalker(d.body,4);let n;while(n=walker.nextNode()){if(!n.data.includes(url)||n.parentElement.closest('a'))continue;const [before,...tail]=n.data.split(url),a=d.createElement('a');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.textContent='ישיבה';n.replaceWith(d.createTextNode(before),a,d.createTextNode(tail.join(url)));break;}result=d.body.innerHTML;d.defaultView.close();
 }
 return result;
}
function restoreStory(html){
 const source=read('lesson-2-source.json'),raw=source.storyText.replace(/^הסיפור בגמרא\s*תרגום לעברית\s*/u,''),split=raw.indexOf('רב פפא היה עולה במדרגות,');assert.ok(split>0);
 const d=documentFor(html);assert.ok(!d.querySelector('.mishna-rav-pappa-story'),'Story is already present; do not duplicate it');
 const section=d.createElement('section');section.className='word-toshba-mishna mishna-rav-pappa-story';section.dir='rtl';section.style.cssText="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.8;color:#2d3436;background:#fffdf5;border:1px solid #e5d6a5;border-radius:16px;padding:24px;margin:20px 0;box-sizing:border-box;";
 for(const [title,text]of [['הסיפור בגמרא — בבא בתרא דף י עמוד א',raw.slice(0,split)],['תרגום לעברית',raw.slice(split)]]){const h=d.createElement('h3');h.style.cssText='font-size:1.25rem;margin:12px 0;font-family:inherit;';h.textContent=title;section.append(h);for(const para of text.trim().split(/\n\s*\n/u)){const p=d.createElement('p');p.style.cssText='margin:0 0 16px;white-space:pre-line;';p.textContent=para.trim();section.append(p);}}
 const concept=d.querySelector('.word-toshba-concept');assert.ok(concept);concept.before(section);
 const orphan=concept.previousElementSibling;assert.equal(orphan,section);
 for(const p of d.body.querySelectorAll('p'))if(p.querySelector('[aria-hidden="true"]')&&/^[”\s]*$/u.test(p.textContent))p.remove();
 const result=replaceText(d.body.innerHTML,/התחייסו/gu,'התחייבו');d.defaultView.close();return result;
}
export async function plan(){
 const protection=read('protected.json'),patches=[],notes=[],index=loadVerseIndex();
 for(const item of read('scoped-audit.json').filter(m=>!m.protected)){
  const m=read(`before/module-${item.cmid}.json`);
  const add=(kind,record,values,reasons,extra={})=>{if(Object.keys(values).length)patches.push({kind,cmid:m.cmid,moduleType:m.type,slot:record.slot,id:record.id,url:record.url,entryId:record.entryId,qid:record.qid,values,reasons,beforeHash:digest(canonical(record.fields)),...extra});};
  for(const q of m.questions){
   await new Promise(resolve=>setImmediate(resolve));
   if(!q.entryId||protection.entryIds.includes(q.entryId)||protection.qids.includes(q.qid)){notes.push({cmid:m.cmid,slot:q.slot,reason:'protected-or-unresolved-bank-entry'});continue;}
   const values={},reasons=[],evidence=[];
   if(binary(q)){Object.assign(values,oneAttempt(q.fields));if(Object.keys(values).length)reasons.push('one-attempt-for-binary-knowledge');}
   for(const f of q.fields.filter(f=>/^(questiontext|subquestions\[\d+\]|answer\[\d+\])\[text\]$/u.test(f.name)&&f.value)){
    const next=specific(f.value,m,q,f.name),vocal=vocalizeHtml(next,index,{gapfill:q.type==='qtype_gapfill'});let html=vocal.html;
    if(next!==f.value)reasons.push('source-specific-correction');
    if(vocal.edits.length){reasons.push('verified-scripture-vocalization');evidence.push(...vocal.edits.map(e=>({field:f.name,...e})));}
    if(vocal.ambiguous.length)notes.push({cmid:m.cmid,slot:q.slot,field:f.name,reason:'ambiguous-scripture',matches:vocal.ambiguous});
    if(html!==f.value)values[f.name]=html;
   }
   if(m.cmid===1847736&&q.slot==='slot-190600'){for(const f of q.fields.filter(x=>/^subanswers\[\d+\]$/u.test(x.name))){if(f.value==='נכון')values[f.name]='מתקיים';else if(f.value==='לא נכון')values[f.name]='לא מתקיים';}reasons.push('labels-match-the-principle');}
   add('question',q,values,[...new Set(reasons)],{evidence});
   if(global.gc&&patches.length%20===0)global.gc();
  }
  await new Promise(resolve=>setImmediate(resolve));
  if(global.gc)global.gc();
  const used=new Set(m.connections.map(p=>p.contentId));
  for(const p of m.content.filter(p=>used.has(p.id)&&!protection.contentIds.includes(p.id))){
   const before=value(p.fields,'html_editor[text]');let next=specific(before,m,null,'html_editor[text]');const restored=m.cmid===1847726&&p.id==='72167';if(restored)next=restoreStory(next);const vocal=vocalizeHtml(next,index),values={};
   if(vocal.html!==before)values['html_editor[text]']=vocal.html;
   if(vocal.ambiguous.length)notes.push({cmid:m.cmid,contentId:p.id,reason:'ambiguous-scripture',matches:vocal.ambiguous});
   add('content',p,values,[...(next!==before?['source-specific-correction']:[]),...(restored?['restore-rav-pappa-from-source-document']:[]),...(vocal.edits.length?['verified-scripture-vocalization']:[])],{evidence:vocal.edits});
  }
 }
 save('field-plan.json',patches);save('field-plan-notes.json',notes);console.log(JSON.stringify({patches:patches.length,questions:patches.filter(p=>p.kind==='question').length,content:patches.filter(p=>p.kind==='content').length,binary:patches.filter(p=>p.reasons.includes('one-attempt-for-binary-knowledge')).length,scripture:patches.filter(p=>p.evidence.length).length,notes:notes.length}));
}
export function semantic(f){const v=canonical(f),empty=new Set(f.filter(x=>/^hint\[\d+\]\[text\]$/u.test(x.name)&&!textOf(x.value)).map(x=>x.name.match(/\[(\d+)\]/u)[1]));for(const name of Object.keys(v))if((/^hint\[\d+\]\[text\]$/u.test(name)&&!textOf(v[name]))||(/^hint(?:clearwrong|shownumcorrect)\[(\d+)\]$/u.test(name)&&(v[name]===false||empty.has(name.match(/\[(\d+)\]/u)[1]))))delete v[name];if(v.minwordenabled===false&&v.minwordlimit==='')v.minwordlimit='0';return v;}
export function expected(f,values){const copy=f.map(f=>({...f}));for(const [n,v]of Object.entries(values)){const field=copy.find(f=>f.name===n);assert.ok(field);if(typeof v==='boolean')field.checked=v;else field.value=v;}return semantic(copy);}
export function serializeFieldChanges(form,values){
 const data=serialize(form);
 // Ordinary checkboxes are omitted; Moodle advcheckbox controls explicitly submit
 // their native hidden fallback (normally "0") to clear a previously saved value.
 for(const [name,v]of Object.entries(values)){
  if(v===false){const fallback=[...form.elements].find(e=>e.name===name&&e.type==='hidden'&&!e.disabled);if(fallback)data.set(name,fallback.value);else data.delete(name);}
  else data.set(name,v===true?'1':v);
 }
 return data;
}
export async function apply(c){
 const protection=read('protected.json'),ledger=fs.existsSync(path.join(root,'field-receipts.json'))?read('field-receipts.json'):[],limit=Number(process.env.MISHNA_DETAIL_LIMIT??0);let done=0;
 for(const patch of read('field-plan.json')){
  const key=`${patch.kind}:${patch.cmid}:${patch.slot??patch.id}`,previous=ledger.find(x=>x.key===key);if(previous){assert.deepEqual(previous.values,patch.values,'Do not silently replace an applied plan; create a fresh audit/output directory');continue;}
  assert.ok(!protection.cmids.includes(patch.cmid));assert.ok(!patch.entryId||!protection.entryIds.includes(patch.entryId));
  const m=read(`before/module-${patch.cmid}.json`);let q,url=patch.url;
  if(patch.kind==='question'){const r=await c.get(`${origin}/mod/${m.type}/edit.php?cmid=${m.cmid}`),d=parse(await r.text(),r.url());q=slots(d).find(q=>q.slot===patch.slot);d.defaultView.close();assert.ok(q);const original=m.slots.find(s=>s.slot===patch.slot);for(const key of ['page','name','type','maxmark'])assert.equal(q[key],original[key]);url=q.url;}
  if(patch.kind==='module')url=`${origin}/course/modedit.php?update=${m.cmid}&return=1`;
  const form=patch.kind!=='content'?await readForm(c,url):await(async()=>{const r=await c.get(url),d=parse(await r.text(),r.url());return d.querySelector('[name="html_editor[text]"]')?.form;})();assert.ok(form);
  const baselineFields=patch.kind==='question'?m.questions.find(q=>q.slot===patch.slot).fields:patch.kind==='content'?m.content.find(p=>p.id===patch.id).fields:m.settings;
  const before=fields(form),alreadySaved=JSON.stringify(semantic(before))===JSON.stringify(expected(baselineFields,patch.values));
  if(!alreadySaved)assert.equal(digest(canonical(before)),patch.beforeHash,'Concurrent manual edit detected; do not overwrite');
  for(const name of Object.keys(patch.values))assert.ok(before.some(f=>f.name===name));const data=serializeFieldChanges(form,patch.values);
  const response=await c.post(form.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:90000});assert.ok(response.ok()&&new URL(response.url()).origin===origin);const result=parse(await response.text(),response.url());assert.ok(!result.querySelector('form.mform'),'Native validation failed');result.defaultView.close();form.ownerDocument.defaultView.close();
  let afterForm;
  if(patch.kind==='question'){const r=await c.get(`${origin}/mod/${m.type}/edit.php?cmid=${m.cmid}`),d=parse(await r.text(),r.url());const now=slots(d).find(x=>x.slot===patch.slot);assert.equal(now.page,q.page);assert.equal(now.maxmark,q.maxmark);assert.equal(now.type,q.type);d.defaultView.close();afterForm=await readForm(c,now.url);}
  else if(patch.kind==='module')afterForm=await readForm(c,url);
  else{const r=await c.get(url),d=parse(await r.text(),r.url());afterForm=d.querySelector('[name="html_editor[text]"]')?.form;}
  assert.deepEqual(semantic(fields(afterForm)),expected(before,patch.values),'Unexpected native field change');afterForm.ownerDocument.defaultView.close();
  ledger.push({key,...patch,verifiedAt:new Date().toISOString()});save('field-receipts.json',ledger);console.log(JSON.stringify({updated:key,done:ledger.length,total:read('field-plan.json').length}));if(limit&&++done>=limit)break;
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 const mode=process.argv[2];if(mode==='plan')await plan();else{assert.ok(['audit','apply'].includes(mode));if(mode==='apply')assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle();try{if(mode==='audit')await audit(c);else await apply(c);}finally{await c.dispose();}}
}
