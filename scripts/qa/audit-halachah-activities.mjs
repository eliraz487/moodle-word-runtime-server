import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextForMoodle,readForm,serialize} from './audit-berakhot-review.mjs';
import {choiceAllowsMultiple} from '../../src/render/moodle-choice-selection.ts';
const base='output/qa/live/halacha-transfer-2026-10-19',origin=process.env.MOODLE_ORIGIN,apply=process.argv.includes('--apply');
assert.equal(origin,'https://artzi.lms.education.gov.il');
const context=await contextForMoodle(),reports=[];
const key=s=>String(s??'').normalize('NFD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const text=html=>{const d=new JSDOM(html);const t=d.window.document.body.textContent;d.window.close();return t;};
try{
 for(const r of JSON.parse(fs.readFileSync(path.join(base,'preparation-report.json')))){
  const root=path.join(base,r.unit),file=path.join(root,'live',`lesson-${r.lessonNumber}.ledger.json`);if(!fs.existsSync(file))continue;
  const ledger=JSON.parse(fs.readFileSync(file));if(ledger.status!=='verified')continue;
  const render=JSON.parse(fs.readFileSync(path.join(root,'prepared',`lesson-${r.lessonNumber}.render.json`)));
  const xdom=new JSDOM(render.moduleXml,{contentType:'text/xml'}),specs=[];
  for(const node of xdom.window.document.querySelectorAll('questiontext > text')){
   const hd=new JSDOM(node.textContent),marker=hd.window.document.querySelector('[data-word-external-activity]');
   if(marker)specs.push({id:marker.getAttribute('data-word-source-item-id'),name:marker.getAttribute('data-word-external-name'),type:marker.getAttribute('data-word-external-activity'),prompt:hd.window.document.querySelector('[data-word-external-activity-prompt]')?.innerHTML,options:JSON.parse(marker.getAttribute('data-word-external-options')||'[]')});
   hd.window.close();
  }
  assert.equal(specs.length,ledger.externalActivities.length);
  for(const activity of ledger.externalActivities){
   const spec=specs.find(s=>s.id===activity.sourceItemId||s.name===(activity.activityName??activity.name));assert.ok(spec,'Activity source mapping absent');assert.ok(spec.prompt);
   const cmid=new URL(activity.viewUrl).searchParams.get('id'),url=`${origin}/course/modedit.php?update=${cmid}&return=1`;
   let form=await readForm(context,url);assert.equal(form.querySelector('[name=course]').value,'16856');
   const intro=form.querySelector('[name="introeditor[text]"]').value;assert.equal(key(text(intro)),key(text(spec.prompt)),'Activity prompt was lost or changed');
   assert.doesNotMatch(intro,/tenlamilim|themed\d|#B26224/iu);
   const report={unit:r.unit,lesson:r.lessonNumber,cmid,type:spec.type,promptVerified:true};
   if(spec.type==='choice'){
    const options=[...form.querySelectorAll('[name]')].filter(e=>/^option\[\d+\]$/u.test(e.name)&&e.value.trim()).map(e=>e.value);
    assert.deepEqual(options.map(key),spec.options.map(key),'Choice options changed');
    const expected=choiceAllowsMultiple(spec.prompt)?'1':'0',current=form.querySelector('[name=allowmultiple]').value;
    if(current!==expected){
     assert.ok(apply,'Source permits multiple selections but the setting is incorrect');
     const backup=path.join(root,'live',`activity-${cmid}.before.html`);if(!fs.existsSync(backup))fs.writeFileSync(backup,form.outerHTML);
     const data=serialize(form);data.set('allowmultiple',expected);
     const response=await context.post(form.action,{form:Object.fromEntries(data)});assert.ok(response.ok());
     form=await readForm(context,url);assert.equal(form.querySelector('[name=allowmultiple]').value,expected);assert.equal(form.querySelector('[name="introeditor[text]"]').value,intro);
     report.correctedMultipleSelection=true;
    }
    report.allowMultiple=expected==='1';report.options=options.length;
   }
   reports.push(report);console.log(JSON.stringify(report));
  }
  xdom.window.close();
 }
 fs.writeFileSync(path.join(base,'activities-qa.json'),JSON.stringify(reports,null,2));
}finally{await context.dispose();}
