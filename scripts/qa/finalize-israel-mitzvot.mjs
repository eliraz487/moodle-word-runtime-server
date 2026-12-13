import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {root,load,save} from './israel-mitzvot-transfer.mjs';
import {contextForMoodle,readForm,fields,serialize,editQuestionUrl} from './audit-berakhot-review.mjs';
import {applyToshbaThemeHtml,resolveToshbaTheme} from '../../src/word-lesson/template-settings/toshbaTheme.ts';
const origin='https://artzi.lms.education.gov.il',c=await contextForMoodle();
async function activeQuestion(cmid,slotId){
 const r=await c.get(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);assert.ok(r.ok());const d=new JSDOM(await r.text(),{url:r.url()}).window.document;
 const a=d.getElementById(`slot-${slotId}`).querySelector('.activityinstance a');assert.ok(a);return new URL(a.href).searchParams.get('id');
}
try{
 for(const n of [1,2]){
  const ledger=load(`live/lesson-${n}.ledger.json`);assert.equal(ledger.status,'verified');
  const url=`${origin}/course/modedit.php?update=${ledger.cmid}&return=1`,form=await readForm(c,url),before=fields(form),intro=before.find(f=>f.name==='introeditor[text]').value;
  const theme=resolveToshbaTheme([load(`prepared/lesson-${n}.parsed.json`).meta.unitName]);assert.equal(theme.id,'land-of-israel');
  const expected=applyToshbaThemeHtml(intro,theme);assert.equal(new JSDOM(expected).window.document.body.textContent,new JSDOM(intro).window.document.body.textContent);
  if(expected!==intro){
   save(`live/lesson-${n}.intro-before-theme.html`,intro);const params=serialize(form);params.delete('repaginatenow');params.set('introeditor[text]',expected);
   const response=await c.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(response.ok());assert.equal(new URL(response.url()).origin,origin);
  }
  const after=fields(await readForm(c,url)),actual=after.find(f=>f.name==='introeditor[text]').value;
  const beforeStable=before.filter(f=>!f.name.startsWith('introeditor[')),afterStable=after.filter(f=>!f.name.startsWith('introeditor['));assert.deepEqual(afterStable,beforeStable);
  assert.ok(actual.includes(theme.imageUrl));assert.ok(!actual.includes('/1d.png'));save(`live/lesson-${n}.settings.json`,after);save(`live/lesson-${n}.theme-verified.json`,{cmid:ledger.cmid,themeId:theme.id,image:theme.imageUrl,otherSettingsUnchanged:true});
  console.log(JSON.stringify({n,cmid:ledger.cmid,theme:theme.id,otherSettingsUnchanged:true}));
  const render=load(`prepared/lesson-${n}.render.json`),xml=new JSDOM(render.moduleXml,{contentType:'text/xml'}),x=xml.window.document;
  for(const node of x.querySelectorAll('question[type=essayautograde]')){
   if(!node.querySelector('responsetemplate>text').textContent.includes('<table'))continue;
   const question=load(`live/lesson-${n}.questions.json`).questions.find(q=>q.questionName===node.querySelector('name>text').textContent);assert.ok(question);
   const currentId=await activeQuestion(ledger.cmid,question.slotId),url=editQuestionUrl(ledger.cmid,currentId),form=await readForm(c,url),before=fields(form),lines=form.querySelector('[name=responsefieldlines]');assert.ok([...lines.options].some(o=>o.value==='20'));
   if(lines.value!=='20'){
    save(`live/question-${question.questionId}.before-height.json`,before);const params=serialize(form);params.set('responsefieldlines','20');const response=await c.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(response.ok());
   }
   const activeId=await activeQuestion(ledger.cmid,question.slotId),after=fields(await readForm(c,editQuestionUrl(ledger.cmid,activeId)));assert.equal(after.find(f=>f.name==='responsefieldlines').value,'20');
   const stable=values=>values.filter(f=>f.name!=='responsefieldlines').map(({options,...f})=>f);assert.deepEqual(stable(after),stable(before));
   node.querySelector('responsefieldlines').textContent='20';save(`live/question-${question.questionId}.height-verified.json`,{lines:20,allOtherFieldsUnchanged:true});console.log(JSON.stringify({n,qid:question.questionId,responseTableLines:20}));
  }
  for(const node of x.querySelectorAll('question[type=moemarker]')){
   const question=load(`live/lesson-${n}.questions.json`).questions.find(q=>q.questionName===node.querySelector('name>text').textContent);assert.ok(question);
   const currentId=await activeQuestion(ledger.cmid,question.slotId),form=await readForm(c,editQuestionUrl(ledger.cmid,currentId)),before=fields(form),field=form.querySelector('[name="questiontext[text]"]');
   const d=new JSDOM(field.value).window.document;
   if(!d.querySelector('.word-toshba-segment-title')){
    assert.equal(n,2);const content=load(`prepared/lesson-${n}.content.json`).find(p=>p.pageNumber===4),title=new JSDOM(content.contentHtml).window.document.querySelector('.word-toshba-segment-title');assert.ok(title);assert.match(title.textContent,/משנה ביכורים פרק ג, משנה א/u);
    d.body.insertAdjacentHTML('afterbegin',title.outerHTML);const params=serialize(form);params.set('questiontext[text]',d.body.innerHTML);
    const r=await c.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(r.ok());
   }
   const activeId=await activeQuestion(ledger.cmid,question.slotId),after=fields(await readForm(c,editQuestionUrl(ledger.cmid,activeId))),actual=after.find(f=>f.name==='questiontext[text]').value;
   const stable=values=>values.filter(f=>f.name!=='questiontext[text]').map(({options,...f})=>f);assert.deepEqual(stable(after),stable(before));assert.ok(new JSDOM(actual).window.document.querySelector('.word-toshba-segment-title'));
   const text=node.querySelector('questiontext>text');text.replaceChildren(x.createCDATASection(actual));save('live/marker-source-heading.json',{cmid:ledger.cmid,questionId:activeId,reference:'משנה ביכורים פרק ג, משנה א',otherSettingsUnchanged:true});console.log(JSON.stringify({n,qid:activeId,markerHeading:true}));
  }
  for(const node of x.querySelectorAll('question[type=description]')){
   const text=node.querySelector('questiontext>text');if(!text.textContent.includes('data-word-content-page-anchor'))continue;
   const question=load(`live/lesson-${n}.questions.json`).questions.find(q=>q.questionName===node.querySelector('name>text').textContent);assert.ok(question);
   const currentId=await activeQuestion(ledger.cmid,question.slotId),form=await readForm(c,editQuestionUrl(ledger.cmid,currentId)),before=fields(form),current=before.find(f=>f.name==='questiontext[text]').value;
   const expected=current.replace('קראו את ההסבר המופיע לצד דף הגמרא. בסיום המשיכו לעמוד הבא.','קראו את סיכום השיעור בחלונית התוכן.');
   if(expected!==current){const params=serialize(form);params.set('questiontext[text]',expected);const r=await c.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(r.ok());}
   const after=fields(await readForm(c,editQuestionUrl(ledger.cmid,await activeQuestion(ledger.cmid,question.slotId))));assert.equal(after.find(f=>f.name==='questiontext[text]').value,expected);
   const stable=values=>values.filter(f=>f.name!=='questiontext[text]').map(({options,...f})=>f);assert.deepEqual(stable(after),stable(before));text.replaceChildren(x.createCDATASection(expected));
  }
  render.moduleXml=xml.serialize();save(`prepared/lesson-${n}.render.json`,render);save(`prepared/lesson-${n}.module.xml`,render.moduleXml);xml.window.close();
 }
}finally{await c.dispose();}
