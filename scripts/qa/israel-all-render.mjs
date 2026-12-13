import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import JSZip from 'jszip';
import {JSDOM} from 'jsdom';
import {root,read,save,html,esc,key} from './israel-all-prepare.mjs';
import {buildModuleArtifactsFromParsedLesson} from '../../src/word-lesson/lessonModuleArtifacts.ts';
import {createToshbaTemplateSettings} from '../../src/word-lesson/template-settings/defaults.ts';
import {renderTemplateSection} from '../../src/word-lesson/template-settings/renderer.ts';
import {applyToshbaThemeHtml,resolveToshbaTheme} from '../../src/word-lesson/template-settings/toshbaTheme.ts';
import {createDescriptionQuestion} from '../../src/class-e-to-xmlModule/description.ts';
import {transform} from './update-berakhot-design-october12.mjs';
import {normalizeHeadings,addRecordingHelp,addTemplateHelp,textOf,moodleWordCount} from './mishna-cross-unit-format.mjs';

const settings=createToshbaTemplateSettings(),theme=resolveToshbaTheme(['ארץ ישראל ומצוות התלויות בה']);
export const restyle=value=>normalizeHeadings(applyToshbaThemeHtml(transform(value).html,theme)).html;
function set(d,q,name,value){let e=q.querySelector(`:scope > ${name}`);if(!e){e=d.createElement(name);q.append(e);}e.textContent=String(value);}
function table(source){const d=new JSDOM(source).window.document;for(const e of d.querySelectorAll('table'))Object.assign(e.style,{width:'100%',tableLayout:'fixed',borderCollapse:'collapse'});for(const e of d.querySelectorAll('td,th')){e.style.padding='12px';e.style.fontFamily="'Assistant',Arial,sans-serif";if(!e.textContent.trim()){e.innerHTML='<p style="min-height:4.5rem;margin:0;"><br></p>';e.style.height='72px';}}const out=d.body.innerHTML;d.defaultView.close();return out;}
async function sourceWordselect(n,indexes){
 const row=read('inspection-summary.json').find(r=>Number(r.meta.lessonNumber)===n),zip=await JSZip.loadAsync(fs.readFileSync(path.join(root,`${row.fileId}.docx`))),d=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}).window.document,ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main',ps=[...d.getElementsByTagNameNS(ns,'p')],answers=[];
 const task=indexes.map(i=>{const segments=[];for(const run of ps[i].getElementsByTagNameNS(ns,'r')){const value=[...run.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join(''),h=run.getElementsByTagNameNS(ns,'highlight')[0]?.getAttributeNS(ns,'val'),shade=run.getElementsByTagNameNS(ns,'shd')[0]?.getAttributeNS(ns,'fill'),marked=!!(h&&!/^(none|white|auto|ffffff)$/iu.test(h))||!!(shade&&!/^(auto|ffffff|fff|000000)$/iu.test(shade));if(segments.at(-1)?.marked===marked)segments.at(-1).text+=value;else segments.push({marked,text:value});}return'<p>'+segments.map(s=>{if(!s.marked||!s.text.trim())return esc(s.text);const selected=s.text.trim();answers.push(selected);return esc(s.text.match(/^\s*/u)[0])+'{'+esc(selected)+'}'+esc(s.text.match(/\s*$/u)[0]);}).join('')+'</p>';}).join('\n');d.defaultView.close();assert.ok(answers.length);return{task,answers};
}
export async function render(){
 const report=[];
 for(const row of read('prepared/inspection.json')){
  const n=row.lesson;if(process.env.ISRAEL_ONLY_LESSON&&n!==Number(process.env.ISRAEL_ONLY_LESSON))continue;
  assert.equal(row.missing,0,'Source coverage must pass');
  const parsed=read(`prepared/lesson-${n}.parsed.json`),missing=parsed.pages.flatMap(p=>p.questions.filter(q=>q.parsed.options?.length&&!q.parsed.activityKind&&!q.parsed.correctOptionIndexes?.length));
  assert.equal(missing.length,0,`Lesson ${n} needs approved keys before rendering`);
  const sourceMarkers=parsed.pages.flatMap(p=>p.questions.filter(q=>q.questionType==='MOE Marker').map(q=>({q,title:p.contentBlocks.find(b=>b.presentation==='segmentTitle'&&b.text.includes('משנה'))?.text??`משנה ${parsed.meta.mishnaReference}`})));
  const artifacts=buildModuleArtifactsFromParsedLesson(parsed,{categoryPath:`$course$/Imported/ארץ ישראל/${n}`,designProfile:'toshba',templateSettings:settings,includePageDescriptionQuestions:false,contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
  const d=new JSDOM(artifacts.moduleXml,{contentType:'text/xml'}).window.document,questions=[...d.querySelectorAll('question:not([type=category])')],graded=questions.filter(q=>q.getAttribute('type')!=='description');assert.equal(d.querySelectorAll('parsererror').length,0);
  for(const q of questions){
   const type=q.getAttribute('type'),t=q.querySelector('questiontext>text');let value=restyle(t.textContent);
   if(type==='moemarker'){
    const source=sourceMarkers.find(s=>key(textOf(value)).includes(key(s.q.questionText).slice(0,45)));assert.ok(source);assert.ok(value.includes('word-moemarker-instruction')&&value.includes('word-moemarker-source'));
    value=restyle(renderTemplateSection(settings.templates.content.segmentTitle,{meta:parsed.meta,content:{textHtml:esc(source.title)},promptHtml:esc(source.title)},[]).shellHtml)+'\n'+value;
   }
   if(type==='wordselect'&&[4,5].includes(n)){
    const source=await sourceWordselect(n,n===4?Array.from({length:11},(_,i)=>148+i):[183]);value=restyle(`<div dir="rtl" style="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.8;text-align:right;">${source.task}</div>`);
    q.querySelector('delimitchars').textContent='{}';q.querySelectorAll(':scope>answer').forEach(e=>e.remove());for(const answer of [...new Set(source.answers)]){const a=d.createElement('answer');a.setAttribute('fraction','100');const tx=d.createElement('text');tx.textContent=answer;a.append(tx);q.append(a);}
    const introduction=q.querySelector('introduction>text')??q.querySelector('introduction');if(introduction){const intro=new JSDOM(introduction.textContent).window.document;if(n===4)for(const p of intro.querySelectorAll('p'))if(/^[אב]\s/u.test(p.textContent.trim()))p.remove();introduction.replaceChildren(d.createCDATASection(restyle(intro.body.innerHTML)));intro.defaultView.close();}
   }
   if(['essayautograde','essay'].includes(type)){
    const rt=q.querySelector('responsetemplate>text');if(rt?.textContent.includes('<table'))rt.replaceChildren(d.createCDATASection(table(rt.textContent)));
    const template=rt?.textContent??'',hasTable=template.includes('<table'),recording=/הקליטו|הקלטה של עצמכם/u.test(textOf(value)),attachments=Number(q.querySelector('attachments')?.textContent??0);
    set(d,q,'responsefieldlines',hasTable?20:textOf(template).length>90?15:5);
    if(recording){value=addRecordingHelp(value).html;for(const [field,v]of Object.entries({responseformat:'editorfilepicker',responserequired:1,attachments:0,attachmentsrequired:0,minwordlimit:0,enableautograde:0,itemtype:0,itemcount:0}))set(d,q,field,v);}
    else if(attachments>0){set(d,q,'enableautograde',0);set(d,q,'minwordlimit',0);}
    else{set(d,q,'enableautograde',1);set(d,q,'minwordlimit',5+(hasTable?moodleWordCount(template):0));const gf=q.querySelector('generalfeedback>text');if(gf)gf.replaceChildren(d.createCDATASection('הוגש'));if(hasTable)value=addTemplateHelp(value,5).html;}
   }
   if(type!=='description')set(d,q,'defaultgrade',100/graded.length);
   t.replaceChildren(d.createCDATASection(value));
   const feedback=q.querySelector('generalfeedback>text');if(feedback&&textOf(feedback.textContent)&&textOf(feedback.textContent)!=='הוגש'){
    let gi=q.querySelector('graderinfo');if(!gi){gi=d.createElement('graderinfo');gi.setAttribute('format','html');q.append(gi);}let text=gi.querySelector('text');if(!text){text=d.createElement('text');gi.append(text);}text.replaceChildren(d.createCDATASection(feedback.textContent));feedback.textContent='';
   }
  }
  const content=artifacts.splitPageEmbeds.map(p=>({pageNumber:p.pageNumber,contentName:`עמוד ${p.pageNumber} - ${parsed.meta.lessonName}`,contentHtml:restyle(p.contentHtml)})).filter(p=>textOf(p.contentHtml)||/<(?:img|iframe|video|audio)\b/u.test(p.contentHtml));
  const summaries=[];
  for(const p of content){const page=new JSDOM(p.contentHtml).window.document,nodes=[...page.querySelectorAll('.word-toshba-summary,.word-toshba-page-summary')];if(nodes.length){const summary=nodes.map(e=>e.outerHTML).join('\n');nodes.forEach(e=>e.remove());p.contentHtml=page.body.innerHTML;const name=`עמוד ${p.pageNumber} | סיכום העמוד`,item=createDescriptionQuestion(`israel-all-${n}-summary-${p.pageNumber}`,name,summary),fragment=new JSDOM(`<quiz>${item.toXml('$course$/Imported')}</quiz>`,{contentType:'text/xml'}).window.document,last=[...d.querySelectorAll('question:not([type=category])')].filter(q=>q.querySelector('name>text').textContent.startsWith(`עמוד ${p.pageNumber} |`)).at(-1);assert.ok(last);last.after(d.importNode(fragment.querySelector('question'),true));fragment.defaultView.close();summaries.push({page:p.pageNumber});}page.defaultView.close();}
  const xml=d.defaultView.XMLSerializer?new d.defaultView.XMLSerializer().serializeToString(d):d.documentElement.outerHTML;
  const exam=read(`prepared/lesson-${n}.exam.json`);if(exam)save(`prepared/lesson-${n}.exam-render.json`,{name:`${n}. ${parsed.meta.lessonName} - שאלות בגרות (ארץ ישראל)`,prompt:restyle(html(exam.prompt)),graderInfo:html(exam.answer),mark:100});
  save(`prepared/lesson-${n}.module.xml`,xml);save(`prepared/lesson-${n}.content.json`,content);save(`prepared/lesson-${n}.preview-pages.json`,artifacts.pageEmbeds.map(p=>({pageNumber:p.pageNumber,html:restyle(p.html)})));
  const entry={lesson:n,name:`${n}. ${parsed.meta.lessonName} (${parsed.meta.unitName})`,pages:artifacts.pageEmbeds.length,questions:d.querySelectorAll('question:not([type=category])').length,graded:graded.length,content:content.length,activities:(xml.match(/data-word-external-activity=/gu)??[]).length,markers:sourceMarkers.length,summaries:summaries.length,exam:!!exam};report.push(entry);save(`prepared/lesson-${n}.render-report.json`,entry);console.log(JSON.stringify(entry));d.defaultView.close();
 }
 save('prepared/render-report.json',report);
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))await render();
