import 'reflect-metadata';
import assert from 'node:assert/strict';
import path from 'node:path';
import {JSDOM} from 'jsdom';
import {root,read,save} from './human-dignity-prepare.mjs';
import {buildModuleArtifactsFromParsedLesson} from '../../src/word-lesson/lessonModuleArtifacts.ts';
import {createToshbaTemplateSettings} from '../../src/word-lesson/template-settings/defaults.ts';
import {renderTemplateSection} from '../../src/word-lesson/template-settings/renderer.ts';
import {applyToshbaThemeHtml,resolveToshbaTheme} from '../../src/word-lesson/template-settings/toshbaTheme.ts';
import {createDescriptionQuestion} from '../../src/class-e-to-xmlModule/description.ts';
import {transform} from './update-berakhot-design-october12.mjs';
import {normalizeHeadings,addRecordingHelp,addTemplateHelp,textOf,moodleWordCount} from './mishna-cross-unit-format.mjs';

const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const html=t=>String(t).split('\n').map(t=>`<p>${esc(t)}</p>`).join('\n');
const key=s=>textOf(s).normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const settings=createToshbaTemplateSettings(),theme=resolveToshbaTheme(['כבודו של אדם']);
export function refineEmptyDisclosures(html){
 if(!html.includes('<details'))return html;const d=new JSDOM(html).window.document;let changed=false;
 for(const e of d.querySelectorAll('details')){
  const body=[...e.children].filter(c=>c.tagName!=='SUMMARY'),text=body.map(c=>c.textContent.trim()).join('');
  if(!/^(העמקה|הרחבה|העשרה)[:：]?$/u.test(text)||body.some(c=>c.querySelector('img,iframe,video,audio')))continue;
  const h=d.createElement('h3');h.className='word-toshba-disclosure-heading';h.setAttribute('dir','rtl');h.style.cssText="font-family:'Assistant',Arial,sans-serif;font-size:24px;line-height:1.5;font-weight:700;color:#23527C;margin:20px 0 12px;text-align:right;";h.textContent=text;e.replaceWith(h);changed=true;
 }
 const result=changed?d.body.innerHTML:html;d.defaultView.close();return result;
}
export const restyle=s=>refineEmptyDisclosures(normalizeHeadings(applyToshbaThemeHtml(transform(s).html,theme)).html);
function set(d,q,name,value){let e=q.querySelector(`:scope > ${name}`);if(!e){e=d.createElement(name);q.append(e);}e.textContent=String(value);}
function responseTable(source){
 const d=new JSDOM(source).window.document;
 for(const table of d.querySelectorAll('table')){table.setAttribute('dir','rtl');Object.assign(table.style,{width:'100%',tableLayout:'fixed',borderCollapse:'collapse',textAlign:'right'});}
 for(const cell of d.querySelectorAll('td,th')){cell.style.fontFamily="'Assistant',Arial,sans-serif";cell.style.fontSize='1.125rem';cell.style.lineHeight='1.7';cell.style.overflowWrap='anywhere';if(!cell.textContent.trim()){cell.innerHTML='<p style="min-height:4.5rem;margin:0;"><br></p>';cell.style.height='72px';}}
 const result=d.body.innerHTML;d.defaultView.close();return result;
}
function appendSummaries(d,content){
 const moves=[];
 for(const p of content){const doc=new JSDOM(p.contentHtml).window.document,all=[...doc.querySelectorAll('.word-toshba-summary,.word-toshba-page-summary')];if(!all.length){doc.defaultView.close();continue;}
  const summary=all.map(e=>e.outerHTML).join('\n');all.forEach(e=>e.remove());p.contentHtml=doc.body.innerHTML;doc.defaultView.close();
  const name=`עמוד ${p.pageNumber} | סיכום העמוד`,question=createDescriptionQuestion(`human-dignity-summary-${p.pageNumber}`,name,summary),fragment=new JSDOM(`<quiz>${question.toXml('$course$/Imported')}</quiz>`,{contentType:'text/xml'}).window.document;
  const last=[...d.querySelectorAll('question:not([type=category])')].filter(q=>q.querySelector('name>text').textContent.startsWith(`עמוד ${p.pageNumber} |`)).at(-1);assert.ok(last,'Summary must remain on its worksheet page');last.after(d.importNode(fragment.querySelector('question'),true));fragment.defaultView.close();moves.push({page:p.pageNumber,name,html:summary});
 }
 return moves;
}
export function render(){
 const report=[];
 for(const row of read('prepared/inspection.json')){
  const n=row.lesson,coverage=read(`prepared/lesson-${n}.coverage.json`);assert.equal(coverage.missingParagraphs.length,0);assert.equal(coverage.missingImages.length,0);
  const original=read(`prepared/lesson-${n}.parsed.json`),worksheet=structuredClone(original),exam=worksheet.pages.pop();assert.equal(exam.questions.length,[0,1,5,6,3][n],'All source exam questions must be identified');
  const summaries=exam.contentBlocks.filter(b=>b.presentation==='summary');worksheet.pages.at(-1).contentBlocks.push(...summaries.map(b=>({...b,presentation:'pageSummary'})));
  for(const p of worksheet.pages)for(const b of p.contentBlocks)if(b.presentation==='summary')b.presentation='pageSummary';
  const sourceMarkerQuestions=worksheet.pages.flatMap(p=>p.questions.filter(q=>q.questionType==='MOE Marker').map(q=>({q,title:p.pageTitle??original.meta.mishnaReference})));
  const artifacts=buildModuleArtifactsFromParsedLesson(worksheet,{categoryPath:`$course$/Imported/כבודו של אדם/${n}`,designProfile:'toshba',templateSettings:settings,includePageDescriptionQuestions:false,contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
  const document=new JSDOM(artifacts.moduleXml,{contentType:'text/xml'}).window.document;assert.equal(document.querySelectorAll('parsererror').length,0);
  const questions=[...document.querySelectorAll('question:not([type=category])')],graded=questions.filter(q=>q.getAttribute('type')!=='description');
  for(const q of questions){
   const type=q.getAttribute('type'),t=q.querySelector('questiontext>text');let text=restyle(t.textContent);
   if(type==='moemarker'){
    const source=sourceMarkerQuestions.find(s=>key(text).includes(key(s.q.questionText).slice(0,45)));assert.ok(source,'Marker must retain its original source heading');
    assert.ok(text.includes('word-moemarker-instruction')&&text.includes('word-moemarker-source'),'Marker instruction and source must be separate');
    const heading=renderTemplateSection(settings.templates.content.segmentTitle,{meta:original.meta,content:{textHtml:esc(source.title)},promptHtml:esc(source.title)},[]).shellHtml;
    text=restyle(heading)+'\n'+text;
   }
   if(type==='essayautograde'||type==='essay'){
    if(type==='essayautograde')set(document,q,'enableautograde',0);
    const template=q.querySelector('responsetemplate>text'),hasTable=/<table\b/iu.test(template?.textContent??'');
    if(hasTable)template.replaceChildren(document.createCDATASection(responseTable(template.textContent)));
    const attachments=Number(q.querySelector('attachments')?.textContent??0),recording=/הקליטו|הקלטה של עצמכם/u.test(textOf(text));
    const tableDoc=new JSDOM(template?.textContent??'').window.document,rows=tableDoc.querySelectorAll('tr').length,paragraphs=tableDoc.querySelectorAll('p').length;tableDoc.defaultView.close();
    set(document,q,'responsefieldlines',hasTable?(rows>=5?25:rows===4?20:15):textOf(template?.textContent??'')?(paragraphs>2?15:10):5);
    if(recording){text=addRecordingHelp(text).html;set(document,q,'minwordlimit',0);set(document,q,'responseformat','editorfilepicker');set(document,q,'responserequired',1);set(document,q,'attachments',0);set(document,q,'attachmentsrequired',0);}
    else if(attachments>0)set(document,q,'minwordlimit',0);
    else{set(document,q,'minwordlimit',5+(hasTable?moodleWordCount(template.textContent):0));if(hasTable)text=addTemplateHelp(text,5).html;}
   }
   if(type!=='description')set(document,q,'defaultgrade',100/graded.length);
   t.replaceChildren(document.createCDATASection(text));
   const feedback=q.querySelector('generalfeedback>text');if(feedback?.textContent.trim()){
    let gi=q.querySelector('graderinfo');if(!gi){gi=document.createElement('graderinfo');gi.setAttribute('format','html');q.append(gi);}let v=gi.querySelector('text');if(!v){v=document.createElement('text');gi.append(v);}v.replaceChildren(document.createCDATASection(feedback.textContent));feedback.textContent='';
   }
  }
  const content=artifacts.splitPageEmbeds.map(p=>({pageNumber:p.pageNumber,contentName:`עמוד ${p.pageNumber} – ${original.meta.lessonName}`,contentHtml:restyle(p.contentHtml)})).filter(p=>p.contentHtml.trim());
  const moves=appendSummaries(document,content),xml=new document.defaultView.XMLSerializer().serializeToString(document);
  const examIntro=exam.contentBlocks.filter(b=>b.presentation!=='summary'&&!['segmentTitle','practiceExam'].includes(b.presentation));
  const examQuestions=exam.questions.map((q,i)=>({text:q.questionText,html:restyle(`<div dir="rtl" style="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;text-align:right;"><div style="display:flex;align-items:flex-start;gap:6px;"><strong style="flex:0 0 auto;">${i+1}.</strong><div style="flex:1;min-width:0;">${i===0?examIntro.map(b=>b.formattedHtml??html(b.text)).join('\n'):''}${q.raw.promptHtml??html(q.questionText)}</div></div></div>`),mark:100/exam.questions.length}));
  const mediaGaps=worksheet.pages.flatMap(p=>p.contentBlocks.filter(b=>(b.presentation==='video'&&!/https?:\/\//u.test(b.formattedHtml??b.text))||/לינק לסרטון|לשים לינק|הקראה.*קובץ/u.test(b.text)).map(b=>({sourcePage:p.pageNumber,text:b.text}))).filter(b=>/לינק|סרטון|קובץ/u.test(b.text));
  save(`prepared/lesson-${n}.worksheet.json`,worksheet);save(`prepared/lesson-${n}.module.xml`,xml);save(`prepared/lesson-${n}.content.json`,content);save(`prepared/lesson-${n}.summaries.json`,moves);save(`prepared/lesson-${n}.exam.json`,examQuestions);save(`prepared/lesson-${n}.preview-pages.json`,artifacts.pageEmbeds.map(p=>({pageNumber:p.pageNumber,html:restyle(p.html)})));
  const entry={lesson:n,name:`${n}. ${original.meta.lessonName} (${original.meta.unitName})`,worksheetPages:artifacts.pageEmbeds.length,worksheetQuestions:questions.length+moves.length,graded:graded.length,contentPages:content.length,summaries:moves.length,examQuestions:examQuestions.length,externalActivities:(xml.match(/data-word-external-activity=/gu)??[]).length,markerQuestions:sourceMarkerQuestions.length,mediaGaps};report.push(entry);save('prepared/render-report.json',report);console.log(JSON.stringify({...entry,mediaGaps:mediaGaps.length}));document.defaultView.close();
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))render();
