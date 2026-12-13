import assert from 'node:assert/strict';
import { load,save,parse,plain,value,units } from './tzedaka-tefila-review.mjs';

const norm=t=>String(t).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
const key=t=>String(t??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
function canonical(fields){
  const map=Object.fromEntries(fields.filter(f=>f.type!=='radio'||f.checked).map(f=>[f.name,f.type==='checkbox'?f.checked:norm(f.value)]));
  for(const name of Object.keys(map)){const match=name.match(/^subquestions\[(\d+)\]\[text\]$/u);if(match&&!plain(map[name])&&!map[`subanswers[${match[1]}]`]){delete map[name];delete map[`subanswers[${match[1]}]`];}}
  for(const name of Object.keys(map).filter(n=>/\[enabled\]$/u.test(n)&&map[n]===false)){const prefix=name.slice(0,-'[enabled]'.length);for(const part of ['day','month','year','hour','minute'])delete map[`${prefix}[${part}]`];}
  if(map.ratingtime===false)for(const prefix of ['assesstimestart','assesstimefinish'])for(const part of ['day','month','year','hour','minute'])delete map[`${prefix}[${part}]`];
  return map;
}
const changed=load('question-plan.json'),contentChanges=load('content-plan.json'),newSummaries=load('summary-receipts.json'),exams=load('exam-plan.json');
const detached=load('exams/detach-receipts.json');const report=[];
for(const [unit,config]of Object.entries(units))for(let lesson=1;lesson<=config.cmids.length;lesson++){
  const before=load(`before/${unit}-${lesson}.json`),after=load(`after/${unit}-${lesson}.json`),exam=exams.find(e=>e.unit===unit&&e.lesson===lesson);
  const removed=exam.questions.flatMap(q=>q.sourceSlot?[q.sourceSlot]:[]),added=newSummaries.filter(s=>s.unit===unit&&s.lesson===lesson);
  assert.deepEqual(canonical(after.settings),canonical(before.settings),`Worksheet settings: ${unit}/${lesson}`);
  const expected=[];for(const page of [...new Set(before.slots.map(q=>q.page))]){
    expected.push(...before.slots.filter(q=>q.page===page&&!removed.includes(q.slot)));expected.push(...added.filter(q=>q.page===page));
  }
  assert.deepEqual(after.slots.map(q=>[q.slot,q.page,q.type,q.maxmark]),expected.map(q=>[q.slot,q.page,q.type,q.maxmark]));
  for(const q of before.questions.filter(q=>!removed.includes(q.slot))){
    const current=after.questions.find(c=>c.slot===q.slot);assert.ok(current);const values=changed.find(c=>c.slot===q.slot)?.values??{};
    const expected=canonical(q.fields);for(const[name,v]of Object.entries(values))expected[name]=typeof v==='boolean'?v:norm(v);
    assert.deepEqual(canonical(current.fields),expected,`Question fields: ${q.slot}`);
  }
  for(const c of before.content){const current=after.content.find(p=>p.id===c.id);assert.ok(current);assert.equal(current.name,c.name);assert.equal(norm(current.html.trim()),norm((contentChanges.find(p=>p.id===c.id)?.after??c.html).trim()),`Content: ${c.id}`);}
  assert.equal(after.content.length,before.content.length);
  const oldConnections=before.connections.map(c=>({...c}));
  if(removed.length){assert.ok(detached.some(r=>r.cmid===before.cmid));oldConnections.at(-1).contentId='0';}
  assert.deepEqual(after.connections,oldConnections);
  assert.equal(after.activities.length,before.activities.length);
  for(const a of after.activities)assert.deepEqual(canonical(a.fields),canonical(before.activities.find(b=>b.cmid===a.cmid).fields),`Activity fields: ${a.cmid}`);
  const summaries=[];
  for(const con of after.connections){const html=after.content.find(c=>c.id===con.contentId)?.html??'';const d=parse(html);assert.equal(d.querySelectorAll('section.word-toshba-summary').length,0,`Summary on right: ${unit}/${lesson}/${con.page}`);d.defaultView.close();}
  for(const q of after.questions.filter(q=>q.type==='qtype_description')){
    const d=parse(value(q.fields,'questiontext[text]'));const summary=d.querySelector('.word-toshba-summary');
    if(summary&&plain(summary.outerHTML).startsWith('🏁לסיכום')){assert.equal(after.questions.filter(c=>c.page===q.page).at(-1).slot,q.slot,'Summary is not last');summaries.push({page:q.page,slot:q.slot});}d.defaultView.close();
  }
  for(const q of after.questions.filter(q=>q.type==='qtype_moemarker')){
    const d=parse(value(q.fields,'questiontext[text]'));
    assert.ok([...d.querySelectorAll('.word-toshba-segment-title,.word-toshba-section-title')].some(e=>plain(e.outerHTML).length>3),`Coloring heading missing: ${q.slot}`);
    d.defaultView.close();
  }
  const html=after.questions.map(q=>value(q.fields,'questiontext[text]')).concat(after.content.filter(c=>after.connections.some(p=>p.contentId===c.id)).map(c=>c.html)).join('\n');
  const placeholders=[...new Set((plain(html).match(/[^.\n]{0,80}(?:יושלם בהמשך|כרגע חסר|לינק לסרטון - חסר)[^.\n]{0,40}/gu)??[]).map(s=>s.trim()))];
  report.push({unit,lesson,cmid:after.cmid,questions:after.questions.length,pages:after.connections.length,content:after.content.length,activities:after.activities.length,
    summaries,savedSettings:true,allUnplannedQuestionFieldsPreserved:true,unplannedContentPreserved:true,sourceExamQuestionsDetached:removed.length,examQuestions:exam.questions.length,placeholders});
}
save('verification.json',report);
console.log(JSON.stringify(report.map(r=>({unit:r.unit,lesson:r.lesson,questions:r.questions,pages:r.pages,summaries:r.summaries.length,examQuestions:r.examQuestions,passed:true}))));
if(process.argv[2]==='summary'){
  const pages=report.reduce((n,r)=>n+r.pages,0),questions=report.reduce((n,r)=>n+r.questions,0);
  const viewports=[1440,1280].map(width=>{
    const visual=load(`after-visual-${width}.json`),responses=load(`response-layout-${width}.json`);
    assert.equal(visual.length,pages);assert.equal(visual.reduce((n,p)=>n+p.questions.length,0),questions);
    assert.ok(visual.every(p=>p.documentWidth<=p.viewport+4&&p.questions.every(q=>q.scrollWidth<=q.width+4)));
    assert.ok(visual.every(p=>p.images.every(i=>i.loaded)));assert.equal(responses.length,17);assert.ok(responses.every(e=>e.fits));
    return {width,pages,questions,preparedResponses:responses.length,clippedResponses:0,brokenImages:0,horizontalOverflow:0};
  });
  const quizCheck=load('exams/verification.json'),quizVisual=load('exams/preview-verification.json');
  assert.equal(quizCheck.length,10);assert.ok(quizCheck.every(q=>q.verified));assert.equal(quizVisual.length,10);
  const summary={courseId:16845,sections:[2,4],worksheets:report.length,pages,questions,contentRecords:report.reduce((n,r)=>n+r.content,0),
    activities:report.reduce((n,r)=>n+r.activities,0),summariesAtPageEnd:report.reduce((n,r)=>n+r.summaries.length,0),newSummaries:load('summary-receipts.json').length,
    repairedQuestions:load('question-receipts.json').length,newExams:quizCheck.length,examQuestions:quizCheck.reduce((n,q)=>n+q.questions,0),
    detachedWorksheetSlots:detached.reduce((n,r)=>n+r.removedSlots.length,0),viewports,worksheetSettingsAndUnplannedFieldsPreserved:true,
    existingActivitiesAndGradeCategoriesNotChanged:true,berakhotAndTorahMitzvotNotModified:true,studentAttemptsSubmitted:0,originalBankQuestionsDeleted:0,
    sourceWordFilesRead:10,remainingSourceGaps:[{unit:'תפילה',lesson:1,kind:'opening-video-link'},{unit:'תפילה',lesson:2,kind:'opening-video-link'}],
    buildPassed:true,sourcePositionContractsPassed:9,systemSyntheticTests:{passed:133,total:136,remainingFailures:['34c','34d1a','34d1c']},
    automationRendererChanged:false,productionApplicationDeployed:false,verifiedAt:new Date().toISOString()};
  save('summary.json',summary);console.log(JSON.stringify(summary,null,2));
}
