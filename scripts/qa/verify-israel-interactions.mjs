import assert from 'node:assert/strict';
import {JSDOM,VirtualConsole} from 'jsdom';
import {load,save} from './israel-mitzvot-transfer.mjs';
import {contextForMoodle} from './audit-berakhot-review.mjs';
const origin='https://artzi.lms.education.gov.il',c=await contextForMoodle(),sampled=new Set(),results=[];
const clean=html=>new JSDOM(html).window.document.body.textContent.replace(/\s+/gu,' ').trim();
async function responseDoc(r){assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);assert.equal(new URL(r.url()).pathname,'/question/bank/previewquestion/preview.php');return new JSDOM(await r.text(),{url:r.url(),virtualConsole:new VirtualConsole()}).window.document;}
async function submit(button){
 assert.ok(button&&!button.disabled);const form=button.closest('form');assert.equal(new URL(form.action).pathname,'/question/bank/previewquestion/preview.php');assert.equal(new URL(form.action).origin,origin);
 const values=new URLSearchParams();for(const e of form.querySelectorAll('input[name],select[name],textarea[name]')){if(e.disabled||['submit','button','reset','file'].includes(e.type)||['radio','checkbox'].includes(e.type)&&!e.checked)continue;values.append(e.name,e.value);}values.set(button.name,button.value);
 return responseDoc(await c.post(form.action,{data:values.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'}}));
}
try{
 for(const n of [1,2]){
  const ledger=load(`live/lesson-${n}.ledger.json`),forms=load(`live/lesson-${n}.question-forms.json`),r=await c.get(`${origin}/mod/moeworksheets/edit.php?cmid=${ledger.cmid}`),d=new JSDOM(await r.text(),{url:r.url()}).window.document;
  for(const slot of d.querySelectorAll('li.slot')){
   const type=[...slot.classList].find(t=>t.startsWith('qtype_'));if(['qtype_description','qtype_essayautograde','qtype_moemarker'].includes(type))continue;
   const url=slot.querySelector('a.preview').href,qid=new URL(url).searchParams.get('id');assert.equal(new URL(url).searchParams.get('behaviour'),'interactive');let doc=await responseDoc(await c.get(url));
   assert.match(clean(doc.querySelector('.que .info').innerHTML),/נסיונות מותרים\s*:\s*2/u);
   const result={lesson:n,qid,type,allowedAttempts:2};
   if(['qtype_match','qtype_gapfill','qtype_multichoice'].includes(type)&&!sampled.has(type)){
    sampled.add(type);const q=forms.find(q=>String(q.questionId)===qid);assert.ok(q);const value=name=>q.fields.find(f=>f.name===name)?.value??'';
    const answers=q.fields.filter(f=>/^subquestions\[\d+\]\[text\]$/u.test(f.name)&&clean(f.value)).map(f=>({prompt:clean(f.value),answer:clean(value(`subanswers[${f.name.match(/\d+/u)[0]}]`))}));
    const wrongChoice=q.fields.find(f=>/^answer\[\d+\]\[text\]$/u.test(f.name)&&clean(f.value)&&Number(value(`fraction[${f.name.match(/\d+/u)[0]}]`))<=0);
    const wrong=d=>{
     const area=d.querySelector('.que');
     if(type==='qtype_match'){
      for(const s of area.querySelectorAll('select')){const prompt=clean(s.closest('tr').querySelector('td').innerHTML),correct=answers.find(a=>a.prompt===prompt)?.answer;assert.ok(correct);const o=[...s.options].find(o=>o.value&&o.value!=='0'&&clean(o.textContent)!==correct);assert.ok(o);s.value=o.value;}
     }else if(type==='qtype_gapfill'){
      const inputs=[...area.querySelectorAll('input[type=text]')],selects=[...area.querySelectorAll('select')];assert.ok(inputs.length||selects.length);for(const input of inputs)input.value='QA incorrect response';for(const select of selects)select.value=[...select.options].find(o=>o.value)?.value;
     }else{
      assert.ok(wrongChoice);const expected=clean(wrongChoice.value),control=[...area.querySelectorAll('input[type=radio],input[type=checkbox]')].find(i=>{const label=d.getElementById(i.getAttribute('aria-labelledby'))??[...area.querySelectorAll('label')].find(l=>l.htmlFor===i.id);return label&&clean(label.innerHTML).endsWith(expected);});assert.ok(control);control.checked=true;
     }
    };
    wrong(doc);doc=await submit(doc.querySelector('.que [name$="_-submit"]'));assert.ok(doc.querySelector('.que [name$="_-tryagain"]:not([disabled])'));
    doc=await submit(doc.querySelector('.que [name$="_-tryagain"]'));wrong(doc);doc=await submit(doc.querySelector('.que [name$="_-submit"]'));
    assert.equal(doc.querySelectorAll('.que [name$="_-tryagain"]:not([disabled]),.que [name$="_-submit"]:not([disabled])').length,0);result.secondAttemptAllowed=true;result.thirdAttemptBlocked=true;
   }
   results.push(result);save('live/interaction-verification.json',results);console.log(JSON.stringify(result));
  }
 }
 assert.equal(sampled.size,3);assert.equal(results.length,26);console.log(JSON.stringify({closedPreviews:results.length,endToEndSamples:sampled.size,realStudentAttemptsSubmitted:0}));
}finally{await c.dispose();}
