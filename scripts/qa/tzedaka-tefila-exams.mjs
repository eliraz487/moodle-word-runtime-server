import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { contextForMoodle,readForm,serialize } from './audit-berakhot-review.mjs';
import { root,units,load,save,origin,parse,plain,value,compact,documentAt,slots } from './tzedaka-tefila-review.mjs';

const key=t=>String(t??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const escape=t=>String(t).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const runId=process.env.UNIT_REVIEW_RUN_ID??'20261029';
function questionHtml(text,index){return `<div dir="rtl" style="font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;color:#1e3a5f;direction:rtl;text-align:right;"><div style="display:flex;align-items:flex-start;gap:6px;"><strong style="flex:0 0 auto;">${index+1}.</strong><div style="flex:1;min-width:0;">${text.split(/\n+/u).map(t=>`<p style="margin:0 0 12px;">${escape(t)}</p>`).join('')}</div></div></div>`;}
function plan(){
  const report=[];
  const doc=load('source/tzedaka-exams.json');const fromDoc={};let lesson=0,current;
  for(const p of doc.paragraphs){const text=p.text.trim();if(/^\d$/u.test(text)){lesson=Number(text);current=undefined;}
    else if(text==='[שאלה פתוחה]'){current=[];(fromDoc[lesson]??=[]).push(current);}
    else if(current&&text)current.push(text.replaceAll('\v','\n'));
  }
  for(const [unit,config]of Object.entries(units))for(let lesson=1;lesson<=config.cmids.length;lesson++){
    const live=load(`before/${unit}-${lesson}.json`),source=load(`source/${unit}-${lesson}.parsed.json`);
    const sourceQuestions=source.pages.at(-1).questions;assert.ok(sourceQuestions.length);
    const prompts=unit==='tzedaka'?fromDoc[lesson].map(lines=>lines.join('\n')):sourceQuestions.map(q=>q.questionText.split(/\nסיכום\s*:/u)[0].trim());
    assert.equal(prompts.length,sourceQuestions.length,'Exam document/source count mismatch');
    const existing=live.questions.filter(q=>q.page===live.slots.at(-1).page&&q.type!=='qtype_description'&&prompts.some(text=>key(plain(value(q.fields,'questiontext[text]'))).includes(key(text))||key(text).includes(key(plain(value(q.fields,'questiontext[text]')).replace(/^\d+\.\s*/u,'')))));
    if(unit==='tefila'&&lesson>=3)assert.equal(existing.length,prompts.length,'All existing final exam questions must be identified');
    const questions=prompts.map((text,index)=>{
      const old=existing[index];let html=questionHtml(text,index);
      if(old){const d=parse(value(old.fields,'questiontext[text]'));const number=[...d.querySelectorAll('strong')].find(e=>/^\d+\.$/u.test(e.textContent.trim()));if(number)number.textContent=`${index+1}.`;html=d.body.innerHTML;d.defaultView.close();}
      assert.ok(!/draftfile\.php|pluginfile\.php|<img\b/iu.test(html),'Copying a file-bearing question requires native file migration');
      return {index,text,html,kind:old?.type.replace(/^qtype_/u,'')??'essay',mark:old?.maxmark??'5',sourceSlot:old?.slot,sourceFields:old?.fields};
    });
    report.push({unit,lesson,worksheetCmid:live.cmid,section:config.section,name:`${lesson}. ${source.meta.lessonName} – שאלות בגרות (${config.name})`,visible:value(live.settings,'visible'),questions});
  }
  save('exam-plan.json',report);console.log(JSON.stringify(report.map(e=>({unit:e.unit,lesson:e.lesson,questions:e.questions.length,remove:e.questions.flatMap(q=>q.sourceSlot?[q.sourceSlot]:[])}))));
}
function quizQuestions(d){return [...d.querySelectorAll('li.slot')].map(e=>{const a=e.querySelector('.activityinstance a[href*="question.php"]');return {slot:e.id,qid:new URL(a.href).searchParams.get('id'),url:a.href,maxmark:new URL(e.querySelector('a.preview').href).searchParams.get('maxmark')};});}
function assertSaved(d){assert.ok(!d.querySelector('form.mform'),'Native form validation failed');assert.ok(!d.querySelector('.alert-danger,.errorbox'),'Native Moodle error');}
async function postForm(context,form,params=serialize(form)){
  const r=await context.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});
  const html=await r.text();
  if(!r.ok()||new URL(r.url()).origin!==origin){save('inspect/exam-save-error.json',{status:r.status(),path:new URL(r.url()).pathname,html,parameters:[...params].map(([name,value])=>({name,value:/sess|itemid|filemanager|password/u.test(name)?'[redacted]':value}))});throw new Error(`Save request failed: HTTP ${r.status()} ${new URL(r.url()).pathname}`);}
  const d=parse(html,r.url());return d;
}
async function create(context){
  const only=process.env.UNIT_ONLY;const ledgerFile='exams/ledger.json';const ledger=fs.existsSync(path.join(root,ledgerFile))?load(ledgerFile):[];
  const template=await readForm(context,`${origin}/course/modedit.php?update=1848554&return=1`);const templateFields=compact(template);template.ownerDocument.defaultView.close();
  for(const plan of load('exam-plan.json')){
    if(only&&only!==`${plan.unit}:${plan.lesson}`)continue;
    let state=ledger.find(e=>e.unit===plan.unit&&e.lesson===plan.lesson);
    if(!state){
      const section=await documentAt(context,`${origin}/course/view.php?id=16845&section=${plan.section}`);
      assert.ok(![...section.querySelectorAll('a[href*="/mod/quiz/view.php"]')].some(a=>a.textContent.trim()===plan.name),'Existing exam must be adopted explicitly, never duplicated');
      const beforemod=section.querySelector('a[href*="/mod/choice/view.php"],a[href*="/mod/stickynotes/view.php"],a[href*="/mod/wordcloud/view.php"],a[href*="/mod/forum/view.php"]');
      assert.ok(beforemod);const beforeId=new URL(beforemod.href).searchParams.get('id');section.defaultView.close();
      const form=await readForm(context,`${origin}/course/modedit.php?add=quiz&type&course=16845&section=${plan.section}&return=0&beforemod=${beforeId}`);
      const params=serialize(form);
      for(const f of templateFields){
        if(f.type==='select-multiple')continue;
        if(/^(name|introeditor|gradecat|cmidnumber|visible|groupmode|groupingid|availability|completionexpected|timeopen|timeclose|timelimit|feedbacktext)/u.test(f.name))continue;
        if(![...form.elements].some(e=>e.name===f.name&&e.type!=='hidden'))continue;
        if(f.type==='radio'){if(f.checked)params.set(f.name,f.value);}
        else if(f.type==='checkbox'){if(f.checked)params.set(f.name,f.value);else params.delete(f.name);}
        else params.set(f.name,f.value);
      }
      params.set('name',plan.name);params.set('visible','0');params.set('gradecat','0');
      if(plan.questionsPerPage!==undefined)params.set('questionsperpage',String(plan.questionsPerPage));
      params.set('introeditor[text]',`<div dir="rtl" style="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;text-align:right;"><p>ענו על שאלות הבגרות בנושא ${escape(load(`source/${plan.unit}-${plan.lesson}.parsed.json`).meta.lessonName)}.</p></div>`);
      const d=await postForm(context,form,params);assertSaved(d);const url=new URL(d.URL);let cmid=url.pathname.includes('/mod/quiz/')?url.searchParams.get('id'):null;d.defaultView.close();form.ownerDocument.defaultView.close();
      if(!cmid){const course=await documentAt(context,`${origin}/course/view.php?id=16845&section=${plan.section}`);const links=[...course.querySelectorAll('a[href*="/mod/quiz/view.php"]')].filter(a=>a.textContent.trim()===plan.name);assert.equal(links.length,1);cmid=new URL(links[0].href).searchParams.get('id');course.defaultView.close();}
      assert.ok(/^\d+$/u.test(cmid));state={unit:plan.unit,lesson:plan.lesson,name:plan.name,cmid,questions:[],createdAt:new Date().toISOString()};ledger.push(state);save(ledgerFile,ledger);console.log(JSON.stringify({createdQuiz:cmid,unit:plan.unit,lesson:plan.lesson}));
    }
    for(const q of plan.questions){
      if(state.questions.some(item=>item.index===q.index))continue;
      const edit=await documentAt(context,`${origin}/mod/quiz/edit.php?cmid=${state.cmid}`);const before=quizQuestions(edit);
      assert.equal(before.length,state.questions.length,'Unexpected live questions, stop instead of creating duplicates');
      const add=edit.querySelector('a.addquestion[href*="category="]');assert.ok(add);const params=new URL(add.href).searchParams;
      const url=new URL('/question/bank/editquestion/question.php',origin);
      for(const name of ['returnurl','cmid','category','addonpage','appendqnumstring'])if(params.has(name))url.searchParams.set(name,params.get(name));
      url.searchParams.set('qtype',q.kind);url.searchParams.set('courseid','16845');edit.defaultView.close();
      const form=await readForm(context,url.href),payload=serialize(form);
      if(q.sourceFields)for(const f of q.sourceFields){
        if(f.type==='select-multiple')continue;
        if(['name','questiontext[text]','idnumber'].includes(f.name)||/category/u.test(f.name))continue;
        if(![...form.elements].some(e=>e.name===f.name))continue;
        if(f.type==='checkbox'){if(f.checked)payload.set(f.name,f.value);else payload.delete(f.name);}
        else if(f.type==='radio'){if(f.checked)payload.set(f.name,f.value);}
        else payload.set(f.name,f.value);
      }
      payload.set('name',q.name??`${q.displayNumber??q.index+1}. ${load(`source/${plan.unit}-${plan.lesson}.parsed.json`).meta.lessonName} – שאלת בגרות`);
      payload.set('questiontext[text]',q.html);payload.set('defaultmark',q.mark);payload.set('idnumber',`review-${runId}-${plan.unit}-${plan.lesson}-exam-${q.index+1}`);
      if(!q.sourceFields&&q.kind!=='description'){payload.set('responseformat','editor');payload.set('responserequired','1');payload.set('responsefieldlines','5');payload.set('responsetemplate[text]','');payload.set('graderinfo[text]','');}
      const saved=await postForm(context,form,payload);assertSaved(saved);saved.defaultView.close();form.ownerDocument.defaultView.close();
      const after=await documentAt(context,`${origin}/mod/quiz/edit.php?cmid=${state.cmid}`);const created=quizQuestions(after).filter(q=>!before.some(old=>old.slot===q.slot));assert.equal(created.length,1);after.defaultView.close();
      const check=await readForm(context,created[0].url);assert.equal(plain(check.querySelector('[name="questiontext[text]"]').value),plain(q.html));assert.equal(Number(created[0].maxmark),Number(q.mark));
      state.questions.push({...created[0],index:q.index,fields:compact(check)});check.ownerDocument.defaultView.close();save(ledgerFile,ledger);
      console.log(JSON.stringify({quiz:state.cmid,question:q.index+1,mark:q.mark}));
    }
    assert.equal(state.questions.length,plan.questions.length);state.complete=true;save(ledgerFile,ledger);
  }
}
async function finalize(context){
  const plans=load('exam-plan.json'),ledger=load('exams/ledger.json'),visual=load('exams/preview-verification.json');
  assert.equal(ledger.length,plans.length);assert.equal(visual.length,plans.length);
  const receipts=fs.existsSync(path.join(root,'exams/detach-receipts.json'))?load('exams/detach-receipts.json'):[];
  for(const plan of plans){
    const state=ledger.find(e=>e.unit===plan.unit&&e.lesson===plan.lesson);assert.ok(state.complete);
    assert.ok(visual.some(v=>v.cmid===state.cmid&&v.nativePromptEquality&&v.questions.length===plan.questions.length));
    const quiz=await documentAt(context,`${origin}/mod/quiz/edit.php?cmid=${state.cmid}`);const copied=quizQuestions(quiz);assert.equal(copied.length,plan.questions.length);
    for(const [i,q]of copied.entries()){
      const form=await readForm(context,q.url),current=compact(form),expected=plan.questions[i];
      assert.equal(plain(value(current,'questiontext[text]')),plain(expected.html));assert.equal(Number(q.maxmark),Number(expected.mark));
      if(expected.sourceFields)for(const field of expected.sourceFields.filter(f=>f.type!=='select-multiple'&&!['name','idnumber','questiontext[text]'].includes(f.name))){
        const actual=current.find(f=>f.name===field.name);if(actual)assert.equal(actual.checked??actual.value,field.checked??field.value,`Preserve grading and response field ${field.name}`);
      }
      form.ownerDocument.defaultView.close();
    }
    quiz.defaultView.close();
    const sourceSlots=plan.questions.flatMap(q=>q.sourceSlot?[q.sourceSlot]:[]);
    if(!sourceSlots.length||receipts.some(r=>r.cmid===plan.worksheetCmid))continue;
    const attempts=await documentAt(context,`${origin}/mod/moeworksheets/report.php?id=${plan.worksheetCmid}&mode=overview`);
    assert.ok(/ניסיונות מענה:\s*0/u.test(attempts.querySelector('#region-main').textContent),'Existing student attempts require an explicit migration policy');attempts.defaultView.close();
    const edit=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${plan.worksheetCmid}`);const before=slots(edit);
    assert.ok(sourceSlots.every(slot=>before.some(q=>q.slot===slot)),'Original exam slots changed');
    assert.ok(load('summary-receipts.json').some(s=>s.cmid===plan.worksheetCmid),'Keep lesson summary before removing final questions');
    const html=edit.documentElement.outerHTML;const ajaxMatch=html.match(/"ajaxurl":"([^"]+)"/u),id=html.match(/"moeworksheetsid":"(\d+)"/u)?.[1];assert.ok(ajaxMatch&&id);
    const ajax=new URL(JSON.parse(`"${ajaxMatch[1]}"`),origin);assert.equal(ajax.origin,origin);
    const sesskey=edit.querySelector('input[name=sesskey]')?.value??html.match(/[?&]sesskey=([a-zA-Z0-9]+)/u)?.[1];assert.ok(sesskey);edit.defaultView.close();
    for(const slot of sourceSlots){
      const response=await context.post(ajax.href,{form:{sesskey,courseid:'16845',moeworksheetsid:id,class:'resource',field:'deletemultiple',ids:slot.replace('slot-','')},timeout:120000});assert.ok(response.ok());
    }
    const after=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${plan.worksheetCmid}`);const remaining=slots(after);after.defaultView.close();
    assert.deepEqual(remaining.map(q=>[q.slot,q.page,q.maxmark]),before.filter(q=>!sourceSlots.includes(q.slot)).map(q=>[q.slot,q.page,q.maxmark]));
    const finalPage=Math.max(...remaining.map(q=>q.page)),url=`${origin}/mod/moeworksheets/connect.php?cmid=${plan.worksheetCmid}&page=${finalPage}`;
    const d=await documentAt(context,url),form=d.querySelector('[name=contents]').form,oldContent=form.querySelector('[name=contents]').value;
    const params=serialize(form);params.set('contents','0');const result=await postForm(context,form,params);assertSaved(result);result.defaultView.close();d.defaultView.close();
    const check=await documentAt(context,url);assert.equal(check.querySelector('[name=contents]').value,'0');check.defaultView.close();
    receipts.push({unit:plan.unit,lesson:plan.lesson,cmid:plan.worksheetCmid,quizCmid:state.cmid,removedSlots:sourceSlots,oldContentDetachedNotDeleted:oldContent,remainingSlots:remaining,studentAttempts:0,bankQuestionsDeleted:0});save('exams/detach-receipts.json',receipts);
    console.log(JSON.stringify({worksheet:plan.worksheetCmid,exam:state.cmid,detached:sourceSlots.length,originalBankQuestionsPreserved:true}));
  }
  save('exams/verification.json',ledger.map(state=>({unit:state.unit,lesson:state.lesson,cmid:state.cmid,questions:state.questions.length,verified:true})));
}
const mode=process.argv[2];
if(mode==='plan')plan();
else if(mode==='recover-partial'){
  const context=await contextForMoodle();try{
    const ledger=load('exams/ledger.json'),state=ledger.find(e=>e.unit==='tefila'&&e.lesson===3);assert.equal(state.questions.length,0);
    const p=load('exam-plan.json').find(e=>e.unit===state.unit&&e.lesson===state.lesson),q=p.questions[0];
    const d=parse(load('inspect/partial-exam-bank.json').html);const link=[...d.querySelectorAll('a[href*="addquestion="]')].find(a=>a.closest('tr').textContent.includes('review-20261029-tefila-3-exam-1'));assert.ok(link);
    const url=new URL(link.href);assert.equal(url.origin,origin);assert.equal(url.searchParams.get('cmid'),state.cmid);
    const qid=url.searchParams.get('addquestion'),form=await readForm(context,`${origin}/question/bank/editquestion/question.php?cmid=${state.cmid}&id=${qid}`);
    const current=compact(form);assert.equal(plain(value(current,'questiontext[text]')),plain(q.html));assert.equal(value(current,'defaultmark'),q.mark);
    for(const f of q.sourceFields.filter(f=>f.type!=='select-multiple'&&!['name','idnumber','questiontext[text]'].includes(f.name))){const actual=current.find(a=>a.name===f.name);if(actual)assert.equal(actual.checked??actual.value,f.checked??f.value,`Partial copy field ${f.name}`);}
    form.ownerDocument.defaultView.close();const added=await documentAt(context,url.href);const slot=quizQuestions(added).find(e=>e.qid===qid);assert.ok(slot);added.defaultView.close();
    state.questions.push({...slot,index:0,fields:current});save('exams/ledger.json',ledger);console.log(JSON.stringify({recoveredQuestion:qid,quiz:state.cmid,noDuplicateCreated:true}));
  }finally{await context.dispose();}
}
else if(mode==='create'){const context=await contextForMoodle();try{await create(context);}finally{await context.dispose();}}
else if(mode==='finalize'){const context=await contextForMoodle();try{await finalize(context);}finally{await context.dispose();}}
else throw new Error('Modes: plan, create');
