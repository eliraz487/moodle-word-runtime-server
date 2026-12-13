import assert from 'node:assert/strict';
import fs from 'node:fs';
import {contextForMoodle,readForm,fields} from './audit-berakhot-review.mjs';
import {read,save,root} from './mishna-detailed-review.mjs';
import {parse,slots,origin,value} from './mishna-cross-unit-review.mjs';
import {textOf} from './mishna-cross-unit-format.mjs';

const c=await contextForMoodle(),results=fs.existsSync(`${root}/native-qa.json`)?read('native-qa.json'):[];
async function page(url){const r=await c.get(url);assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);return parse(await r.text(),r.url());}
async function preview(cmid,slot){const d=await page(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`),q=slots(d).find(q=>q.slot===slot);assert.ok(q);d.defaultView.close();const p=await page(q.previewUrl);assert.equal(new URL(p.URL).pathname,'/question/bank/previewquestion/preview.php');return{q,p};}
async function submit(d){
 const button=d.querySelector('.que [name$="_-submit"]');assert.ok(button&&!button.disabled,'Native check button must be available');const f=button.form;assert.equal(new URL(f.action).pathname,'/question/bank/previewquestion/preview.php');
 const data=new URLSearchParams();for(const e of f.querySelectorAll('input[name],select[name],textarea[name]')){if(e.disabled||['submit','file','button','reset'].includes(e.type)||(['checkbox','radio'].includes(e.type)&&!e.checked))continue;data.append(e.name,e.value);}data.set(button.name,button.value);
 const r=await c.post(f.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'}});assert.ok(r.ok());assert.equal(new URL(r.url()).pathname,'/question/bank/previewquestion/preview.php');return parse(await r.text(),r.url());
}
try{
 for(const receipt of read('field-receipts.json').filter(r=>r.kind==='question'&&r.reasons.includes('one-attempt-for-binary-knowledge'))){
  if(results.some(r=>r.cmid===receipt.cmid&&r.slot===receipt.slot&&r.retryBlocked))continue;
  const {q,p}=await preview(receipt.cmid,receipt.slot),form=await readForm(c,q.url),ff=fields(form);form.ownerDocument.defaultView.close();
  assert.match(textOf(p.querySelector('.que .info').innerHTML),/נסיונות מותרים\s*:\s*1/u,`One attempt at runtime: ${receipt.cmid} ${receipt.slot}`);
  if(q.type==='qtype_match'){
   for(const select of p.querySelectorAll('.que select')){const prompt=textOf(select.closest('tr').querySelector('td').innerHTML),field=ff.find(f=>/^subquestions\[\d+\]\[text\]$/u.test(f.name)&&textOf(f.value)===prompt);assert.ok(field);const answer=value(ff,`subanswers[${field.name.match(/\d+/u)[0]}]`),wrong=[...select.options].find(o=>o.value&&o.value!=='0'&&textOf(o.textContent)!==answer);assert.ok(wrong);select.value=wrong.value;}
  }else{
   const wrong=ff.find(f=>/^answer\[\d+\]\[text\]$/u.test(f.name)&&textOf(f.value)&&Number(value(ff,`fraction[${f.name.match(/\d+/u)[0]}]`))===0);assert.ok(wrong);
   const input=[...p.querySelectorAll('.que input[type=radio]')].find(e=>{const label=p.getElementById(e.getAttribute('aria-labelledby'))??[...p.querySelectorAll('label')].find(l=>l.htmlFor===e.id);return label&&textOf(label.innerHTML).endsWith(textOf(wrong.value));});assert.ok(input);input.checked=true;
  }
  const checked=await submit(p);assert.equal(checked.querySelectorAll('.que [name$="_-tryagain"]:not([disabled]),.que [name$="_-submit"]:not([disabled])').length,0,'A second attempt must not be available');
  const result={cmid:receipt.cmid,slot:receipt.slot,type:q.type,allowedAttempts:1,wrongResponseChecked:true,retryBlocked:true};results.push(result);save('native-qa.json',results);console.log(JSON.stringify(result));p.defaultView.close();checked.defaultView.close();
 }
 for(const item of (fs.existsSync(`${root}/type-receipts.json`)?read('type-receipts.json'):[]).filter(r=>r.kind==='gapfill'))for(const correct of [true,false]){
  if(results.some(r=>r.slot===item.newSlot&&r.correctResponse===correct&&r.gradingVerified))continue;
  const {q,p}=await preview(item.cmid,item.newSlot),inputs=[...p.querySelectorAll('.que input[type=text]')];assert.equal(inputs.length,1);assert.equal(p.querySelectorAll('.que .draghome,.que .gapfill_drop,.que .gapfill_select,.que select').length,0,'No word bank or option selector');inputs[0].value=correct?item.answer:'תשובתבדיקהשגויה';
  const checked=await submit(p),que=checked.querySelector('.que');assert.ok(que.classList.contains(correct?'correct':'incorrect')||que.querySelector(correct?'.correct':'.incorrect'),'Native answer key grading');assert.equal(checked.querySelectorAll('.que [name$="_-tryagain"]:not([disabled])').length,0);
  results.push({cmid:item.cmid,slot:item.newSlot,kind:'one-word-gapfill',correctResponse:correct,noWordBank:true,gradingVerified:true});save('native-qa.json',results);console.log(JSON.stringify(results.at(-1)));p.defaultView.close();checked.defaultView.close();
 }
 for(const item of read('field-receipts.json').filter(r=>r.reasons.includes('do-not-create-gaps-inside-author-names'))){
  if(results.some(r=>r.slot===item.slot&&r.authorNamePreserved&&r.gradingVerified))continue;
  const {q,p}=await preview(item.cmid,item.slot),f=await readForm(c,q.url),ff=fields(f);f.ownerDocument.defaultView.close();
  const html=value(ff,'questiontext[text]'),answers=[...textOf(html).matchAll(/\[([^\]]+)\]/gu)].map(m=>m[1]),inputs=[...p.querySelectorAll('.que input[type=text]')];assert.equal(q.type,'qtype_gapfill');assert.equal(inputs.length,answers.length);assert.ok(!html.includes('שמו[אל]'));assert.ok(textOf(p.querySelector('.qtext').innerHTML).includes('מדרש שמואל'));
  assert.match(textOf(p.querySelector('.que .info').innerHTML),/נסיונות מותרים\s*:\s*2/u,'Non-binary gapfill keeps two attempts');
  inputs.forEach((input,i)=>{input.value=answers[i];});const checked=await submit(p),que=checked.querySelector('.que');assert.ok(que.classList.contains('correct'),'Every intended gap must be graded correct');
  const result={cmid:item.cmid,slot:item.slot,kind:'gap-word-boundary',gaps:answers.length,authorNamePreserved:true,allowedAttempts:2,gradingVerified:true};results.push(result);save('native-qa.json',results);console.log(JSON.stringify(result));p.defaultView.close();checked.defaultView.close();
 }
}finally{await c.dispose();}
