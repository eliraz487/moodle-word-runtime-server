import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { parseLessonDocx } from '../../src/word-lesson/parseLessonDocx.ts';
import { buildModuleArtifactsFromParsedLesson } from '../../src/word-lesson/lessonModuleArtifacts.ts';
import { buildSplitScreenXml } from '../../src/render/split-screen-xml.ts';
import { createToshbaTemplateSettings } from '../../src/word-lesson/template-settings/defaults.ts';
import { transform } from './update-berakhot-design-october12.mjs';
import { correctUnitLesson } from './tefila-torah-source-corrections.mjs';

const base = 'output/qa/live/tefila-torah-transfer-2026-10-14';
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const html = s => s.split('\n').map(t=>`<p>${esc(t)}</p>`).join('');
const aliases = new Map(Object.entries({
  '[שאלת נכון לא נכון]':'[נכון או לא נכון]', '[נכון לא נכון]':'[נכון או לא נכון]',
  '[לוח פתקיות]':'[לוח פתקים]', '[פירוק משנת רפאל]':'[פירוש משנת רפאל]',
  '[השלמה בתרמילון]':'[השלמה עם תרמילון]', '[גרירה עם תרמילון]':'[השלמה עם תרמילון]',
  '[חד ־ברירה]':'[חד ברירה]', '[קובץ הקלטה]':'[הקלטה]', '[שאלה קצרה]':'[שאלה פתוחה]',
  '[מקור ראשוני]':'[פרשנות ראשונים]', '[מקורות אחרונים]':'[פרשנות אחרונים]',
  '[מקור - משנה]':'[מקור משנה]', '[תמנה]':'[תמונה]', '[סידור אירועים]':'[סידור פריטים]',
  'שאלת פסקה':'[שאלה פתוחה]', '[כניסה ללמידה]':'[הזמנה ללמידה]',
  '[שאלות רב ברירה]':'[רב ברירה]', '[שאלת גרירה]':'[מיון]', '[גרירה]':'[מיון]',
  '[סימון בצבע]':'[MOE Marker]', '[מקטע 5':'', '[מקטע 9]':'[עמוד 10]', '[שאלת בגרת]':'[כותרת מקטע]שאלת בגרות',
}));

