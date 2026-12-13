import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
const root='output/qa/live/halacha-transfer-2026-10-19',results=[];
const doc=new JSDOM('<body/>').window.document;
const key=html=>{doc.body.innerHTML=html??'';return doc.body.textContent.normalize('NFD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');};
for(const r of JSON.parse(fs.readFileSync(path.join(root,'preparation-report.json')))){
 const dir=path.join(root,r.unit),file=path.join(dir,'live',`lesson-${r.lessonNumber}.question-forms.json`);if(!fs.existsSync(file))continue;
 const forms=JSON.parse(fs.readFileSync(file)),dom=new JSDOM(JSON.parse(fs.readFileSync(path.join(dir,'prepared',`lesson-${r.lessonNumber}.render.json`))).moduleXml,{contentType:'text/xml'});
 const xml=dom.window.document,counts={};
 for(const q of forms){
  const expected=[...xml.querySelectorAll('question')].find(e=>e.querySelector('name > text')?.textContent===q.questionName);assert.ok(expected);
  const type=expected.getAttribute('type'),fields=new Map(q.fields.map(f=>[f.name,f.value]));
  if(type==='multichoice'){
   const answers=[...expected.querySelectorAll('answer')];
   const actual=q.fields.filter(f=>/^answer\[\d+\]\[text\]$/u.test(f.name)&&f.value.trim());assert.equal(actual.length,answers.length,q.questionName);
   for(const [i,a]of answers.entries()){
    assert.equal(key(fields.get(`answer[${i}][text]`)),key(a.querySelector('text').textContent),q.questionName);
    assert.ok(Math.abs(Number(fields.get(`fraction[${i}]`))-Number(a.getAttribute('fraction'))/100)<0.000001,q.questionName+' fraction');
   }
   assert.equal(fields.get('single'),expected.querySelector('single')?.textContent==='true'?'1':'0');
  }
  if(type==='matching'){
   const pairs=[...expected.querySelectorAll('subquestion')];
   for(const [i,pair]of pairs.entries()){
    assert.equal(key(fields.get(`subquestions[${i}][text]`)),key(pair.querySelector(':scope > text').textContent),q.questionName+' matching prompt');
    assert.equal(key(fields.get(`subanswers[${i}]`)),key(pair.querySelector('answer > text').textContent),q.questionName+' matching answer');
   }
  }
  for(const field of ['introduction','responsetemplate']){
   const text=expected.querySelector(`${field} > text`)?.textContent;
   if(text?.trim())assert.equal(key(fields.get(`${field}[text]`)),key(text),q.questionName+' '+field);
  }
  if(['wordselect','gapfill'].includes(type)){
   const expectedText=expected.querySelector('questiontext > text').textContent,actualText=fields.get('questiontext[text]');
   const words=html=>[...keyBrackets(html).matchAll(/\[([^\[\]]+)\]/gu)].map(m=>key(m[1]));
   assert.deepEqual(words(actualText),words(expectedText),q.questionName+' selection/gap key');
  }
  counts[type]=(counts[type]??0)+1;
 }
 const result={unit:r.unit,lesson:r.lessonNumber,checked:forms.length,expected:r.renderedQuestions,counts};results.push(result);console.log(JSON.stringify(result));dom.window.close();
}
function keyBrackets(html){doc.body.innerHTML=html??'';return doc.body.textContent;}
fs.writeFileSync(path.join(root,'native-answers-qa.json'),JSON.stringify(results,null,2));
