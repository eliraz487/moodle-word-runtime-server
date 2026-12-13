import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {JSDOM} from 'jsdom';
import {parseLessonDocx} from '../../src/word-lesson/parseLessonDocx.ts';

export const root=path.resolve(process.env.ISRAEL_ALL_OUTPUT??'output/qa/live/israel-all-2026-11-23');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save=(name,value)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2));};
export const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const text=e=>[...e.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join('');
export const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const html=s=>String(s??'').split('\n').map(t=>`<p>${esc(t)}</p>`).join('\n');
export const key=s=>String(s??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
function replace(p,value){const ts=[...p.getElementsByTagNameNS(ns,'t')];if(!ts.length){const r=p.ownerDocument.createElementNS(ns,'w:r'),t=p.ownerDocument.createElementNS(ns,'w:t');r.append(t);p.append(r);ts.push(t);}ts[0].textContent=value;for(const t of ts.slice(1))t.textContent='';}
function paragraph(d,value){const p=d.createElementNS(ns,'w:p');replace(p,value);return p;}
function marker(value){
 const t=value.trim().replace(/^\[|\]$/gu,'').replace(/[־–—]/gu,' ').replace(/\s+/gu,' ').trim();
 if(/^(?:שאלת? |שאלות )?(?:רב|חד) ברירה$/u.test(t))return`[${t.includes('חד')?'חד':'רב'} ברירה]`;
 if(/^(?:שאלת? |שאלות )?נכון\s*(?:או|\/)?\s*לא נכון$/u.test(t))return'[נכון או לא נכון]';
 if(['שאלה פתוחה','שאלת פתוחה'].includes(t))return'[שאלה פתוחה]';
 if(/^(?:סידור אירועים|סידור פריטים לפי סדר)$/u.test(t))return'[סידור פריטים]';
 if(/^(?:שאלת )?(?:גרירה\s*\/\s*התאמה|התאמה\s*\/\s*גרירה|מיון\s*\/\s*התאמה|מיון)$/u.test(t))return'[התאמה]';
 if(t==='לוח פתקיות')return'[לוח פתקים]';
 if(/^(?:שאלה )?בחירה$/u.test(t))return'[סקר]';
 if(t==='בחירה מרובה')return'[רב ברירה]';
 if(/^(?:השלמה על פי תרמילון|שאלת השלמת קטע בעזרת תרמילון|השלמה בעזרת תרמילון)$/u.test(t))return'[השלמה עם תרמילון]';
 if(t==='סיכום השיעור')return'[סיכום שיעור]';
 return null;
}
const configs={
 3:{start:9,exam:240,answer:246,end:253,reference:'ביכורים פרק ג, משניות ג-ד',maps:{26:'[סקר]',35:'[לוח פתקים]',65:'[הקלטה]',100:'[סידור פריטים]',111:'[התאמה]',153:'[נכון או לא נכון]',159:'[רב ברירה]',168:'[סקר]',200:'[נכון או לא נכון]',208:'[שאלה פתוחה]',211:'[רב ברירה]',218:'[חד ברירה]'},before:{14:['[טקסט]'],183:['[טקסט]']}},
 4:{start:111,exam:330,answer:340,end:349,reference:'ביכורים פרק ג, משנה ז',maps:{116:'[טקסט]',125:'[סקר]',144:'[סימון מילים]',167:'[שאלה פתוחה]',182:'[שאלה פתוחה]',188:'[MOE Marker]',201:'[הקלטה]',221:'[סידור פריטים]',244:'[מקור משנה]',246:'[מקור ראשוני]'},before:{142:['[טקסט]']},replace:{310:'אסיף'}},
 5:{start:38,exam:361,answer:373,end:385,reference:'חלה פרק א, משנה א',maps:{45:'[סקר]',51:'[סקר]',62:'[יש לי מושג]',65:'[רב ברירה]',76:'[פסוקים]',95:'[חד ברירה]',107:'[נכון או לא נכון]',121:'[MOE Marker]',137:'[הקלטה]',170:'[מקור ראשוני]',181:'[סימון מילים]',184:'[השלמה עם תרמילון]',196:'[התאמה]',251:'[מקור ראשוני]',263:'[סידור פריטים]',282:'[התאמה]'},before:{102:['[חד ברירה]'],305:['[טקסט]']},replace:{98:'ב. להעניק לכוהנים בעלות על אדמות בארץ ישראל.'}},
 6:{start:103,reference:'סוטה פרק ח, משנה א',maps:{108:'[לוח פתקים]',113:'[שאלה פתוחה]',134:'[כותרת מקטע]',169:'[פירוש משנת רפאל]',179:'[כותרת מקטע]',197:'[כותרת מקטע]',230:'[השלמה עם תרמילון]',238:'[כותרת מקטע]',246:'[יש לי מושג]',273:'[התאמה]',279:'[השלמה עם תרמילון]',285:'[כותרת מקטע]',287:'[MOE Marker]',313:'[השלמה עם תרמילון]',319:'[חד ברירה]',331:'[נכון או לא נכון]',346:'[כותרת מקטע]',358:'[שאלה פתוחה]'},before:{103:['[עמוד 1]'],126:['[טקסט]'],129:['[עמוד 2]','[כותרת מקטע]','קריאה במשנה','[טקסט]'],131:['[הקלטה]'],137:['[מקור משנה]'],177:['[טקסט]'],179:['[עמוד 3]'],181:['[מקור משנה]'],197:['[עמוד 4]'],199:['[מקור משנה]'],238:['[עמוד 5]'],240:['[מקור משנה]'],285:['[עמוד 6]'],327:['[עמוד 7]','[כותרת מקטע]','כוח האחדות','[טקסט]'],328:['[פרשנות אחרונים]'],346:['[עמוד 8]'],347:['[צירוף קובץ]']},replace:{135:'משנה סוטה פרק ח, משנה א',179:'מקטע 1 - דברי הכהן',188:'מיהו הכהן משוח המלחמה, ומהו תפקידו?',197:'מקטע 2 - על אויביכם ולא על אחיכם',238:'מקטע 3 - חיזוק הלוחמים',248:'אַל תִּירְאוּ, מִפְּנֵי הֲגָפַת תְּרִיסִין',275:'התאימו בין הביטוי במשנה לבין מקור הפחד המתאים לו.',285:'מקטע 4 - מקור הביטחון',349:'בחרו אחת משתי האפשרויות הבאות וצרו תוצר שמבטא את חשיבות האחדות בעם ישראל, במיוחד בתקופות של מלחמה ואתגרים לאומיים.'}},
};
function collect(x,values=[]){if(x&&typeof x==='object')for(const [k,v]of Object.entries(x)){if(k==='base64')continue;if(typeof v==='string'){if(/Html$/u.test(k)){const d=new JSDOM(v).window.document;values.push(d.body.textContent);d.defaultView.close();}else values.push(v);}else collect(v,values);}return values;}
async function prepare(){
 const report=[];
 for(const source of read('inspection-summary.json').filter(s=>Number(s.meta.lessonNumber)>=3)){
  const n=Number(source.meta.lessonNumber),config=configs[n],bytes=fs.readFileSync(path.join(root,`${source.fileId}.docx`)),zip=await JSZip.loadAsync(bytes),d=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}).window.document;
  const ps=[...d.getElementsByTagNameNS(ns,'p')],original=read(`${source.fileId}.source.json`),changes=[];
  const change=(i,value)=>{const before=text(ps[i]);replace(ps[i],value);if(before!==value)changes.push({index:i,before,after:value});};
  if(config.exam){save(`prepared/lesson-${n}.exam.json`,{title:original[config.exam].text,prompt:original.slice(config.exam+1,config.answer).map(p=>p.text).filter(Boolean).join('\n'),answer:original.slice(config.answer+1,config.end).map(p=>p.text).filter(Boolean).join('\n')});for(const p of ps.slice(config.exam))p.remove();}
  else save(`prepared/lesson-${n}.exam.json`,null);
  for(const [i,value]of Object.entries(config.maps))change(Number(i),value);
  for(const [i,value]of Object.entries(config.replace??{}))change(Number(i),value);
  for(const [i,values]of Object.entries(config.before??{}))ps[Number(i)].before(...values.map(v=>paragraph(d,v)));
  if(n===4){ps[310].after(paragraph(d,'[השלמה עם תרמילון]'));}
  if(n===4){const first=[...ps[179].getElementsByTagNameNS(ns,'t')].find(t=>t.textContent.trim());assert.ok(first);first.textContent=first.textContent.replace(/^\.א\./u,'א.');}
  if(n===5){
   for(const i of [46,52,66])change(i,text(ps[i]).replace(/^\d+\.\s*/u,''));
   const ts=[...ps[97].getElementsByTagNameNS(ns,'t')];ts[0].textContent=ts[0].textContent.replace(/^א\s+/u,'א. ');
   if(zip.file('word/comments.xml')){const comments=new JSDOM(await zip.file('word/comments.xml').async('string'),{contentType:'text/xml'}).window.document,removed=[];for(const c of [...comments.getElementsByTagNameNS(ns,'comment')])if(text(c).startsWith('שלחתי לגרפיקיאית')){removed.push(c.getAttributeNS(ns,'id'));changes.push({kind:'editorial-comment-not-learner-tooltip',text:text(c)});c.remove();}zip.file('word/comments.xml',comments.documentElement.outerHTML);comments.defaultView.close();for(const tag of ['commentReference','commentRangeStart','commentRangeEnd'])for(const e of [...d.getElementsByTagNameNS(ns,tag)])if(removed.includes(e.getAttributeNS(ns,'id')))e.remove();}
  }
  if(n===6){
   change(121,'אם יש לדעתכם גורם נוסף בחשיבות, הוסיפו אותו.');
   ps[121].before(paragraph(d,'[שאלה פתוחה]'));
   ps[121].after(paragraph(d,'[סרטון]'),paragraph(d,'צפו בסרטון של הרב אור שוואקה, מפקד פלוגה במילואים בחטיבת הצנחנים וראש בית המדרש של צל״ש, המדבר אל פקודיו לפני היציאה לקרב.'));
   const before=text(ps[123]);change(123,before.replace('שאלה פתוחה',''));ps[123].after(paragraph(d,'[שאלה פתוחה]'));
   change(127,text(ps[127]).replace(' , בלי ו ונלמד',' ונלמד'));
   for(const i of [179,197,238,285,346])ps[i].before(paragraph(d,'[כותרת מקטע]'));
   const first=[...ps[310].getElementsByTagNameNS(ns,'t')].find(t=>t.textContent.trim());assert.ok(first);first.textContent=first.textContent.replace(/^\.\s*ג\./u,'ג.');
   ps[360].remove();changes.push({index:360,kind:'editorial-note-retained-in-audit',before:original[360].text});
   for(const i of [236,283,317]){ps[i].remove();changes.push({index:i,kind:'word-bank-rendered-by-native-question',before:original[i].text});}
   // The source pairs precede their instruction; retain the table as a native answer key, not learner prose.
   const table=ps[262].closest('w\\:tbl')??ps[262].parentElement.closest('w\\:tbl');
   if(table){save('prepared/lesson-6.matching-table.xml',table.outerHTML);table.remove();}
  }
  for(const p of [...d.getElementsByTagNameNS(ns,'p')]){const next=marker(text(p));if(next&&next!==text(p).trim())replace(p,next);}
  // The copied unit overview and pedagogical notes are not student page content.
  const first=ps[config.start];let bodyNode=first;while(bodyNode.parentElement?.localName!=='body')bodyNode=bodyNode.parentElement;
  const body=bodyNode.parentElement;for(const e of [...body.children]){if(e===bodyNode)break;e.remove();}
  const metadata=[`שם היחידה: ${source.meta.unitName}`,`שם השיעור: ${source.meta.lessonName}`,`מספר שיעור: ${n}`,`משניות נלמדות: ${config.reference}`,`מה נלמד: ${source.meta.description}`].map(v=>paragraph(d,v));bodyNode.before(...metadata);
  zip.file('word/document.xml',d.documentElement.outerHTML);d.defaultView.close();const adapted=await zip.generateAsync({type:'nodebuffer'});save(`prepared/lesson-${n}.adapted.docx`,adapted);
  const lesson=await parseLessonDocx(adapted);lesson.meta={...source.meta,mishnaReference:config.reference};
  if(n===3)lesson.meta.description+=' '+original[7].text;
  const q=(p,prefix)=>{const matches=lesson.pages.find(v=>v.pageNumber===p)?.questions.filter(q=>key(q.questionText).includes(key(prefix)))??[];assert.equal(matches.length,1,`Question ${n}/${p}: ${prefix}`);return matches[0];};
  if(n===3){const question=q(1,'דמיינו את עצמכם');question.questionText=question.questionText.replace(original[14].text.trim(),'').trim();question.raw.promptHtml=html(question.questionText);lesson.pages[0].contentBlocks.splice(1,0,{kind:'body',presentation:'pageBody',text:original[14].text,formattedHtml:html(original[14].text)});const choice=q(4,'מה ניתן ללמוד על אנשי ירושלים');assert.deepEqual(choice.parsed.correctOptionIndexes,[]);choice.parsed.correctOptionIndexes=[0,2,5];const file='prepared/lesson-3.key-review.json',previous=fs.existsSync(path.join(root,file))?read(file):null,approved=previous?.status==='approved-by-user';if(approved)assert.equal(previous.question,choice.questionText);save(file,{...previous,status:approved?'approved-by-user':'proposed-not-approved',question:choice.questionText,indexes:[0,2,5],options:choice.parsed.options.filter((_,i)=>[0,2,5].includes(i)),evidence:original[176].text,requiresHiddenWorksheet:!approved});}
  if(n===4){lesson.pages[1].contentBlocks.push({kind:'text',presentation:'pageBody',text:original[158].text,formattedHtml:html(original[158].text)});changes.push({index:158,kind:'restore-source-reference'},{index:305,kind:'compressed-options-split-without-word-boundary'});}
  if(n===4||n===5){const question=q(2,n===4?'לדעת הרמב"ם, מדוע התורה':'מה הייתה מטרתן של מתנות הכהונה'),index=n===4?179:97,first=original[index].text.split('ב.')[0].replace(/^[.\s]*א\.?\s*/u,'').trim();assert.equal(question.parsed.options.length,3);question.parsed.options.unshift(first);question.parsed.correctOptionIndexes=question.parsed.correctOptionIndexes.map(i=>i+1);question.questionText=original[n===4?178:96].text.trim();question.raw.promptHtml=html(question.questionText);changes.push({index,kind:'restore-first-option-from-prompt-with-preserved-key'});}
  for(const p of lesson.pages)for(const b of p.contentBlocks){if(b.presentation==='summary'&&p.pageNumber<lesson.pages.length)b.presentation='pageSummary';if(n===3&&p.pageNumber===5&&b.text.startsWith('משנה ד ממשיכה'))b.presentation='pageBody';}
  for(const question of lesson.pages.flatMap(p=>p.questions)){
   if((question.parsed.correctOptionIndexes?.length??0)>1){question.questionText+='\nסמנו את כל התשובות הנכונות.';question.raw.promptHtml=(question.raw.promptHtml??html(question.questionText))+'<p>סמנו את כל התשובות הנכונות.</p>';}
  }
  if(n===5){const m=q(7,'התאימו בין הסמל'),tables=[...new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}).window.document.getElementsByTagNameNS(ns,'tbl')];const t=tables.find(t=>text(t).includes('הברכה בעיסה'));assert.ok(t);m.parsed.pairs=[...t.children].filter(r=>r.localName==='tr').slice(1).map(r=>{const cells=[...r.children].filter(c=>c.localName==='tc');return{right:text(cells[0]).trim(),left:text(cells[1]).trim()};});}
  if(n===6){
   const match=q(5,'התאימו בין הביטוי');match.parsed.pairs=Array.from({length:4},(_,i)=>({right:original[264+i*2].text.trim(),left:original[265+i*2].text.trim()}));match.raw.promptHtml=html(match.questionText);
   const boolean=q(7,'סמנו ליד כל היגד');boolean.questionText=original[332].text.trim();boolean.raw.promptHtml=html(boolean.questionText);boolean.parsed.pairs=original.slice(333,341).map(p=>{const m=p.text.match(/(לא נכון|נכון)[.\s]*$/u);assert.ok(m);return{right:p.text.slice(0,m.index).replace(/^[.\s]*\d+\.[.\s]*/u,'').replace(/[\s.:]+$/u,'').trim(),left:m[1]};});
   for(const i of [190,212,223,255,306])changes.push({index:i,kind:'canonical-question-marker'});
   const choice=q(6,'מהו ההבדל בין מקור הביטחון');choice.parsed.options=original.slice(308,312).map(p=>p.text.replace(/^[.\s]*[א-ד]\.\s*/u,'').trim());assert.deepEqual(choice.parsed.correctOptionIndexes,[0]);choice.raw.promptHtml=html(choice.questionText);
   const page=lesson.pages.find(p=>p.pageNumber===6),extra=page.questions.filter(v=>v!==choice&&v.parsed.options?.length===1);assert.equal(extra.length,1);page.questions=page.questions.filter(v=>v!==extra[0]);changes.push({kind:'rejoin-split-choice-with-four-source-options',page:6});
  }
  save(`prepared/lesson-${n}.parsed.json`,lesson);save(`prepared/lesson-${n}.adaptations.json`,changes);
  save(`prepared/lesson-${n}.brief.json`,lesson.pages.map(p=>({page:p.pageNumber,title:p.pageTitle,content:p.contentBlocks.map(b=>({presentation:b.presentation,text:b.text,images:b.embeddedImages?.length??0})),questions:p.questions.map(q=>({...q,raw:{...q.raw,paragraphs:q.raw.paragraphs?.map(p=>({...p,embeddedImages:undefined}))}}))})));
  const all=key(collect(lesson).join(' ')+collect(read(`prepared/lesson-${n}.exam.json`)).join(' ')),missing=[];
  for(const p of original.slice(config.start,config.exam??360)){
   const t=p.text.trim();if(key(t).length<9||/^\[[^\]]+\]$/u.test(t)||all.includes(key(t)))continue;
   if(changes.some(c=>c.index===p.index))continue;
   const stem=t.replace(/(?:נכון\s*\/\s*לא נכון|לא נכון|נכון)[.\s]*$/u,'').replace(/^[.\s]*(?:\d+|[א-ת])\.\s*/u,'').replace(/[.\s:–-]+$/u,'');if(all.includes(key(stem)))continue;
   const parts=t.split(/(?:^|[.\s])([א-ת])\.\s*/u).filter((_,i)=>i%2===0).filter(s=>key(s));if(parts.length>1&&parts.every(s=>all.includes(key(s))))continue;
   missing.push(p);
  }
  const questions=lesson.pages.flatMap(p=>p.questions),missingKeys=questions.filter(q=>q.parsed.options?.length&&!q.parsed.activityKind&&!q.parsed.correctOptionIndexes?.length);
  save(`prepared/lesson-${n}.coverage.json`,{missing,missingKeys:missingKeys.map(q=>({type:q.questionType,text:q.questionText,options:q.parsed.options}))});
  const row={lesson:n,fileId:source.fileId,name:lesson.meta.lessonName,sha256:createHash('sha256').update(bytes).digest('hex'),pages:lesson.pages.length,questions:questions.length,missing:missing.length,missingKeys:missingKeys.length,types:Object.fromEntries([...new Set(questions.map(q=>q.questionType))].map(t=>[t,questions.filter(q=>q.questionType===t).length]))};report.push(row);console.log(JSON.stringify(row));save('prepared/inspection.json',report);
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))await prepare();
