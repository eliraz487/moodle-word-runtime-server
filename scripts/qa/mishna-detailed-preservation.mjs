import assert from 'node:assert/strict';
import {contextForMoodle,readForm,fields} from './audit-berakhot-review.mjs';
import {read,save} from './mishna-detailed-review.mjs';
import {catalog,parse,slots,origin,canonical} from './mishna-cross-unit-review.mjs';
const c=await contextForMoodle(),results=[],replacements=read('type-receipts.json');
try{
 const before=read('before/catalog.json').filter(s=>s.number>0&&s.id!=='215560'),after=(await catalog(c)).filter(s=>s.number>0&&s.id!=='215560');assert.deepEqual(after,before,'Review units changed; do not overwrite concurrent work');
 const items=read('scoped-audit.json');let cursor=0;
 await Promise.all(Array.from({length:2},async()=>{while(cursor<items.length){
  const item=items[cursor++],m=read(`before/module-${item.cmid}.json`),form=await readForm(c,`${origin}/course/modedit.php?update=${m.cmid}&return=1`);assert.deepEqual(canonical(fields(form)),canonical(m.settings),`Worksheet/activity settings ${m.cmid}`);form.ownerDocument.defaultView.close();
  let connections=0,contentChecked=0;
  if(['moeworksheets','quiz'].includes(m.type)){
   const r=await c.get(`${origin}/mod/${m.type}/edit.php?cmid=${m.cmid}`),d=parse(await r.text(),r.url()),live=slots(d);
   const expected=m.slots.map(s=>{const t=replacements.find(t=>t.cmid===m.cmid&&t.oldSlot===s.slot);return t?{...s,slot:t.newSlot,type:t.kind==='gapfill'?'qtype_gapfill':'qtype_essay',maxmark:String(t.defaultMark)}:s;});
   const simple=a=>a.map(({slot,page,type,name,maxmark})=>({slot,page,type,name,maxmark:Number(maxmark)}));assert.deepEqual(simple(live),simple(expected),`Question order/page/type/weight ${m.cmid}`);
   if(m.protected)assert.deepEqual(live.map(q=>q.qid),m.slots.map(q=>q.qid),`Approved question versions ${m.cmid}`);
   for(const url of [...new Set([...d.querySelectorAll('a[href*="connect.php"]')].map(a=>a.href))]){const r=await c.get(url),p=parse(await r.text(),r.url()),page=Number(new URL(url).searchParams.get('page')),id=p.querySelector('[name=contents]')?.value;assert.equal(id,m.connections.find(p=>p.page===page)?.contentId,`Content assignment ${m.cmid} ${page}`);p.defaultView.close();connections++;}
   d.defaultView.close();assert.equal(connections,m.connections.length);
   if(m.protected)for(const p of m.content){const r=await c.get(p.url),d=parse(await r.text(),r.url()),form=d.querySelector('[name="html_editor[text]"]')?.form;assert.ok(form);assert.deepEqual(canonical(fields(form)),canonical(p.fields),`Approved content ${p.id}`);d.defaultView.close();contentChecked++;}
  }
  results.push({cmid:m.cmid,protected:m.protected,settingsUnchanged:true,questions:m.slots.length,questionPositionsAndWeightsPreserved:true,connections,protectedContentChecked:contentChecked});save('preservation.json',results);console.log(JSON.stringify({verified:m.cmid,protected:m.protected,done:results.length,total:items.length}));
 }}));
 save('preservation-summary.json',{modules:results.length,approvedModules:results.filter(r=>r.protected).length,approvedContentRecords:results.reduce((n,r)=>n+r.protectedContentChecked,0),approvedQuestionVersions:results.filter(r=>r.protected).reduce((n,r)=>n+r.questions,0),allModuleSettingsUnchanged:true,allQuestionPositionsAndContentAssignmentsPreserved:true,structuralReplacements:replacements.length,concurrentSectionExcluded:'215560',verifiedAt:new Date().toISOString()});
}finally{await c.dispose();}
