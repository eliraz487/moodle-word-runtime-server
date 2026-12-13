import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {JSDOM} from 'jsdom';
import {root,read,save} from './human-dignity-prepare.mjs';
import {origin,currentSection,postNative} from './human-dignity-publish.mjs';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {canonical,value,doc,slots} from './mishna-cross-unit-review.mjs';

assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle(),result=fs.existsSync(path.join(root,'live/table-refinements.json'))?read('live/table-refinements.json'):[];
try{
 await currentSection(c);
 for(const file of fs.readdirSync(path.join(root,'live')).filter(f=>/^table-\d+-slot-\d+\.json$/u.test(f))){
  const m=read(`live/${file}`);if(m.tableBottom<=m.height+4)continue;assert.ok([1,2,3,4].includes(m.lesson));
  const ledger=read(`live/lesson-${m.lesson}.ledger.json`);assert.equal(ledger.status,'verified');const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${ledger.cmid}`),q=slots(d).find(q=>q.slot===m.slot);assert.ok(q&&q.type==='qtype_essayautograde');d.defaultView.close();
  const f=await readForm(c,q.url),before=fields(f),current=Number(value(before,'responsefieldlines'));assert.match(value(before,'responsetemplate[text]'),/<table\b/iu);const required=Math.ceil(current+(m.tableBottom-m.height+24)/26.4),next=before.find(f=>f.name==='responsefieldlines').options.map(o=>Number(o.value)).sort((a,b)=>a-b).find(n=>n>current&&n>=required);assert.ok(next,'Table exceeds available native editor sizes');
  save(`live/fit-${m.lesson}-${m.slot}-before.json`,{q,fields:before,measurement:m});const data=serialize(f);data.set('responsefieldlines',String(next));const submitted=await postNative(c,f,data);submitted.defaultView.close();f.ownerDocument.defaultView.close();
  const updated=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${ledger.cmid}`),afterSlot=slots(updated).find(a=>a.slot===m.slot);for(const key of ['name','type','maxmark','page'])assert.equal(afterSlot[key],q[key]);updated.defaultView.close();const af=await readForm(c,afterSlot.url),after=fields(af),expected=canonical(before);expected.responsefieldlines=String(next);assert.deepEqual(canonical(after),expected,'Only response height may change');af.ownerDocument.defaultView.close();
  const xmlFile=path.join(root,`prepared/lesson-${m.lesson}.module.xml`),x=new JSDOM(fs.readFileSync(xmlFile,'utf8'),{contentType:'text/xml'}).window.document,node=[...x.querySelectorAll('question')].find(q=>q.querySelector('name>text')?.textContent===afterSlot.name);assert.ok(node);node.querySelector('responsefieldlines').textContent=String(next);fs.writeFileSync(xmlFile,new x.defaultView.XMLSerializer().serializeToString(x));x.defaultView.close();
  const row={lesson:m.lesson,cmid:ledger.cmid,slot:m.slot,questionName:q.name,before:current,after:next,status:'verified'};save(`live/fit-${m.lesson}-${m.slot}-after.json`,{...row,fields:after});const index=result.findIndex(r=>r.lesson===m.lesson&&r.slot===m.slot);if(index>=0)result[index]=row;else result.push(row);console.log(JSON.stringify(row));
 }
 save('live/table-refinements.json',result);
}finally{await c.dispose();}
