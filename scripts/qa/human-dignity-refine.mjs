import assert from 'node:assert/strict';
import {read,save} from './human-dignity-prepare.mjs';
import {refineEmptyDisclosures} from './human-dignity-render.mjs';
import {origin,currentSection,postNative} from './human-dignity-publish.mjs';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {canonical,value,doc} from './mishna-cross-unit-review.mjs';
import {textOf} from './mishna-cross-unit-format.mjs';

assert.ok(process.argv.includes('--apply'));
const c=await contextForMoodle();
async function contentForm(c,url){const d=await doc(c,url),form=d.querySelector('[name="html_editor[text]"]')?.form;assert.ok(form);return form;}
try{
 const ledger=read('live/lesson-1.ledger.json');assert.equal(ledger.status,'verified');const section=await currentSection(c);assert.ok(section.modules.some(m=>String(m.cmid)===ledger.cmid));
 const expected=read('prepared/lesson-1.content.json'),p=expected.find(p=>p.pageNumber===5),content=read('live/lesson-1.content.json').contentPages.find(p2=>p2.contentName===p.contentName);assert.ok(content);
 const f=await contentForm(c,content.editUrl),before=fields(f),html=value(before,'html_editor[text]'),next=refineEmptyDisclosures(html);
 assert.equal(textOf(html).replace(/\s+/gu,''),textOf(p.contentHtml).replace(/\s+/gu,''));
 if(next!==html){
  save('live/disclosure-before.json',{cmid:ledger.cmid,contentId:content.contentId,fields:before});const data=serialize(f);data.set('html_editor[text]',next);const d=await postNative(c,f,data);d.defaultView.close();
  const afterForm=await contentForm(c,content.editUrl),after=fields(afterForm),expectedFields=canonical(before);expectedFields['html_editor[text]']=canonical([{name:'html_editor[text]',value:next}])['html_editor[text]'];assert.deepEqual(canonical(after),expectedFields);save('live/disclosure-after.json',{cmid:ledger.cmid,contentId:content.contentId,fields:after});afterForm.ownerDocument.defaultView.close();
 }
 f.ownerDocument.defaultView.close();p.contentHtml=refineEmptyDisclosures(p.contentHtml);save('prepared/lesson-1.content.json',expected);
 const preview=read('prepared/lesson-1.preview-pages.json');for(const p of preview)p.html=refineEmptyDisclosures(p.html);save('prepared/lesson-1.preview-pages.json',preview);save('live/disclosure-refinement.json',{cmid:ledger.cmid,contentId:content.contentId,page:5,status:'verified',change:'label-only disclosure became a heading; source paragraphs and images unchanged'});
 console.log(JSON.stringify({cmid:ledger.cmid,contentId:content.contentId,status:'verified'}));
}finally{await c.dispose();}
