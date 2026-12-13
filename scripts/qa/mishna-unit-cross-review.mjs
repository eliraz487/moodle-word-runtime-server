import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(process.env.MISHNA_UNIT_OUTPUT??'output/qa/live/mishna-human-dignity-followup-2026-11-04');
process.env.MISHNA_CROSS_OUTPUT=root;
process.env.MISHNA_DETAIL_OUTPUT=root;
const {contextForMoodle}=await import('./audit-berakhot-review.mjs');
const {catalog,snapshot,read,save,canonical,digest,value,plan:formatPlan}=await import('./mishna-cross-unit-review.mjs');
const {binary,oneAttempt,apply,semantic,expected}=await import('./mishna-detailed-review.mjs');
const {loadVerseIndex,vocalizeHtml}=await import('./mishna-scripture-review.mjs');
const {textOf,resourceSignature}=await import('./mishna-cross-unit-format.mjs');
const sectionId='215560';
export async function audit(c){
 const sections=await catalog(c);assert.deepEqual(sections,read('catalog-before.json'),'Course changed since the initial inventory');const section=sections.find(s=>s.id===sectionId);assert.equal(section.title,'כבודו של אדם');
 const report=[];
 for(const module of section.modules){const file=`before/module-${module.cmid}.json`,m=fs.existsSync(path.join(root,file))?read(file):await snapshot(c,module,section);assert.equal(m.sectionId,sectionId);assert.equal(m.protected,false);if(!fs.existsSync(path.join(root,file)))save(file,m);report.push({cmid:m.cmid,type:m.type,name:m.name,protected:false,unit:m.unit,questions:m.questions.length,content:m.content.length,pages:m.connections.length});save('audit.json',report);console.log(JSON.stringify(report.at(-1)));}
 const outside=sections.filter(s=>s.id!==sectionId).flatMap(s=>s.modules.map(m=>m.cmid)),prior=path.resolve('output/qa/live/mishna-detailed-review-2026-11-04/before');
 const originals=fs.readdirSync(prior).filter(n=>/^module-\d+\.json$/u.test(n)).map(n=>JSON.parse(fs.readFileSync(path.join(prior,n),'utf8'))).filter(m=>m.sectionId!==sectionId);
 save('before/catalog.json',sections);save('protected.json',{cmids:outside,qids:[...new Set(originals.flatMap(m=>m.questions.map(q=>q.qid)))],entryIds:[...new Set(originals.flatMap(m=>m.bank.map(q=>q.entryId).filter(Boolean)))],contentIds:[...new Set(originals.flatMap(m=>m.content.map(p=>p.id)))]});
}
export async function plan(){
 formatPlan();const patches=read('plan.json'),protection=read('protected.json'),notes=[],corpus=path.resolve(process.env.MISHNA_SCRIPTURE_CORPUS??'output/qa/live/mishna-detailed-review-2026-11-04'),index=loadVerseIndex(corpus);
 const merge=(m,kind,record,values,reasons,evidence=[])=>{
  if(!Object.keys(values).length)return;
  const id=kind==='question'?record.slot:kind==='content'?record.id:null;let patch=patches.find(p=>p.cmid===m.cmid&&p.kind===kind&&(kind==='question'?p.slot===id:kind==='content'?p.id===id:true));
  if(!patch){patch={kind,cmid:m.cmid,moduleType:m.type,url:record.url,id:record.id,slot:record.slot,entryId:record.entryId,qid:record.qid,beforeHash:digest(canonical(record.fields)),values:{},reasons:[]};patches.push(patch);}
  Object.assign(patch.values,values);patch.reasons=[...new Set([...patch.reasons,...reasons])];patch.evidence=[...(patch.evidence??[]),...evidence];
 };
 for(const item of read('audit.json')){
  const m=read(`before/module-${item.cmid}.json`);assert.equal(m.sectionId,sectionId);assert.ok(!protection.cmids.includes(m.cmid));
  for(const q of m.questions){
   await new Promise(resolve=>setImmediate(resolve));assert.ok(q.entryId&&!protection.entryIds.includes(q.entryId),'Shared bank entry must not be modified');assert.ok(!protection.qids.includes(q.qid));
   if(binary(q))merge(m,'question',q,oneAttempt(q.fields),['one-attempt-for-binary-knowledge']);
   if(q.type==='qtype_match'&&q.fields.filter(f=>/^subquestions\[\d+\]\[text\]$/u.test(f.name)&&textOf(f.value)).length===1&&binary(q))notes.push({cmid:m.cmid,slot:q.slot,reason:'single-binary-matching-needs-choice'});
   let oldPatch=patches.find(p=>p.kind==='question'&&p.cmid===m.cmid&&p.slot===q.slot);
   if(m.cmid===1856068&&q.slot==='slot-204875'){
    const html=oldPatch?.values['questiontext[text]']??value(q.fields,'questiontext[text]'),fixed=html.replaceAll('שמו[אל]','שמואל');
    if(fixed!==html){assert.deepEqual(resourceSignature(fixed),resourceSignature(html));merge(m,'question',q,{'questiontext[text]':fixed},['do-not-create-gaps-inside-author-names'],[{source:'human-dignity-transfer-2026-11-04/1gyHPcFIrIrcxOCU1odUHD7YAtexrBZYl.docx',before:'שמו[אל]',after:'שמואל'}]);oldPatch=patches.find(p=>p.kind==='question'&&p.cmid===m.cmid&&p.slot===q.slot);}
   }
   if(q.type==='qtype_gapfill'){
    const gaps=[...textOf(value(q.fields,'questiontext[text]')).matchAll(/\[([^\]]+)\]/gu)];
    if(gaps.length===1&&/^\S+$/u.test(gaps[0][1].trim())&&value(q.fields,'answerdisplay')!=='gapfill')merge(m,'question',q,{answerdisplay:'gapfill'},['one-word-gapfill-without-wordbank']);
   }
   if(oldPatch?.reasons.includes('allow-the-explicitly-requested-one-word-answer')){delete oldPatch.values.minwordlimit;oldPatch.reasons=oldPatch.reasons.filter(r=>r!=='allow-the-explicitly-requested-one-word-answer');notes.push({cmid:m.cmid,slot:q.slot,reason:'one-word-knowledge-needs-verified-gapfill-key'});}
   for(const f of q.fields.filter(f=>/^(questiontext|subquestions\[\d+\]|answer\[\d+\])\[text\]$/u.test(f.name)&&f.value)){
    const original=oldPatch?.values[f.name]??f.value,vocal=vocalizeHtml(original,index,{gapfill:q.type==='qtype_gapfill'});if(vocal.edits.length){assert.deepEqual(resourceSignature(vocal.html),resourceSignature(original));merge(m,'question',q,{[f.name]:vocal.html},['verified-scripture-vocalization'],vocal.edits.map(e=>({field:f.name,...e})));}
    if(vocal.ambiguous.length)notes.push({cmid:m.cmid,slot:q.slot,field:f.name,reason:'ambiguous-scripture',matches:vocal.ambiguous});
   }
   if(global.gc)global.gc();
  }
  for(const content of m.content.filter(p=>m.connections.some(c=>c.contentId===p.id))){
   assert.ok(!protection.contentIds.includes(content.id));const patch=patches.find(p=>p.kind==='content'&&p.cmid===m.cmid&&p.id===content.id),original=patch?.values['html_editor[text]']??value(content.fields,'html_editor[text]'),vocal=vocalizeHtml(original,index);
   if(vocal.edits.length){assert.deepEqual(resourceSignature(vocal.html),resourceSignature(original));merge(m,'content',content,{'html_editor[text]':vocal.html},['verified-scripture-vocalization'],vocal.edits);}
   if(vocal.ambiguous.length)notes.push({cmid:m.cmid,contentId:content.id,reason:'ambiguous-scripture',matches:vocal.ambiguous});
  }
  await new Promise(resolve=>setImmediate(resolve));if(global.gc)global.gc();
 }
 const ready=patches.filter(p=>Object.keys(p.values).length);for(const p of ready){assert.ok(!protection.cmids.includes(p.cmid));if(p.entryId)assert.ok(!protection.entryIds.includes(p.entryId));}
 save('field-plan.json',ready);save('plan-notes.json',notes);save('plan-summary.json',{patches:ready.length,questions:ready.filter(p=>p.kind==='question').length,content:ready.filter(p=>p.kind==='content').length,activities:ready.filter(p=>p.kind==='module').length,binaryQuestions:ready.filter(p=>p.reasons.includes('one-attempt-for-binary-knowledge')).length,notes:notes.length});console.log(JSON.stringify(read('plan-summary.json')));
}
export async function verify(c){
 assert.deepEqual(await catalog(c),read('catalog-before.json'));const section=read('catalog-before.json').find(s=>s.id===sectionId),ledger=read('field-receipts.json'),results=[];
 for(const item of read('audit.json')){
  const before=read(`before/module-${item.cmid}.json`),after=await snapshot(c,before,section);save(`after/module-${item.cmid}.json`,after);
  const module=ledger.find(p=>p.cmid===item.cmid&&p.kind==='module');assert.deepEqual(semantic(after.settings),expected(before.settings,module?.values??{}));
  const layout=a=>a.map(({slot,page,type,name,maxmark})=>({slot,page,type,name,maxmark}));assert.deepEqual(layout(after.slots),layout(before.slots));assert.deepEqual(after.connections,before.connections);assert.deepEqual(after.content.map(p=>p.id),before.content.map(p=>p.id));
  for(const q of before.questions){const next=after.questions.find(p=>p.slot===q.slot),patch=ledger.find(p=>p.cmid===item.cmid&&p.slot===q.slot);assert.equal(next.entryId,q.entryId);assert.deepEqual(semantic(next.fields),expected(q.fields,patch?.values??{}),`Question fields ${item.cmid}/${q.slot}`);}
  for(const p of before.content){const next=after.content.find(c=>c.id===p.id),patch=ledger.find(c=>c.cmid===item.cmid&&c.kind==='content'&&c.id===p.id);assert.deepEqual(semantic(next.fields),expected(p.fields,patch?.values??{}),`Content fields ${item.cmid}/${p.id}`);}
  results.push({cmid:item.cmid,questions:after.questions.length,content:after.content.length,pages:after.connections.length,status:'verified'});save('verification.json',results);console.log(JSON.stringify(results.at(-1)));
 }
}
export function planTableFits(){
 const patches=read('field-plan.json'),fits=[];
 for(const measured of read('visual-1280.json')){
  const m=read(`before/module-${measured.cmid}.json`),tables=m.questions.filter(q=>q.page===measured.page&&/<table\b/iu.test(value(q.fields,'responsetemplate[text]')??''));
  assert.equal(tables.length,measured.editors.length,'Wait for every response table before using its measurement');
  for(const [i,editor]of measured.editors.entries()){
   if(editor.contentHeight<=editor.height+15)continue;
   const q=tables[i],f=q.fields.find(f=>f.name==='responsefieldlines'),required=Number(f.value)+Math.ceil((editor.contentHeight-editor.height+40)/26.4),next=f.options.map(o=>Number(o.value)).filter(n=>n>=required).sort((a,b)=>a-b)[0];assert.ok(next,'No supported response height can fit this table');
   const existing=patches.find(p=>p.kind==='question'&&p.cmid===m.cmid&&p.slot===q.slot);
   if(existing){assert.deepEqual(existing.values,{responsefieldlines:String(next)});continue;}
   patches.push({kind:'question',cmid:m.cmid,moduleType:m.type,slot:q.slot,qid:q.qid,entryId:q.entryId,url:q.url,beforeHash:digest(canonical(q.fields)),values:{responsefieldlines:String(next)},reasons:['fit-full-response-table-at-1280'],evidence:[{page:measured.page,before:Number(f.value),after:next,editorHeight:editor.height,contentHeight:editor.contentHeight}]});fits.push({cmid:m.cmid,slot:q.slot,before:Number(f.value),after:next});
  }
 }
 save('field-plan.json',patches);save('table-fit-plan.json',fits);console.log(JSON.stringify({additionalTableFits:fits,patches:patches.length}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 const mode=process.argv[2];if(mode==='plan')await plan();else if(mode==='fit-tables')planTableFits();else{assert.ok(['audit','apply','verify'].includes(mode));if(mode==='apply')assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle();try{if(mode==='audit')await audit(c);else if(mode==='verify')await verify(c);else{const target=read('catalog-before.json').find(s=>s.id===sectionId);for(const p of read('field-plan.json'))assert.ok(target.modules.some(m=>m.cmid===p.cmid));assert.deepEqual(await catalog(c),read('catalog-before.json'));await apply(c);}}finally{await c.dispose();}}
}