for (const unit of ['tefila','torah-mitzvot']) {
  const root=path.join(base,unit), out=path.join(root,'prepared'); fs.mkdirSync(out,{recursive:true});
  const write=(name,value)=>fs.writeFileSync(path.join(out,name),typeof value==='string'?value:JSON.stringify(value,null,2));
  const report=[];
  for(const entry of JSON.parse(fs.readFileSync(path.join(root,'inspection-summary.json')))) {
    const n=Number(entry.meta.lessonNumber), changes=[], notes=[];
    const zip=await JSZip.loadAsync(fs.readFileSync(path.join(root,`${entry.fileId}.docx`)));
    const xml=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'});
    let choiceSection=false;
    for(const p of xml.window.document.getElementsByTagName('w:p')) {
      const ts=[...p.getElementsByTagName('w:t')], text=ts.map(t=>t.textContent).join('').trim();
      if(/^\[/.test(text)) choiceSection=/ברירה/.test(text);
      // Grey document background is not an answer marker; explicit yellow is retained.
      if(unit==='torah-mitzvot' && n===4 && choiceSection) for(const shading of [...p.getElementsByTagName('w:shd')]) if(shading.getAttribute('w:fill')?.toLowerCase()==='c6c6c6') shading.remove();
      let replacement=aliases.get(text);
      if(unit==='tefila' && n===4 && text==='סיכום:') replacement='[סיכום]';
      if(unit==='torah-mitzvot' && n===4 && text==='[מה יותר חשוב?') replacement='מה יותר חשוב?';
      if(replacement !== undefined && ts.length) {ts[0].textContent=replacement; ts.slice(1).forEach(t=>t.textContent='');changes.push({marker:text,replacement});}
    }
    zip.file('word/document.xml',xml.serialize());
    const lesson=await parseLessonDocx(await zip.generateAsync({type:'nodebuffer'}));
    const source=JSON.parse(fs.readFileSync(path.join(root,`${entry.fileId}.source.json`)));
    correctUnitLesson({unit,n,lesson,source,changes,notes});
    for(const p of lesson.pages) {
      for(const b of p.contentBlocks??[]) if(/יושלם|יושלמו|לינק לסרטון|קישור.*בהמשך/u.test(b.text??'')) notes.push({page:p.pageNumber,sourceGap:b.text});
      for(const q of p.questions) {
        if(q.parsed.missingWords?.length) q.parsed.missingWords=q.parsed.missingWords.map(word=>{
          const escaped=word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
          const endings=[...q.questionText.matchAll(new RegExp(`${escaped}([\\p{L}]+)`,'gu'))].map(m=>word+m[1]);
          const unique=[...new Set(endings)];
          if(unique.length===1 && !new RegExp(`${escaped}(?![\\p{L}])`,'u').test(q.questionText)) {changes.push({page:p.pageNumber,fix:'complete-partially-highlighted-word',before:word,after:unique[0]});return unique[0];}
          return word;
        });
        if(q.questionType==='צירוף קובץ' && /הקליטו/u.test(q.questionText)) q.questionType='הקלטה';
        if(q.parsed.pairs?.length) {
          const first=q.parsed.pairs[0];
          if(/^(מקרים|מקרה|היגד|משפט|הקטע במשנה|דעה|החכם)$/u.test(first.right) && /^(דינים|דין|נכון או לא נכון|הסבר|תוכן|הדעה)$/u.test(first.left)) {
            changes.push({page:p.pageNumber,question:q.questionNumber,removedTableHeader:first});q.parsed.pairs.shift();
          }
        }
        if((q.parsed.correctOptionIndexes?.length??0)>1 && !q.questionText.includes('סמנו את כל התשובות הנכונות')) {
          q.questionText+='\nסמנו את כל התשובות הנכונות.';
          q.raw.promptHtml=(q.raw.promptHtml??html(q.questionText.split('\n').slice(0,-1).join('\n')))+'<p>סמנו את כל התשובות הנכונות.</p>';
        }
      }
    }
    write(`lesson-${n}.parsed.json`,lesson);
    const artifacts=buildModuleArtifactsFromParsedLesson(lesson,{categoryPath:`$course$/Imported/${lesson.meta.unitName}/${n}`,designProfile:'toshba',templateSettings:createToshbaTemplateSettings(),includePageDescriptionQuestions:false,contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
    const rendered={moduleXml:artifacts.moduleXml,previewPages:artifacts.pageEmbeds,splitXml:buildSplitScreenXml(artifacts.splitPageEmbeds.map((p,i)=>({pageNumber:p.pageNumber,sourcePayloadIndex:i,sourceSlide:p.sourcePageNumbers[0]??p.pageNumber,items:[{area:1,html:p.contentHtml,id:`parsed-page-${i+1}-content`,index:1,widgetType:'parsedWordContent'}]})))};
    const designChanges=[];
    const restyle=value=>{if(!/word-toshba-(?:segment-title|instructions|gather|practice-exam|page-summary|summary-pill|concept)|__WORD_EXTERNAL_ACTIVITY_URL_|\/mod\/(?:choice|wordcloud|stickynotes)\//.test(value))return value;const r=transform(value);designChanges.push(...r.changes);return r.html;};
    const module=new JSDOM(rendered.moduleXml,{contentType:'text/xml'});
    const sourceQuestions=lesson.pages.flatMap(p=>p.questions);
    [...module.window.document.querySelectorAll('question:not([type="category"])')].forEach((node,i)=>{
      const feedback=sourceQuestions[i]?.teacherAnswerHtml;
      if(!feedback)return;
      let parent=node.querySelector('generalfeedback');
      if(!parent){parent=module.window.document.createElement('generalfeedback');parent.setAttribute('format','html');node.append(parent);}
      const text=module.window.document.createElement('text');text.append(module.window.document.createCDATASection(feedback));parent.replaceChildren(text);
    });
    for(const node of module.window.document.querySelectorAll('questiontext > text')) node.replaceChildren(module.window.document.createCDATASection(restyle(node.textContent)));
    rendered.moduleXml=module.serialize();
    const split=new JSDOM(rendered.splitXml,{contentType:'text/xml'});
    for(const node of split.window.document.querySelectorAll('item html')) node.textContent=restyle(node.textContent);
    rendered.splitXml=split.serialize();
    for(const p of rendered.previewPages) {p.html=restyle(p.html);if(p.contentHtml)p.contentHtml=restyle(p.contentHtml);if(p.questionsHtml)p.questionsHtml=restyle(p.questionsHtml);write(`lesson-${n}-preview-${p.pageNumber}.html`,p.html);}
    const content=[...split.window.document.querySelectorAll('page')].map(p=>({pageNumber:Number(p.getAttribute('pageNumber')),contentName:`עמוד ${p.getAttribute('pageNumber')}`,contentHtml:[...p.querySelectorAll('item html')].map(h=>h.textContent).join('\n')})).filter(p=>p.contentHtml.trim());
    const qs=[...module.window.document.querySelectorAll('question')].filter(q=>q.getAttribute('type')!=='category');
    write(`lesson-${n}.render.json`,rendered);write(`lesson-${n}.module.xml`,rendered.moduleXml);write(`lesson-${n}.content.json`,content);
    report.push({lessonNumber:n,name:`${n}. ${lesson.meta.lessonName} (${lesson.meta.unitName})`,sourceId:entry.fileId,sourcePages:lesson.pages.length,parsedQuestions:lesson.pages.reduce((sum,p)=>sum+p.questions.length,0),renderedQuestions:qs.length,previewPages:rendered.previewPages.length,contentPages:content.length,types:Object.fromEntries([...new Set(qs.map(q=>q.getAttribute('type')))].map(t=>[t,qs.filter(q=>q.getAttribute('type')===t).length])),changes,notes,designChanges:designChanges.length});
    write('preparation-report.json',report);console.log(JSON.stringify({unit,...report.at(-1)}));
  }
}
