import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {JSDOM} from 'jsdom';
import {parseLessonDocx} from '../../src/word-lesson/parseLessonDocx.ts';

export const root=path.resolve(process.env.HUMAN_DIGNITY_OUTPUT_DIR??'output/qa/live/human-dignity-transfer-2026-11-04');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save=(name,data)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data,null,2));};
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const txt=e=>[...e.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join('');
const compact=s=>String(s??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const changeText=(p,t)=>{const ts=[...p.getElementsByTagNameNS(ns,'t')];if(!ts.length)return;ts[0].textContent=t;for(const e of ts.slice(1))e.textContent='';};
const paragraph=(d,t)=>{const p=d.createElementNS(ns,'w:p'),r=d.createElementNS(ns,'w:r'),v=d.createElementNS(ns,'w:t');v.textContent=t;r.append(v);p.append(r);return p;};
const maps={
 1:{25:'[סקר]',28:'[פורום]',31:'[סקר]',46:'[פסוקים]',50:'[פרשנות ראשונים]',59:'[פרשנות ראשונים]',63:'[נכון או לא נכון]',71:'[התאמה]',115:'[MOE Marker]',124:'[הקלטה]',142:'[רב ברירה]',181:'[MOE Marker]',249:'[צירוף קובץ]'},
 2:{23:'[סקר]',29:'[שאלה פתוחה]',33:'[שאלה פתוחה]',38:'[לוח פתקים]',130:'[לוח פתקים]',144:'[MOE Marker]',166:'[סקר]',176:'[צירוף קובץ]',198:'[פירוש משנת רפאל]'},
 3:{25:'[סקר]',31:'[שאלה פתוחה]',33:'[שאלה פתוחה]',45:'[MOE Marker]',46:'',58:'[הקלטה]',110:'[פרשנות ראשונים]',113:'[MOE Marker]',184:'[הקלטה]',262:'[לוח פתקים]'},
 4:{23:'[סקר]',81:'[פירוש משנת רפאל]',160:'[הקלטה]',184:'[פירוש משנת רפאל]',199:'[התאמה]',256:'[פירוש משנת רפאל]',266:'[השלמה עם תרמילון]',287:'[פירוש משנת רפאל]',290:'[MOE Marker]',329:'[פירוש משנת רפאל]',334:'[פורום]',359:'[MOE Marker]',363:'[התאמה]',377:'[השלמה עם תרמילון]',409:'[סקר]'},
};
// Addresses refer to the immutable, downloaded source paragraphs, not to a live document.
const editorial={1:['0'],2:[],3:['0','1'],4:['0']};
function canonicalMarker(text){
 if(!/^\[[^\]]+\]$/u.test(text))return null;
 const t=text.slice(1,-1).replace(/[־–—]/gu,' ').replace(/\s+/gu,' ').trim();
 if(/^(?:שאלת? |שאלות )?(?:רב|חד) ברירה$/u.test(t))return`[${/חד/u.test(t)?'חד':'רב'} ברירה]`;
 if(/^(?:שאלת? |שאלות )?נכון\s*(?:או|\/)\s*לא נכון$/u.test(t)||t==='נכון לא נכון')return'[נכון או לא נכון]';
 if(/^(?:שאלת? )?(?:התאמה|התאמה\s*\/\s*גרירה|גרירה\s*\/\s*התאמה)$/u.test(t))return'[התאמה]';
 if(/^לוח (?:פתקיות|שיתופי)$/u.test(t))return'[לוח פתקים]';
 if(/^(?:פירוש|פרוש)? ?משנת רפאל$/u.test(t))return'[פירוש משנת רפאל]';
 if(t==='רקע משנה')return'[מקור משנה]';
 if(t==='סימון טקסט'||t==='סימון כאמדט')return'[MOE Marker]';
 if(/^(?:שאלת )?השלמ(?:ה|ת קטע)(?: עם| בעזרת) תרמילון$/u.test(t)||t==='תרמילון')return'[השלמה עם תרמילון]';
 if(/^(?:העלאת|צרוף) קובץ$/u.test(t))return'[צירוף קובץ]';
 if(t==='שאלה קצרה')return'[שאלה פתוחה]';
 return null;
}
function allText(lesson){
 const values=[];const visit=x=>{if(x&&typeof x==='object')for(const [k,v]of Object.entries(x)){if(k==='base64')continue;if(typeof v==='string'){if(/Html$/u.test(k)){const d=new JSDOM(v).window.document;values.push(d.body.textContent);d.defaultView.close();}else values.push(v);}else visit(v);}};visit(lesson);return compact(values.join(' '));
}
function imagesOf(lesson){const ids=new Set();const visit=x=>{if(x&&typeof x==='object')for(const [k,v]of Object.entries(x)){if(k==='embeddedImages'&&Array.isArray(v))for(const image of v)ids.add(image.relationshipId);else if(k!=='base64')visit(v);}};visit(lesson);return ids;}

export async function prepare(){
 const report=[];
 for(const source of read('inspection-summary.json').sort((a,b)=>Number(a.meta.lessonNumber)-Number(b.meta.lessonNumber))){
  const n=Number(source.meta.lessonNumber),bytes=fs.readFileSync(path.join(root,`${source.fileId}.docx`)),zip=await JSZip.loadAsync(bytes),d=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}).window.document;
  assert.equal(source.meta.unitName,'כבודו של אדם');const ps=[...d.getElementsByTagNameNS(ns,'p')],changes=[];
  for(const [index,next]of Object.entries(maps[n])){const p=ps[Number(index)],before=txt(p).trim();assert.ok(before.startsWith('['),`Unexpected source marker ${n}:${index}`);changeText(p,next);changes.push({index:Number(index),before,after:next});}
  if(n===1){ps[156].before(paragraph(d,'[העמקה]'));ps[158].before(paragraph(d,'[פרשנות ראשונים]'));}
  if(n===3){
   ps[67].before(paragraph(d,'[מקור משנה]'));ps[141].before(paragraph(d,'[טקסט]'));
   const t=txt(ps[285]);assert.ok(t.includes('[שאלה פתוחה]'));changeText(ps[285],t.replace('[שאלה פתוחה]','').trim());ps[285].after(paragraph(d,'[שאלה פתוחה]'));
  }
  if(n===4){ps[319].before(paragraph(d,'[כותרת מקטע]'));ps[407].before(paragraph(d,'[טקסט]'));ps[429].before(paragraph(d,'[טקסט]'));}
  let page=0;
  for(const [index,p]of [...d.getElementsByTagNameNS(ns,'p')].entries()){
   const before=txt(p).trim(),next=/^\[עמוד\s+\d+\]$/u.test(before)?`[עמוד ${++page}]`:canonicalMarker(before);
   if(next!==null&&next!==before){changeText(p,next);changes.push({adaptedIndex:index,before,after:next});}
  }
  const removed=new Set(editorial[n]);
  if(zip.file('word/comments.xml')){
   const comments=new JSDOM(await zip.file('word/comments.xml').async('string'),{contentType:'text/xml'}).window.document;
   for(const c of [...comments.getElementsByTagNameNS(ns,'comment')])if(removed.has(c.getAttributeNS(ns,'id'))){changes.push({kind:'editorial-comment-not-learner-tooltip',id:c.getAttributeNS(ns,'id'),text:txt(c)});c.remove();}
   zip.file('word/comments.xml',comments.documentElement.outerHTML);comments.defaultView.close();
   for(const tag of ['commentReference','commentRangeStart','commentRangeEnd'])for(const e of [...d.getElementsByTagNameNS(ns,tag)])if(removed.has(e.getAttributeNS(ns,'id')))e.remove();
  }
  const tables=[...d.getElementsByTagNameNS(ns,'tbl')].map((t,index)=>({index,rows:[...t.children].filter(e=>e.localName==='tr').map(row=>[...row.children].filter(e=>e.localName==='tc').map(cell=>[...cell.getElementsByTagNameNS(ns,'p')].map(txt).join('\n').trim()))}));
  save(`prepared/lesson-${n}.tables.json`,tables);
  const sourceImageIds=[...d.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main','blip')].map(e=>e.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed')).filter(Boolean);
  zip.file('word/document.xml',d.documentElement.outerHTML);d.defaultView.close();
  const adapted=await zip.generateAsync({type:'nodebuffer'});save(`prepared/lesson-${n}.adapted.docx`,adapted);
  const lesson=await parseLessonDocx(adapted);assert.equal(lesson.pages.length,page,'Every source page must remain represented');
  const original=read(`${source.fileId}.source.json`),plainHtml=t=>`<p>${t.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')}</p>`;
  if(n===1){
   const p=lesson.pages[3],q=p.questions.find(q=>q.questionType==='השלמה עם תרמילון');assert.ok(q);
   q.questionText=original[162].text.trim();q.raw.promptHtml=plainHtml(q.questionText);q.raw.paragraphs=q.raw.paragraphs.filter(r=>compact(r.text)===compact(q.questionText));
   for(const [index,presentation]of [[157,'deepening'],[158,'earlyCommentary'],[159,'earlyCommentary']])if(!p.contentBlocks.some(b=>compact(b.text)===compact(original[index].text)))p.contentBlocks.push({kind:'source',presentation,text:original[index].text,formattedHtml:plainHtml(original[index].text)});
   changes.push({kind:'separate-commentary-from-gapfill',page:4});
  }
  if(n===2){const q=lesson.pages[5].questions.at(-1),t=original[245].text;assert.ok(q.raw.responseTemplateHtml);const d=new JSDOM(q.raw.responseTemplateHtml).window.document,first=d.body.firstElementChild;assert.equal(compact(first.textContent),compact(t));first.remove();q.raw.responseTemplateHtml=d.body.innerHTML;q.questionText+='\n'+t;q.raw.promptHtml+=plainHtml(t);d.defaultView.close();changes.push({kind:'instruction-outside-response-template',page:6});}
  for(const q of lesson.pages.flatMap(p=>p.questions)){
   if(q.parsed.options)q.parsed.options=q.parsed.options.map(s=>s.replace(/^[☐□❑○]\s*/u,''));
   const header=q.parsed.pairs?.[0],head=/^(?:משמעות|אמירה|משל|נמשל|המקרה במשנה|הסבר|מילים מהמשנה|הביטוי מהמשנה|הסבר משנת רפאל)$/u;
   if(header&&head.test(header.right.trim())&&head.test(header.left.trim())){q.parsed.pairs.shift();changes.push({kind:'matching-column-headings-not-an-answer',header});}
   if(q.questionType==='סקר'&&/אילו מן הפעולות|המשפטים שאתם|אילו התנהגויות/u.test(q.questionText)){
    const note='ניתן לסמן יותר מתשובה אחת.';q.questionText+='\n'+note;q.raw.promptHtml=(q.raw.promptHtml??plainHtml(q.questionText.split('\n').slice(0,-1).join('\n')))+plainHtml(note);
   }
  }
  for(const q of lesson.pages.flatMap(p=>p.questions))if((n===2&&/עד כמה חשוב לי/u.test(q.questionText))||(n===3&&/באיזו מידה המעשה של ביוש/u.test(q.questionText))){
   q.questionType='סקר';q.parsed={activityKind:'survey',options:Array.from({length:n===2?10:5},(_,i)=>String(i+1)),correctOptionIndexes:[]};changes.push({kind:'ungraded-numeric-scale',question:q.questionNumber,options:q.parsed.options});
  }
  const parsedText=allText(lesson),classified=[],missing=original.filter(p=>{
   let t=p.text.trim();if(p.index<=5||compact(t).length<8||/^\[[^\]]+\]$/u.test(t))return false;
   t=t.replace(/\[שאלה פתוחה\]/gu,'').trim();if(parsedText.includes(compact(t)))return false;
   const noBoolean=t.replace(/(?:נכון\s*\/\s*לא נכון|לא נכון|נכון)\s*$/u,'').trim();
   if(noBoolean!==t&&parsedText.includes(compact(noBoolean))){classified.push({index:p.index,kind:'boolean-answer-in-native-control'});return false;}
   const options=t.split(/(?:^|[.\s])([א-ת])\.\s*/u).filter((_,i)=>i%2===0).filter(s=>compact(s));
   if(options.length>1&&options.every(s=>parsedText.includes(compact(s)))){classified.push({index:p.index,kind:'inline-options-separated'});return false;}
   if(/^(?:הסבר משנת רפאל|הביטוי מהמשנה|המקרה במשנה|הסבר הרבי מלובביץ|הסבר במילים שלנו|מילים מהמשנה)$/u.test(t)){classified.push({index:p.index,kind:'native-table-column-heading'});return false;}
   return true;
  });
  const missingImages=[...new Set(sourceImageIds)].filter(id=>!imagesOf(lesson).has(id));
  save(`prepared/lesson-${n}.parsed.json`,lesson);save(`prepared/lesson-${n}.adaptations.json`,changes);save(`prepared/lesson-${n}.coverage.json`,{missingParagraphs:missing,missingImages,classified});
  save(`prepared/lesson-${n}.brief.json`,lesson.pages.map(p=>({page:p.pageNumber,title:p.pageTitle,content:p.contentBlocks.map(b=>({presentation:b.presentation,text:b.text,images:b.embeddedImages?.length??0})),questions:p.questions.map(q=>({...q,raw:{responseTemplateHtml:q.raw.responseTemplateHtml,teacherAnswerHtml:q.raw.teacherAnswerHtml,paragraphs:q.raw.paragraphs?.map(p=>p.text)}}))})));
  const row={lesson:n,title:lesson.meta.lessonName,sourceId:source.fileId,sourceSha256:createHash('sha256').update(bytes).digest('hex'),pages:lesson.pages.length,questions:lesson.pages.reduce((n,p)=>n+p.questions.length,0),types:Object.fromEntries([...new Set(lesson.pages.flatMap(p=>p.questions.map(q=>q.questionType)))].map(t=>[t,lesson.pages.flatMap(p=>p.questions).filter(q=>q.questionType===t).length])),missingParagraphs:missing.length,missingImages};report.push(row);save('prepared/inspection.json',report);console.log(JSON.stringify(row));
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))await prepare();
