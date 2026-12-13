import assert from 'node:assert/strict';
import {read,save} from './human-dignity-prepare.mjs';
import {origin,currentSection,postNative} from './human-dignity-publish.mjs';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {doc,slots,canonical,value} from './mishna-cross-unit-review.mjs';

assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle(),results=[];
try{
 await currentSection(c);
 for(let n=1;n<=4;n++){
  const ledger=read(`live/exam-${n}.ledger.json`),baseline=read('live/course-before.json');assert.ok(!baseline.sections.some(s=>s.modules.some(m=>m.cmid===ledger.cmid)));const d=await doc(c,`${origin}/mod/quiz/edit.php?cmid=${ledger.cmid}`),questions=slots(d);d.defaultView.close();
  for(const q of questions){
   assert.equal(q.type,'qtype_essay');const f=await readForm(c,q.url),before=fields(f);
   if(value(before,'attachments')!=='0'||value(before,'attachmentsrequired')!=='0'){
    save(`live/exam-${n}-${q.slot}-before.json`,{q,fields:before});const data=serialize(f);data.set('attachments','0');data.set('attachmentsrequired','0');const posted=await postNative(c,f,data);posted.defaultView.close();const d=await doc(c,`${origin}/mod/quiz/edit.php?cmid=${ledger.cmid}`),current=slots(d).find(v=>v.slot===q.slot);d.defaultView.close();for(const name of ['name','type','page','maxmark'])assert.equal(current[name],q[name]);const af=await readForm(c,current.url),after=fields(af),expected=canonical(before);expected.attachments='0';expected.attachmentsrequired='0';assert.deepEqual(canonical(after),expected);save(`live/exam-${n}-${q.slot}-after.json`,{q:current,fields:after});af.ownerDocument.defaultView.close();
   }
   f.ownerDocument.defaultView.close();results.push({lesson:n,cmid:ledger.cmid,slot:q.slot,status:'verified'});save('live/exam-settings-refinements.json',results);console.log(JSON.stringify(results.at(-1)));
  }
 }
}finally{await c.dispose();}
