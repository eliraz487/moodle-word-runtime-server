import assert from 'node:assert/strict';
import path from 'node:path';
import { contextForMoodle,readForm } from './audit-berakhot-review.mjs';
import { units,root,load,save,origin,documentAt,slots,compact,value,plain,parse } from './tzedaka-tefila-review.mjs';

const reportDir=`follow-up-${new Date().toISOString().replaceAll(':','-')}`;
const textKey=html=>plain(html).replace(/^\s*(?:(?:\d+|[א-ת])\s*[.)]\s*)+/u,'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const context=await contextForMoodle(),report=[];
try{
  for(const [unit,config]of Object.entries(units))for(let lesson=1;lesson<=config.cmids.length;lesson++){
    const before=load(`after/${unit}-${lesson}.json`),cmid=config.cmids[lesson-1];
    const edit=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`),current=slots(edit);edit.defaultView.close();
    const questions=[],readBack=[];
    for(const q of current){
      const cached=before.questions.find(old=>old.slot===q.slot&&old.qid===q.qid);
      if(!cached||q.type==='qtype_moemarker'||q.page===current.at(-1).page){
        const form=await readForm(context,q.url);const item={...q,fields:compact(form)};form.ownerDocument.defaultView.close();questions.push(item);readBack.push(q.slot);
      }else questions.push({...cached,...q});
    }
    const plan=load('exam-plan.json').find(p=>p.unit===unit&&p.lesson===lesson),quiz=load('exams/ledger.json').find(p=>p.unit===unit&&p.lesson===lesson);
    const quizEdit=await documentAt(context,`${origin}/mod/quiz/edit.php?cmid=${quiz.cmid}`);
    const quizSlots=[...quizEdit.querySelectorAll('li.slot')].map(e=>({slot:e.id,url:e.querySelector('.activityinstance a[href*="question.php"]').href}));quizEdit.defaultView.close();
    assert.equal(quizSlots.length,plan.questions.length);
    const quizQuestions=[];
    for(const [index,q]of quizSlots.entries()){
      const form=await readForm(context,q.url),fields=compact(form);form.ownerDocument.defaultView.close();
      assert.equal(textKey(value(fields,'questiontext[text]')),textKey(plan.questions[index].html),'Exam question changed since transfer');
      quizQuestions.push({...q,fields});
    }
    const duplicates=[];
    for(const q of questions){const key=textKey(value(q.fields,'questiontext[text]'));
      for(const [index,exam]of quizQuestions.entries()){
        if(plan.questions[index].kind==='description')continue;
        const target=textKey(value(exam.fields,'questiontext[text]'));
        if(target.length>30&&(key.includes(target)||(target.includes(key)&&key.length>0.85*target.length)))duplicates.push({slot:q.slot,page:q.page,examQuestion:index+1,text:plain(value(q.fields,'questiontext[text]'))});
      }
    }
    const markerHeadings=questions.filter(q=>q.type==='qtype_moemarker').map(q=>{
      const d=parse(value(q.fields,'questiontext[text]'));const headings=[...d.querySelectorAll('.word-toshba-segment-title,.word-toshba-section-title')].map(e=>plain(e.outerHTML));d.defaultView.close();
      return {slot:q.slot,page:q.page,qid:q.qid,headings,present:headings.length>0};
    });
    const item={unit,lesson,cmid,quizCmid:quiz.cmid,worksheetQuestions:questions.length,examQuestions:plan.questions.filter(q=>q.kind!=='description').length,sourceDescriptions:plan.questions.filter(q=>q.kind==='description').length,duplicates,markerHeadings,
      currentSlotsMatchPreviousCheck:JSON.stringify(current.map(q=>[q.slot,q.page,q.qid,q.maxmark]))===JSON.stringify(before.slots.map(q=>[q.slot,q.page,q.qid,q.maxmark])),
      freshQuestionForms:readBack.length,questions,quizQuestions};
    save(`${reportDir}/${unit}-${lesson}.json`,item);report.push(item);
    console.log(JSON.stringify({unit,lesson,cmid,quizCmid:quiz.cmid,duplicates:duplicates.length,markers:markerHeadings.length,missingHeadings:markerHeadings.filter(m=>!m.present).length,questionFormsRead:readBack.length}));
  }
  const summary={courseId:16845,worksheets:report.length,exams:report.length,examQuestions:report.reduce((n,r)=>n+r.examQuestions,0),
    duplicates:report.flatMap(r=>r.duplicates),markerHeadings:report.flatMap(r=>r.markerHeadings),
    liveWorksheetSlotsUnchanged:report.every(r=>r.currentSlotsMatchPreviousCheck),writesToMoodle:0,readAt:new Date().toISOString()};
  save(`${reportDir}/summary.json`,summary);
  assert.equal(summary.duplicates.length,0,'An exam question is still attached to a worksheet');
  assert.ok(summary.markerHeadings.every(m=>m.present),'A coloring task lacks a styled source heading');
  console.log(JSON.stringify({passed:true,report:path.join(root,reportDir,'summary.json'),worksheets:summary.worksheets,examQuestions:summary.examQuestions,markerTasks:summary.markerHeadings.length,writesToMoodle:0}));
}finally{await context.dispose();}
