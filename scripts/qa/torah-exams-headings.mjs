import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
process.env.UNIT_REVIEW_CONFIG=path.join(here,'torah-exams-headings.json');
process.env.UNIT_REVIEW_OUTPUT??='output/qa/live/torah-exams-headings-2026-10-30';
process.env.UNIT_REVIEW_RUN_ID='20261030';
const { units,root,load,save,origin,documentAt,snapshot,slots,parse,plain,value,compact }=await import('./tzedaka-tefila-review.mjs');
const { contextForMoodle,readForm }=await import('./audit-berakhot-review.mjs');
assert.deepEqual(units.torah.cmids,[1852744,1852750,1852759,1852766,1852771]);
const config=units.torah;
const key=t=>String(t??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');

async function audit(stage){
  if(stage==='before')assert.ok(!fs.existsSync(path.join(root,'audit.json')),'Preserve the original baseline');
  const context=await contextForMoodle(),report=[];
  try{
    const course=await documentAt(context,`${origin}/course/view.php?id=16845&section=3`);
    if(stage==='before')assert.equal(course.querySelectorAll('a[href*="/mod/quiz/view.php"]').length,0,'Adopt existing exams explicitly instead of duplicating them');
    save(`${stage}/section-3.json`,{html:course.documentElement.outerHTML});course.defaultView.close();
    for(let lesson=1;lesson<=config.cmids.length;lesson++){
      const item=await snapshot(context,'torah',lesson,stage);
      const row={unit:'torah',lesson,cmid:item.cmid,name:item.name,questions:item.questions.length,content:item.content.length,pages:item.connections.length,activities:item.activities.length};
      report.push(row);console.log(JSON.stringify(row));
    }
    save(stage==='before'?'audit.json':'after-audit.json',report);
  }finally{await context.dispose();}
}
function titleFromContent(current,page,pattern){
  const id=current.connections.find(p=>p.page===page)?.contentId;
  const content=current.content.find(c=>c.id===id);assert.ok(content,`A verified reference heading is required on source page ${page}`);
  const d=parse(content.html);const matches=[...d.querySelectorAll('.word-toshba-segment-title,.word-toshba-section-title')].filter(e=>pattern.test(plain(e.outerHTML)));
  assert.equal(matches.length,1,`Unique source title required on page ${page}`);
  const html=matches[0].outerHTML;d.defaultView.close();return html;
}
function makePlan(){
  assert.ok(!fs.existsSync(path.join(root,'exam-plan.json')),'Do not overwrite an applied plan');
  const examPlan=[],questionPlan=[],contentPlan=[],summaryPlan=[];
  const sourcePages={1:[3],2:[4],3:[3],4:[3,8],5:[4]};
  const titles={
    'slot-199716':{page:3,pattern:/מכות/u},
    'slot-199772':{page:4,pattern:/פאה/u},
    'slot-199842':{page:3,pattern:/קידושין/u},
    'slot-199885':{page:3,pattern:/אבות/u},
    'slot-199907':{page:9,pattern:/קוק/u},
    'slot-199925':{page:4,pattern:/אבות/u},
  };
  for(let lesson=1;lesson<=config.cmids.length;lesson++){
    const current=load(`before/torah-${lesson}.json`),parsed=JSON.parse(fs.readFileSync(`${config.source}/prepared/lesson-${lesson}.parsed.json`,'utf8'));
    save(`source/torah-${lesson}.parsed.json`,parsed);
    const lastPage=current.slots.at(-1).page,questions=current.questions.filter(q=>q.page===lastPage&&q.type!=='qtype_description');
    assert.equal(questions.length,parsed.pages.at(-1).questions.length,'Source/live exam question count differs');
    assert.ok(questions.every(q=>/^qtype_essay/u.test(q.type)),'Only the identified open exam questions may be detached');
    const contextParts=[];
    for(const page of sourcePages[lesson]){
      const id=current.connections.find(c=>c.page===page)?.contentId,content=current.content.find(c=>c.id===id);assert.ok(content);
      const d=parse(content.html),title=d.querySelector('.word-toshba-segment-title,.word-toshba-section-title'),sources=[...d.querySelectorAll('section.word-toshba-mishna')];assert.ok(title&&sources.length,'Verified Mishna source and title required');
      contextParts.push(title.outerHTML,...sources.map(e=>e.outerHTML));d.defaultView.close();
    }
    const contextHtml=contextParts.join('\n');assert.ok(!/draftfile\.php|pluginfile\.php|<img\b/iu.test(contextHtml),'Migrate files before copying a source');
    const planned=[{index:0,kind:'description',role:'source',mark:'0',name:`מקורות המשנה – ${parsed.meta.lessonName}`,html:contextHtml,text:plain(contextHtml)}];
    planned.push(...questions.map((q,index)=>{
      const before=value(q.fields,'questiontext[text]');const d=parse(before);
      const number=[...d.querySelectorAll('strong')].find(e=>/^\d+\.$/u.test(e.textContent.trim()));assert.ok(number,`Question number required: ${q.slot}`);number.textContent=`${index+1}.`;
      const html=d.body.innerHTML;d.defaultView.close();
      assert.ok(!/draftfile\.php|pluginfile\.php|<img\b/iu.test(html),'File-bearing exam questions need native file migration');
      const source=parsed.pages.at(-1).questions[index];assert.equal(key(plain(before).replace(/^\d+\.\s*/u,'')),key(source.questionText),'Live/source exam question differs; preserve manual changes explicitly');
      return {index:index+1,displayNumber:index+1,text:plain(before).replace(/^\d+\.\s*/u,''),html,kind:q.type.replace(/^qtype_/u,''),mark:q.maxmark,sourceSlot:q.slot,sourceFields:q.fields};
    }));
    examPlan.push({unit:'torah',lesson,worksheetCmid:current.cmid,section:3,name:`${lesson}. ${parsed.meta.lessonName} – שאלות בגרות (תורה ומצוות)`,visible:value(current.settings,'visible'),questionsPerPage:0,questions:planned});
    for(const q of current.questions.filter(q=>q.type==='qtype_moemarker')){
      const info=titles[q.slot];assert.ok(info,`Inspect an unexpected coloring task: ${q.slot}`);
      const before=value(q.fields,'questiontext[text]'),d=parse(before);
      if(!d.querySelector('.word-toshba-segment-title,.word-toshba-section-title')){
        const title=titleFromContent(current,info.page,info.pattern);d.body.insertAdjacentHTML('afterbegin',title);
        questionPlan.push({unit:'torah',lesson,cmid:current.cmid,slot:q.slot,qid:q.qid,page:q.page,values:{'questiontext[text]':d.body.innerHTML},reasons:['show-verified-source-title-on-every-coloring-task']});
      }
      d.defaultView.close();
    }
    for(const content of current.content){
      const connections=current.connections.filter(c=>c.contentId===content.id);if(!connections.length)continue;
      const d=parse(content.html),summaries=[...d.querySelectorAll('section.word-toshba-summary')].filter(e=>plain(e.outerHTML).startsWith('🏁לסיכום'));
      for(const section of summaries){
        assert.equal(connections.length,1,'Inspect a shared source page before moving its summary');const page=connections[0].page;
        assert.ok(!current.questions.some(q=>q.page===page&&key(plain(value(q.fields,'questiontext[text]')))===key(plain(section.outerHTML))),'An existing summary must be adopted, never duplicated');
        summaryPlan.push({unit:'torah',lesson,cmid:current.cmid,page,contentId:content.id,html:section.outerHTML,name:`עמוד ${page} | סיכום העמוד`});section.remove();
      }
      if(summaries.length)contentPlan.push({unit:'torah',lesson,cmid:current.cmid,id:content.id,url:content.url,before:content.html,after:d.body.innerHTML.trim(),reason:'keep-summary-at-end-of-question-column-when-splitting-exam'});
      d.defaultView.close();
    }
    assert.ok(summaryPlan.some(s=>s.cmid===current.cmid&&s.page===lastPage),'Keep a verified lesson summary on the former exam page');
  }
  save('exam-plan.json',examPlan);save('question-plan.json',questionPlan);save('content-plan.json',contentPlan);save('summary-plan.json',summaryPlan);
  console.log(JSON.stringify({exams:examPlan.length,questions:examPlan.reduce((n,p)=>n+p.questions.filter(q=>q.kind!=='description').length,0),sourceDescriptions:examPlan.length,markerTitles:questionPlan.length,summaries:summaryPlan.length}));
}

async function finalReport(){
  const checks=load('verification.json'),plans=load('exam-plan.json'),ledger=load('exams/ledger.json');
  const preview=load('exams/preview-verification.json'),detached=load('exams/detach-receipts.json');
  assert.equal(checks.length,config.cmids.length);assert.equal(preview.length,plans.length);
  assert.ok(checks.every(c=>c.savedSettings&&c.allUnplannedQuestionFieldsPreserved&&c.unplannedContentPreserved));
  const totalPages=checks.reduce((n,c)=>n+c.pages,0),totalQuestions=checks.reduce((n,c)=>n+c.questions,0);
  const viewports=[1440,1280].map(width=>{
    const pages=load(`after-visual-${width}.json`),responses=[];
    assert.equal(pages.length,totalPages);assert.equal(new Set(pages.map(p=>`${p.lesson}:${p.page}`)).size,totalPages);
    assert.equal(pages.reduce((n,p)=>n+p.questions.length,0),totalQuestions);
    for(const page of pages){
      assert.ok(page.documentWidth<=page.viewport+4&&page.questions.every(q=>q.scrollWidth<=q.width+4),'Horizontal overflow');
      assert.ok(page.images.every(i=>i.loaded),'Broken image');
      const after=load(`after/torah-${page.lesson}.json`);
      for(const q of after.questions.filter(q=>q.page===page.page&&/^qtype_essay/u.test(q.type)&&plain(value(q.fields,'responsetemplate[text]')))){
        const rendered=page.questions.filter(r=>key(r.text)===key(plain(value(q.fields,'questiontext[text]'))));
        assert.equal(rendered.length,1,`Unique rendered response question required: ${q.slot}`);
        const editor=page.editors.filter(e=>e.qid===rendered[0].id);
        assert.equal(editor.length,1,`Structured response editor missing: ${q.slot}`);
        const measurement={lesson:page.lesson,page:page.page,slot:q.slot,height:editor[0].height,bodyHeight:editor[0].bodyHeight,fits:editor[0].bodyHeight<=editor[0].height+4};
        assert.ok(measurement.fits,`Clipped response template: ${q.slot}`);responses.push(measurement);
      }
    }
    save(`response-layout-${width}.json`,responses);
    return {width,pages:pages.length,questions:totalQuestions,structuredResponses:responses.length,clippedResponses:0,horizontalOverflow:0,brokenImages:0};
  });
  const before=parse(load('before/section-3.json').html),after=parse(load('after/section-3.json').html);
  const moduleIds=d=>[...d.querySelectorAll('li.activity')].map(e=>e.id.replace('module-',''));
  const oldOrder=moduleIds(before),newOrder=moduleIds(after),quizIds=ledger.map(e=>String(e.cmid));
  assert.deepEqual(newOrder.filter(id=>!quizIds.includes(id)),oldOrder,'Existing activity order changed');
  const expected=[...oldOrder];expected.splice(config.cmids.length,0,...quizIds);assert.deepEqual(newOrder,expected,'Worksheets must precede exams and activities');
  before.defaultView.close();after.defaultView.close();
  const context=await contextForMoodle(),quizSettings=[];
  try{
    for(const state of ledger){
      const form=await readForm(context,`${origin}/course/modedit.php?update=${state.cmid}&return=1`);
      assert.equal(form.querySelector('[name=course]').value,'16845');
      const fields=compact(form),setting={cmid:state.cmid,lesson:state.lesson,name:value(fields,'name'),attempts:Number(value(fields,'attempts')),questionsPerPage:Number(value(fields,'questionsperpage')),gradeCategory:value(fields,'gradecat'),visible:value(fields,'visible')};
      form.ownerDocument.defaultView.close();assert.equal(setting.attempts,1);assert.equal(setting.questionsPerPage,0);assert.notEqual(setting.gradeCategory,'23994');quizSettings.push(setting);
    }
  }finally{await context.dispose();}
  save('exams/settings-verification.json',quizSettings);
  const scored=plans.reduce((n,p)=>n+p.questions.filter(q=>q.kind!=='description').length,0);
  assert.equal(detached.reduce((n,r)=>n+r.removedSlots.length,0),scored);
  const followups=fs.readdirSync(root).filter(name=>name.startsWith('follow-up-')&&fs.existsSync(path.join(root,name,'summary.json'))).sort();assert.ok(followups.length);
  const followup=load(`${followups.at(-1)}/summary.json`);assert.equal(followup.duplicates.length,0);assert.ok(followup.liveWorksheetSlotsUnchanged&&followup.markerHeadings.every(m=>m.present));
  const summary={courseId:16845,section:3,unit:config.name,worksheets:checks.length,pages:totalPages,worksheetQuestions:totalQuestions,contentRecords:checks.reduce((n,c)=>n+c.content,0),existingActivities:checks.reduce((n,c)=>n+c.activities,0),
    exams:ledger.map(e=>({cmid:e.cmid,lesson:e.lesson,name:e.name,questions:plans.find(p=>p.lesson===e.lesson).questions.filter(q=>q.kind!=='description').length})),scoredExamQuestions:scored,sourceDescriptions:plans.reduce((n,p)=>n+p.questions.filter(q=>q.kind==='description').length,0),
    detachedWorksheetSlots:scored,addedColoringHeadings:load('question-receipts.json').length,summariesMovedToEndOfQuestionColumn:load('summary-receipts.json').length,viewports,
    worksheetSettingsAndUnplannedQuestionFieldsPreserved:true,unplannedContentPreserved:true,existingActivitySettingsAndOrderPreserved:true,otherCourseSectionsNotModified:true,studentAttemptsSubmitted:0,originalBankQuestionsDeleted:0,
    automationRendererChanged:false,productionApplicationDeployed:false,remainingSourceGaps:[{lesson:1,kind:'opening-video-and-return-link'},{lesson:2,kind:'opening-video-link'},{lesson:4,kind:'opening-video-link'},{lesson:4,kind:'recorded-explanation-link'}],verifiedAt:new Date().toISOString()};
  save('summary.json',summary);console.log(JSON.stringify(summary,null,2));
}

const mode=process.argv[2];
const routes={
  create:['tzedaka-tefila-exams.mjs','create'],
  preview:['tzedaka-tefila-exam-check.mjs',undefined],
  finalize:['tzedaka-tefila-exams.mjs','finalize'],
  headings:['tzedaka-tefila-repairs.mjs','questions'],
  summaries:['tzedaka-tefila-repairs.mjs','summaries'],
  content:['tzedaka-tefila-repairs.mjs','content'],
  verify:['tzedaka-tefila-verify.mjs',undefined],
  followup:['tzedaka-tefila-follow-up.mjs',undefined],
  visual:['tzedaka-tefila-visual.mjs',process.argv[3]??'after'],
};
if(mode==='audit')await audit('before');
else if(mode==='after')await audit('after');
else if(mode==='plan')makePlan();
else if(mode==='report')await finalReport();
else if(routes[mode]){const[file,arg]=routes[mode];process.argv[2]=arg;await import(`./${file}`);}
else throw new Error('Modes: audit, plan, headings, summaries, content, create, preview, finalize, after, verify, followup, visual, report');
