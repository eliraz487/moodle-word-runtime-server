import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {JSDOM} from 'jsdom';
import {downloadGoogleDriveWordFile} from '../../src/word-lesson/parse/googleDriveFolder.ts';
import {parseLessonDocx} from '../../src/word-lesson/parseLessonDocx.ts';
import {buildModuleArtifactsFromParsedLesson} from '../../src/word-lesson/lessonModuleArtifacts.ts';
import {createToshbaTemplateSettings} from '../../src/word-lesson/template-settings/defaults.ts';
import {transform} from './update-berakhot-design-october12.mjs';
import {createDescriptionQuestion} from '../../src/class-e-to-xmlModule/description.ts';

export const root=path.resolve('output/qa/live/israel-mitzvot-transfer-2026-11-02');
export const lessons=[
 {number:1,fileId:'1DUEeM2xDfuAHMohdwDeiuq39qo1PO9Af2yoGM2xCtVs',native:true,title:'הקדמה + מעלתה המיוחדת של ארץ ישראל',modified:'2026-10-28T16:51:39.019Z',teacherFileId:'1sdKXxPwXkrc2Za0RotdgLO-A8kNu5JY80d4wQXSqERs'},
 {number:2,fileId:'17UTiz8inUNrJ09mgg1oK-LY9E4xiKvaa',native:false,title:'מצוות ביכורים',modified:'2026-10-29T17:28:18.305Z',teacherFileId:'1DDJzNgmLY-GGMCF7l9KO9mESga9-hiHJ'},
];
export const save=(name,data)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data,null,2));};
export const load=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const textOf=p=>[...p.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join('').trim();
const escape=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const html=s=>s.split('\n').map(t=>`<p>${escape(t)}</p>`).join('');
export function extractSummaries(content,lesson){
 const plans=[];
 for(const p of content){
  if(!lesson.pages.find(page=>page.pageNumber===p.pageNumber)?.questions.length)continue;
  const d=new JSDOM(p.contentHtml).window.document,selected=[...d.querySelectorAll('.word-toshba-page-summary,.word-toshba-summary')];if(!selected.length)continue;
  const summaryHtml=selected.map(e=>e.outerHTML).join('\n');selected.forEach(e=>e.remove());
  plans.push({page:p.pageNumber,name:`עמוד ${p.pageNumber} | סיכום העמוד`,html:summaryHtml,contentName:p.contentName,before:p.contentHtml,after:d.body.innerHTML.trim()});p.contentHtml=d.body.innerHTML.trim();
 }
 return plans;
}
export function appendSummaries(moduleXml,plans){
 const xml=new JSDOM(moduleXml,{contentType:'text/xml'}),d=xml.window.document;
 for(const plan of plans){
  if([...d.querySelectorAll('question>name>text')].some(t=>t.textContent===plan.name))continue;
  const item=createDescriptionQuestion(`israel-summary-${plan.page}`,plan.name,plan.html),fragment=new JSDOM(`<quiz>${item.toXml('$course$/Imported')}</quiz>`,{contentType:'text/xml'}).window.document.querySelector('question');
  const last=[...d.querySelectorAll('question:not([type=category])')].filter(q=>q.querySelector('name>text').textContent.startsWith(`עמוד ${plan.page} |`)).at(-1);assert.ok(last);last.after(d.importNode(fragment,true));
 }
 const result=xml.serialize();xml.window.close();return result;
}
function repairParsed(lesson,n,changes){
 const tables=load(`source/lesson-${n}.tables.json`),page=p=>lesson.pages.find(v=>v.pageNumber===p),q=(p,i)=>page(p).questions[i-1];
 const setPairs=(p,i,rows,reverse=false)=>{
  const question=q(p,i);question.parsed={pairs:rows.filter(r=>r[0]?.trim()&&r[1]?.trim()).map(r=>({right:r[reverse?1:0].trim(),left:r[reverse?0:1].trim()}))};
  question.raw.promptHtml=html(question.questionText);changes.push({kind:'source-table-pairs',page:p,question:i,count:question.parsed.pairs.length});
 };
 if(n===1){
  lesson.meta.mishnaReference='משנה כלים פרק א, משנה ו; משנה קידושין פרק א, משנה ט';
  setPairs(2,1,tables[0].rows.slice(1));setPairs(4,5,tables[2].rows);
  const groups=tables[3].rows;setPairs(7,4,groups.slice(1).flatMap(row=>row.slice(0,2).map((item,i)=>[item.replace(/^\[|\]$/gu,''),groups[0][i]])));
  const answer=q(4,1);answer.raw.promptHtml=html(answer.questionText);
  answer.raw.responseTemplateHtml=`<table dir="rtl" style="border-collapse:collapse;width:100%;table-layout:fixed;"><tbody>${tables[1].rows.map(r=>`<tr><td style="width:30%;border:1px solid #b8d4e5;padding:12px;">${escape(r[0].trim())}</td><td style="width:70%;border:1px solid #b8d4e5;padding:12px;height:72px;"><p><br></p></td></tr>`).join('')}</tbody></table>`;
  changes.push({kind:'editable-response-table',page:4,question:1});
 }else{
  setPairs(4,1,tables[0].rows.slice(1));setPairs(5,4,tables[1].rows.slice(1),true);setPairs(6,2,tables[2].rows.slice(1));
  for(const b of page(5).contentBlocks)if(b.text.startsWith('המשנה מנחה כיצד'))b.presentation='pageBody';
  q(6,1).parsed.options=q(6,1).parsed.options.map(s=>s.replace(/^☐\s*/u,''));
 }
 for(const p of lesson.pages){
  // Legacy [סיכום עמוד] was interpreted as a whole-lesson summary.
  if(p.pageNumber!==(n===1?10:7))for(const b of p.contentBlocks)if(b.presentation==='summary')b.presentation='pageSummary';
  for(const question of p.questions){
   if((question.parsed.correctOptionIndexes?.length??0)>1){
    question.raw.promptHtml=(question.raw.promptHtml??html(question.questionText))+'<p>סמנו את כל התשובות הנכונות.</p>';
    question.questionText+='\nסמנו את כל התשובות הנכונות.';
   }
   if(question.parsed.options?.length&&!question.parsed.activityKind){assert.ok(question.parsed.options.length>=2);assert.ok(question.parsed.correctOptionIndexes.length,'Missing answer key');}
  }
 }
 assert.equal(lesson.pages.flatMap(p=>p.questions).length,n===1?28:23);
}
const aliases=new Map([
 ['[התאמה וגרירה]','[התאמה]'],['[התאמה/גרירה]','[התאמה]'],
 ['[שאלות נכון/לא נכון]','[נכון או לא נכון]'],['[נכון לא נכון]','[נכון או לא נכון]'],['[נכון / לא נכון]','[נכון או לא נכון]'],
 ['[שאלת סידור היגדים]','[סידור פריטים]'],['[שאלת השלמת קטע עם תרמילון]','[השלמה עם תרמילון]'],['[שאלת הקלטה]','[הקלטה]'],
]);
function replaceText(p,value){
 const ts=[...p.getElementsByTagNameNS(ns,'t')];assert.ok(ts.length);ts[0].textContent=value;for(const t of ts.slice(1))t.textContent='';
 for(const n of [...p.getElementsByTagNameNS(ns,'numPr')])n.remove();
}
function newParagraph(d,value,marked=false){
 const p=d.createElementNS(ns,'w:p'),r=d.createElementNS(ns,'w:r'),t=d.createElementNS(ns,'w:t');t.textContent=value;
 if(marked){const pr=d.createElementNS(ns,'w:rPr'),h=d.createElementNS(ns,'w:highlight');h.setAttributeNS(ns,'w:val','yellow');pr.append(h);r.append(pr);}
 r.append(t);p.append(r);return p;
}
async function prepare(){
 for(const source of lessons){
  const n=source.number,zip=await JSZip.loadAsync(fs.readFileSync(path.join(root,`source/lesson-${n}.docx`))),d=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}).window.document;
  const ps=[...d.getElementsByTagNameNS(ns,'p')],changes=[];
  for(const [index,p] of ps.entries()){
   const text=textOf(p);let next=aliases.get(text);
   if(text==='[מקור ראשוני]')next=n===2&&index===26?'[פסוקים]':'[פרשנות ראשונים]';
   if(n===1&&index===216)next='[הקלטה]';
   if(n===1&&[175,180].includes(index))next=text.replace(/^\d+\.\s*/u,'');
   if(n===2&&index===162)next=text.replace(/^\.ד\./u,'ד.');
   if(next&&next!==text){replaceText(p,next);changes.push({index,before:text,after:next});}
  }
  if(n===1){
   const p=ps[274],r=[...p.getElementsByTagNameNS(ns,'r')].find(r=>r.getElementsByTagNameNS(ns,'highlight').length&&textOf(r)==='נכון');assert.ok(r,'Expected highlighted incorrect key');
   replaceText(r,'לא נכון');changes.push({index:274,kind:'verified-answer-key',before:'נכון',after:'לא נכון',source:'https://www.cbs.gov.il/he/mediarelease/DocLib/2026/105/11_26_105e.pdf',dataDate:'2025-01-01',published:'2026-04-12',israelShare:0.45});
   for(const [index,stem,options,key] of [
    [277,'האם כיום אנחנו מחוייבים מדאורייתא בקיום מצוות התלויות בארץ, או שזהו חיוב דרבנן?',['דאורייתא','דרבנן'],1],
    [278,'איזה תנאי חסר כדי שהקיום יהיה מדאורייתא?',['הראשון','השני','השלישי'],2],
   ]){
    const p=ps[index],nodes=[...(index===278?[newParagraph(d,'[רב ברירה]')]:[]),newParagraph(d,stem),...options.map((v,i)=>newParagraph(d,`${String.fromCharCode(1488+i)}. ${v}`,i===key))];
    p.replaceWith(...nodes);changes.push({index,kind:'split-inline-choice',stem,options,key});
   }
  }
  if(n===2){
   // The third single-choice stem follows a previous question without its own marker.
   ps[158].before(newParagraph(d,'[רב ברירה]'));
   ps[177].before(newParagraph(d,'[טקסט]'));
   changes.push({index:158,kind:'explicit-question-boundary'},{index:177,kind:'ordinary-introduction'});
  }
  zip.file('word/document.xml',d.documentElement.outerHTML);d.defaultView.close();
  const bytes=await zip.generateAsync({type:'nodebuffer'});fs.mkdirSync(path.join(root,'prepared'),{recursive:true});fs.writeFileSync(path.join(root,`prepared/lesson-${n}.adapted.docx`),bytes);
  const parsed=await parseLessonDocx(bytes);repairParsed(parsed,n,changes);save(`prepared/lesson-${n}.parsed.json`,parsed);save(`prepared/lesson-${n}.adaptations.json`,changes);
  const brief=parsed.pages.map(p=>({page:p.pageNumber,title:p.pageTitle,blocks:p.contentBlocks?.map(b=>({kind:b.kind,presentation:b.presentation,text:b.text})),questions:p.questions.map(q=>({...q,raw:undefined}))}));
  save(`prepared/lesson-${n}.brief.json`,brief);
  console.log(JSON.stringify({number:n,pages:parsed.pages.length,questions:parsed.pages.reduce((a,p)=>a+p.questions.length,0),types:parsed.pages.flatMap(p=>p.questions.map(q=>q.questionType)),changes:changes.length}));
 }
}
async function render(){
 const reports=[];
 for(const source of lessons){
  const n=source.number,lesson=load(`prepared/lesson-${n}.parsed.json`),artifacts=buildModuleArtifactsFromParsedLesson(lesson,{categoryPath:`$course$/Imported/${lesson.meta.unitName}/${n}`,designProfile:'toshba',templateSettings:createToshbaTemplateSettings(),includePageDescriptionQuestions:false,contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
  const restyle=value=>transform(value).html;
  const xml=new JSDOM(artifacts.moduleXml,{contentType:'text/xml'}),d=xml.window.document;assert.equal(d.querySelectorAll('parsererror').length,0);
  for(const t of d.querySelectorAll('questiontext > text'))t.replaceChildren(d.createCDATASection(restyle(t.textContent)));
  for(const t of d.querySelectorAll('question[type=description] > questiontext > text'))if(t.textContent.includes('data-word-content-page-anchor'))t.replaceChildren(d.createCDATASection(t.textContent.replace('קראו את ההסבר המופיע לצד דף הגמרא. בסיום המשיכו לעמוד הבא.','קראו את סיכום השיעור בחלונית התוכן.')));
  if(n===2){
   const marker=d.querySelector('question[type=moemarker] > questiontext > text'),reference=artifacts.splitPageEmbeds.find(p=>p.pageNumber===4);assert.ok(marker&&reference);
   const sourceTitle=new JSDOM(restyle(reference.contentHtml)).window.document.querySelector('.word-toshba-segment-title');assert.ok(sourceTitle);assert.match(sourceTitle.textContent,/משנה ביכורים פרק ג, משנה א/u);
   marker.replaceChildren(d.createCDATASection(sourceTitle.outerHTML+'\n'+marker.textContent));
  }
  const questions=[...d.querySelectorAll('question:not([type=category])')];
  const graded=questions.filter(q=>q.getAttribute('type')!=='description');
  for(const question of questions){
   const grade=question.querySelector('defaultgrade');
   if(question.getAttribute('type')!=='description'){assert.ok(grade);grade.textContent=String(100/graded.length);}
   if(question.getAttribute('type')==='essayautograde'){
    const hasTable=question.querySelector('responsetemplate > text')?.textContent.includes('<table');
    question.querySelector('responsefieldlines').textContent=hasTable?'20':'5';
    if(question.querySelector('attachments')?.textContent==='0')question.querySelector('minwordlimit').textContent='5';
    assert.equal(question.querySelector('enableautograde').textContent,'0');
   }
   assert.ok(new JSDOM(question.querySelector('questiontext > text').textContent).window.document.body.textContent.trim().length>3);
   if(question.getAttribute('type')!=='description')assert.ok(Number(question.querySelector('defaultgrade').textContent)>0);
  }
  const content=artifacts.splitPageEmbeds.map(p=>({pageNumber:p.pageNumber,contentName:lesson.pages.find(v=>v.pageNumber===p.pageNumber)?.contentBlocks.find(b=>b.presentation==='segmentTitle')?.text||lesson.pages.find(v=>v.pageNumber===p.pageNumber)?.pageTitle||`עמוד ${p.pageNumber}`,contentHtml:restyle(p.contentHtml)})).filter(p=>p.contentHtml.trim());
  const previewPages=artifacts.pageEmbeds.map(p=>({...p,html:restyle(p.html),...(p.contentHtml?{contentHtml:restyle(p.contentHtml)}:{}),...(p.questionsHtml?{questionsHtml:restyle(p.questionsHtml)}:{})}));
  const summaryMoves=extractSummaries(content,lesson),rendered={moduleXml:appendSummaries(xml.serialize(),summaryMoves),previewPages};save(`prepared/lesson-${n}.render.json`,rendered);save(`prepared/lesson-${n}.module.xml`,rendered.moduleXml);save(`prepared/lesson-${n}.content.json`,content);
  for(const p of previewPages)save(`prepared/lesson-${n}-preview-${p.pageNumber}.html`,p.html);
  const report={lessonNumber:n,name:`${n}. ${lesson.meta.lessonName} (${lesson.meta.unitName})`,sourcePages:lesson.pages.length,parsedQuestions:lesson.pages.flatMap(p=>p.questions).length,renderedQuestions:questions.length+summaryMoves.length,contentPages:content.length,previewPages:previewPages.length,types:Object.fromEntries([...new Set(questions.map(q=>q.getAttribute('type')))].map(t=>[t,questions.filter(q=>q.getAttribute('type')===t).length+(t==='description'?summaryMoves.length:0)])),externalActivities:(rendered.moduleXml.match(/data-word-external-activity=/gu)??[]).length,graded:questions.filter(q=>q.getAttribute('type')!=='description').length,gradeSum:questions.reduce((sum,q)=>sum+Number(q.querySelector('defaultgrade')?.textContent??0),0),notes:n===1?['סרטון פתיחה/אסיף יושלם על ידי המשתמש']:[]};
  reports.push(report);save('prepared/preparation-report.json',reports);console.log(JSON.stringify(report));xml.window.close();
 }
}
async function auditPrepared(){
 const reports=[];
 const norm=s=>s.normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
 for(const {number:n} of lessons){
  const r=load(`prepared/lesson-${n}.render.json`),x=new JSDOM(r.moduleXml,{contentType:'text/xml'}).window.document,content=load(`prepared/lesson-${n}.content.json`);
  const text=norm([...x.querySelectorAll('text')].map(t=>new JSDOM(t.textContent).window.document.body.textContent).join(' ')+content.map(c=>new JSDOM(c.contentHtml).window.document.body.textContent).join(' '));
  const paragraphs=load(`source/lesson-${n}.paragraphs.json`),misses=[];
  for(const p of paragraphs.filter(p=>p.index>(n===1?10:8)&&p.text.trim().length>30&&!/^\[/.test(p.text.trim()))){
   const value=p.text.replace(/נכון\s*\/\s*לא נכון\s*$/u,'').replace(n===1&&p.index===274?/\s+נכון\s*$/u:/$^/u,'');
   const chunks=value.split(/(?=(?:^|\s|\.)[א-ת]\.\s)/u).map(s=>s.trim().replace(/^(?:\d+|\.?[א-ת])\.\s*/u,''));
   if(chunks.some(s=>s.length>4&&!text.includes(norm(s))))misses.push({index:p.index,text:p.text});
  }
  const sourceImages=paragraphs.reduce((sum,p)=>sum+p.images,0),seen=new Set();
  const zip=await JSZip.loadAsync(fs.readFileSync(path.join(root,`source/lesson-${n}.docx`))),sourceHashes=new Set();
  for(const entry of zip.file(/^word\/media\//u))sourceHashes.add(createHash('sha256').update(await entry.async('nodebuffer')).digest('hex'));
  for(const c of content)for(const img of new JSDOM(c.contentHtml).window.document.images)if(img.src.startsWith('data:image')){const hash=createHash('sha256').update(Buffer.from(img.src.split(',')[1],'base64')).digest('hex');if(sourceHashes.has(hash))seen.add(hash);}
  const closed=[...x.querySelectorAll('question')].filter(q=>!['category','description','essayautograde'].includes(q.getAttribute('type')));
  assert.ok(closed.every(q=>q.querySelectorAll('hint').length===1),'All closed questions must have exactly one retry');
  const report={number:n,sourceParagraphs:paragraphs.length,missingText:misses,sourceImages,renderedSourceImages:seen.size,closedQuestions:closed.length,oneRetryPerClosedQuestion:true};
  reports.push(report);save('prepared/integrity-audit.json',reports);console.log(JSON.stringify(report));assert.equal(misses.length,0);assert.equal(seen.size,sourceImages);
 }
}
async function inspect(){
 const report=[];
 save('source-selection.json',{trackingDocumentId:'17FRdxRa5y8H0zRRTT1wUZanlbgiT1NM5v6dkBHKf3X4',courseId:16845,sectionId:215561,selectedColumn:'קובץ לעריכה',lessons});
 for(const source of lessons){
  const file=`source/lesson-${source.number}.docx`;
  if(!fs.existsSync(path.join(root,file))){
   const buffer=await downloadGoogleDriveWordFile({fileId:source.fileId,fileName:`${source.number}. ${source.title}.docx`,downloadUrl:source.native?`https://docs.google.com/document/d/${source.fileId}/export?format=docx`:`https://drive.google.com/uc?export=download&id=${source.fileId}`});
   fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),buffer);
  }
  const bytes=fs.readFileSync(path.join(root,file)),zip=await JSZip.loadAsync(bytes),xml=await zip.file('word/document.xml').async('string'),document=new JSDOM(xml,{contentType:'text/xml'}).window.document;
  const paragraphs=[...document.getElementsByTagNameNS(ns,'p')].map((p,index)=>({index,text:[...p.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join(''),runs:[...p.getElementsByTagNameNS(ns,'r')].map(r=>({text:[...r.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join(''),highlight:r.getElementsByTagNameNS(ns,'highlight')[0]?.getAttributeNS(ns,'val'),color:r.getElementsByTagNameNS(ns,'color')[0]?.getAttributeNS(ns,'val'),fill:r.getElementsByTagNameNS(ns,'shd')[0]?.getAttributeNS(ns,'fill')})),images:p.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main','blip').length}));
  save(`source/lesson-${source.number}.paragraphs.json`,paragraphs);save(`source/lesson-${source.number}.txt`,paragraphs.map(p=>`${p.index}: ${p.text}`).join('\n'));
  for(const name of ['word/document.xml','word/_rels/document.xml.rels','word/comments.xml'])if(zip.file(name))save(`source/lesson-${source.number}.${name.split('/').at(-1)}`,await zip.file(name).async('string'));
  const parsed=await parseLessonDocx(bytes);save(`inspection/lesson-${source.number}.parsed.json`,parsed);
  save(`inspection/lesson-${source.number}.pages.json`,parsed.pages.map(p=>({page:p.pageNumber,title:p.pageTitle,content:p.contentBlocks?.map(b=>({kind:b.kind,presentation:b.presentation,text:b.text,images:b.embeddedImages?.length,html:b.formattedHtml})),questions:p.questions.map(q=>({number:q.questionNumber,type:q.questionType,text:q.questionText,parsed:q.parsed,prompt:q.raw?.promptHtml,answerTemplate:q.raw?.responseTemplateHtml,teacher:q.teacherAnswerHtml??q.raw?.teacherAnswerHtml}))})));
  const row={number:source.number,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),meta:parsed.meta,sourceFormat:parsed.sourceFormat,pages:parsed.pages.length,sourcePageMarkers:paragraphs.filter(p=>/^\[עמוד /u.test(p.text.trim())).length,questions:parsed.pages.reduce((n,p)=>n+p.questions.length,0),types:Object.fromEntries([...new Set(parsed.pages.flatMap(p=>p.questions.map(q=>q.questionType)))].map(type=>[type,parsed.pages.flatMap(p=>p.questions).filter(q=>q.questionType===type).length])),mediaFiles:zip.file(/^word\/media\//u).length,sourceImages:paragraphs.reduce((n,p)=>n+p.images,0),comments:!!zip.file('word/comments.xml'),trackedInsertions:document.getElementsByTagNameNS(ns,'ins').length,trackedDeletions:document.getElementsByTagNameNS(ns,'del').length};
  document.defaultView.close();report.push(row);save('inspection-summary.json',report);console.log(JSON.stringify(row));
 }
}
if(process.argv[2]==='inspect')await inspect();
if(process.argv[2]==='prepare')await prepare();
if(process.argv[2]==='render')await render();
if(process.argv[2]==='audit-prepared')await auditPrepared();
