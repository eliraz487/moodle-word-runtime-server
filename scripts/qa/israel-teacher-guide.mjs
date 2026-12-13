import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {JSDOM,VirtualConsole} from 'jsdom';
import {chromium} from 'playwright';
import {contextForMoodle,readForm,fields,serialize,editQuestionUrl} from './audit-berakhot-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
import {buildToshbaTeacherGuideChapters} from '../../src/render/toshba-teacher-guide.ts';
import {achievements,stages,openAnswers,notes,pedagogyUrl} from './israel-teacher-guide-data.mjs';

const origin=process.env.MOODLE_ORIGIN??'https://artzi.lms.education.gov.il';
assert.equal(origin,'https://artzi.lms.education.gov.il');
const previousRoot=path.resolve('output/qa/live/israel-lesson2-teacher-guide-2026-11-02');
const root=path.resolve(process.env.ISRAEL_TEACHER_GUIDE_OUTPUT_DIR??previousRoot),prior=path.resolve('output/qa/live/israel-mitzvot-transfer-2026-11-02');
const cmid=1855576,protectedCmid=1855573,course=16845,sid=215561;
const read=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
const save=(file,value)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,typeof value==='string'?value:JSON.stringify(value,null,2));};
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const plain=html=>new JSDOM(`<body>${html??''}</body>`).window.document.body.textContent.replace(/\s+/gu,' ').trim();
const key=text=>text.normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const norm=value=>String(value??'').replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
function stableFields(values){
 const disabledDates=new Set(values.filter(f=>/^(?:timeopen|timeclose|completionexpected)\[enabled\]$/u.test(f.name)&&f.checked===false).map(f=>f.name.split('[')[0]));
 return values.filter(f=>!disabledDates.has(f.name.split('[')[0])).map(({options,...f})=>({...f,value:norm(f.value)}));
}
function worksheetDigest(snapshot){
 return hash({slots:snapshot.slots,questions:snapshot.forms.map(q=>({id:q.questionId,fields:stableFields(q.fields)})),content:snapshot.content.contentPages.map(p=>({id:p.contentId,name:p.contentName,html:norm(p.contentHtml)})),settings:stableFields(snapshot.settings),connections:snapshot.connections});
}
async function doc(c,url){const r=await c.get(url,{timeout:120000});assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);return new JSDOM(await r.text(),{url:r.url(),virtualConsole:new VirtualConsole()}).window.document;}
async function section(c){
 const d=await doc(c,`${origin}/course/view.php?id=${course}&sectionid=${sid}`),s=d.querySelector(`[data-id="${sid}"]`)?.closest('li.section')??[...d.querySelectorAll('a[href*="editsection.php"]')].find(a=>new URL(a.href).searchParams.get('id')===String(sid))?.closest('li.section');assert.ok(s);
 return{number:Number(s.id.replace('section-','')),items:[...s.querySelectorAll('[id^="module-"]')].map(e=>{const a=e.querySelector('a[href*="/mod/"][href*="view.php"]');return{cmid:Number(e.id.replace('module-','')),kind:a?new URL(a.href).pathname.split('/')[2]:'',name:e.querySelector('.activity-item')?.getAttribute('data-activityname')??e.querySelector('.activityname,.instancename')?.textContent.replace(/\s+/gu,' ').trim(),url:a?.href};})};
}
async function snapshot(c,id){
 const service=new MoodleQuestionSyncService({}),url=`${origin}/mod/moeworksheets/view.php?id=${id}`,questions=await service.listQuestions({worksheetUrl:url,authStorageState:await c.storageState()}),content=await service.listContentPages({worksheetUrl:url,authStorageState:await c.storageState()}),settings=fields(await readForm(c,`${origin}/course/modedit.php?update=${id}&return=1`)),edit=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${id}`);
 const slots=[...edit.querySelectorAll('li.slot')].map(e=>({id:e.id,questionId:new URL(e.querySelector('.activityinstance a').href).searchParams.get('id'),maxmark:new URL(e.querySelector('a.preview').href).searchParams.get('maxmark')}));
 const forms=[];for(const q of questions.questions)forms.push({...q,fields:fields(await readForm(c,editQuestionUrl(id,q.questionId)))});
 const pageNumbers=[...new Set(questions.questions.map(q=>Number(q.pageLabel.match(/\d+/u)[0])))],connections=[];
 for(const p of pageNumbers){const d=await doc(c,`${origin}/mod/moeworksheets/connect.php?cmid=${id}&page=${p}`);connections.push({page:p,contentId:d.querySelector('[name=contents]').value});}
 const stable={slots,questions:forms.map(q=>({id:q.questionId,fields:stableFields(q.fields)})),content:content.contentPages.map(p=>({id:p.contentId,name:p.contentName,html:norm(p.contentHtml)})),settings:stableFields(settings),connections};
 return{cmid:id,questions,content,settings,forms,connections,slots,digest:hash(stable)};
}
function promptText(html){
 const d=new JSDOM(`<body>${html}</body>`).window.document;d.querySelectorAll('script,style,img,button').forEach(e=>e.remove());
 const external=d.querySelector('[data-word-external-activity-prompt]');if(external)d.body.replaceChildren(external.cloneNode(true));
 for(const strong of d.querySelectorAll('strong'))if(/^\d+\.$/u.test(strong.textContent.trim()))strong.remove();
 d.querySelectorAll('br').forEach(e=>e.replaceWith(d.createTextNode('\n')));d.querySelectorAll('p').forEach(e=>e.append(d.createTextNode('\n')));
 return d.body.textContent.replace(/[ \t]+/gu,' ').replace(/\n\s*\n/gu,'\n').trim().replace(/^\d+\.\s*/u,'');
}
function closedAnswers(q){
 const value=name=>q.fields.find(f=>f.name===name)?.value??'';
 if(q.questionType==='qtype_multichoice')return q.fields.filter(f=>/^answer\[\d+\]\[text\]$/u.test(f.name)&&Number(value(`fraction[${f.name.match(/\d+/u)[0]}]`))>0).map(f=>plain(f.value));
 if(q.questionType==='qtype_match')return q.fields.filter(f=>/^subquestions\[\d+\]\[text\]$/u.test(f.name)&&plain(f.value)).map(f=>`${plain(f.value)} — ${plain(value(`subanswers[${f.name.match(/\d+/u)[0]}]`))}`);
 if(q.questionType==='qtype_ordering')return q.fields.filter(f=>/^answer\[\d+\](?:\[text\])?$/u.test(f.name)&&plain(f.value)).sort((a,b)=>Number(a.name.match(/\d+/u)[0])-Number(b.name.match(/\d+/u)[0])).map(f=>plain(f.value));
 if(['qtype_gapfill','qtype_wordselect'].includes(q.questionType))return [...new Set([...plain(value('questiontext[text]')).matchAll(/\[([^\[\]]+)\]/gu)].map(m=>m[1].replace(/^=/u,'')))];
 throw Error(`Unexpected closed question type ${q.questionType}`);
}
async function prepare(){
 const c=await contextForMoodle();try{
  assert.ok(!fs.existsSync(path.join(root,'before/lesson-1.json')),'Preserve the original baseline');
  const before=await section(c);assert.equal(before.number,10);save('before/section.json',before);
  for(const [n,id] of [[1,protectedCmid],[2,cmid]]){const s=await snapshot(c,id);save(`before/lesson-${n}.json`,s);console.log(JSON.stringify({snapshot:n,cmid:id,questions:s.questions.questionCount,content:s.content.contentCount}));}
  const original=JSON.parse(fs.readFileSync(path.join(prior,'prepared/lesson-2.parsed.json'))),live=read('before/lesson-2.json'),tasks=[];
  for(const q of live.forms){
   const name=q.questionName.match(/^עמוד (\d+) \| שאלה (\d+) \((.+)\)$/u);if(!name)continue;
   const number=Number(name[2]),page=Number(name[1]),provided=openAnswers[number];
   const answer=provided??{answerKind:'key',answers:closedAnswers(q),evaluation:['דיוק בכל רכיבי התשובה, לפי המפתח המופיע בדף העבודה.']};assert.ok(answer.answers.length);
   const sourceQuestion=original.pages.flatMap(p=>p.questions).find((unused,index)=>index+1===number);assert.ok(sourceQuestion);
   const prompt=q.questionType==='qtype_description'?sourceQuestion.questionText:promptText(q.fields.find(f=>f.name==='questiontext[text]').value);
   tasks.push({number,page,typeLabel:q.questionType==='qtype_moemarker'?'צביעת המשנה (כאמד״ט)':name[3],prompt,...answer,orderedAnswers:q.questionType==='qtype_ordering',achievementIds:achievements.filter(a=>a.questionNumbers.includes(number)).map(a=>a.id)});
  }
  assert.equal(tasks.length,23);assert.ok(tasks.every(t=>t.achievementIds.length>0));
  const input={
   discipline:'משנה',unitName:original.meta.unitName,lessonName:original.meta.lessonName,
   worksheetUrl:`${origin}/mod/moeworksheets/view.php?id=${cmid}`,
   imageUrl:'https://lomdot.education.gov.il/sulamot/toshba/wheatb.png',accentColor:'#983107',
   sources:['דברים כו, פסוקים א–ה, יא; בקובץ המורה מובא גם מקרא הביכורים בפסוקים ה–י','משנה ביכורים פרק ג, משנה א','משנה ביכורים פרק ג, משנה ב','פירוש משנת רפאל לשתי המשניות','תלמוד ירושלמי, ביכורים: תיאור שירת העולים'],
   overview:[original.meta.description,'מוקד ההוראה: המעבר מן הפסוקים אל פרטי המצווה במשנה, זיהוי רצף התהליך וביטויי שמחה והכרת הטוב.'],
   concepts:[
    {term:'מצוות ביכורים',explanation:'הבאת הפירות הראשונים משבעת המינים לבית המקדש ונתינתם לכהן, כהודיה על הארץ ועל פירותיה.'},
    {term:'מקרא ביכורים',explanation:'אמירת פסוקי דברים כו, ה–י בשעת ההבאה, המתארים את תולדות העם ואת ההודיה על הארץ והפירות.'},
    {term:'מפרישין ובכרה',explanation:'מפרישין: מבדילים ומייעדים את הפרי למצווה. בכרה: הבשילה ראשונה.'},
    {term:'גמי',explanation:'צמח גמיש המשמש לקשירה; במשנה נקשר בפרי כדי לסמנו.'},
    {term:'מעמד ועיר של מעמד',explanation:'אזור והעיר שבה מתכנסים אנשי יישוביו לקראת העלייה המשותפת לירושלים, לפי ההסבר הנלמד בשיעור.'},
    {term:'הממונה',explanation:'האחראי על אנשי המעמד, המכוון ומעודד אותם לקראת העלייה לירושלים.'},
   ],notes,pedagogyUrl,mappingStatus:'mixed',achievements,stages,
   references:[
    {label:'קובץ המורה: מצוות ביכורים וההישגים',url:'https://drive.google.com/file/d/1DDJzNgmLY-GGMCF7l9KO9mESga9-hiHJ/view'},
    {label:'קובץ התלמיד שעבר עריכת לשון',url:'https://drive.google.com/file/d/17UTiz8inUNrJ09mgg1oK-LY9E4xiKvaa/view'},
   ],
   pages:original.pages.map(p=>({number:p.pageNumber,title:p.pageTitle??p.contentBlocks.find(b=>b.presentation==='segmentTitle')?.text??`עמוד ${p.pageNumber}`,tasks:tasks.filter(t=>t.page===p.pageNumber).map(({page,...t})=>t)})),
  };
  save('prepared/input.json',input);const chapters=renderPrepared();
  console.log(JSON.stringify({status:'prepared',chapters:chapters.length,tasks:tasks.length,achievements:achievements.length,mappingStatus:input.mappingStatus}));
 }finally{await c.dispose();}
}
function renderPrepared(){
 const input=read('prepared/input.json');
 for(const task of input.pages.flatMap(p=>p.tasks)){
  if(task.typeLabel==='סידור פריטים')task.orderedAnswers=true;
  if(task.typeLabel==='MOE Marker')task.typeLabel='צביעת המשנה (כאמד״ט)';
 }
 save('prepared/input.json',input);
 const chapters=buildToshbaTeacherGuideChapters(input),docs=chapters.map(ch=>new JSDOM(ch.contentHtml).window.document),contains=(element,values)=>{
  for(const value of values)if(value)assert.ok(key(element.textContent).includes(key(value)),`Missing guide content: ${String(value).slice(0,65)}`);
 };
 contains(docs[0].body,[input.lessonName,input.unitName,...input.overview,...input.sources,...input.notes,...input.concepts.flatMap(c=>[c.term,c.explanation]),...(input.references??[]).map(r=>r.label)]);
 for(const skill of input.achievements){const el=[...docs[1].querySelectorAll('[data-guide-achievement]')].find(e=>e.getAttribute('data-guide-achievement')===skill.id);assert.ok(el);contains(el,[skill.label,skill.objective,skill.evidence,skill.sourceFocus]);}
 for(const [i,stage]of input.stages.entries())contains(docs[1].querySelector(`[data-guide-stage="${i+1}"]`),[stage.title,stage.action,stage.evidence,stage.pages]);
 for(const task of input.pages.flatMap(p=>p.tasks)){const el=docs[2].querySelector(`[data-guide-task="${task.number}"]`);assert.ok(el);contains(el,[...task.prompt.split('\n'),task.typeLabel,...task.answers,...task.evaluation,...(task.answerRows??[]).flatMap(row=>[row.label,row.value]),...task.achievementIds.map(id=>input.achievements.find(a=>a.id===id).label)]);}
 save('prepared/content-preservation.json',{unchangedPedagogicalInput:true,chapters:chapters.length,tasks:input.pages.reduce((n,p)=>n+p.tasks.length,0),achievements:input.achievements.length,checked:['prompts','answers','evaluation','achievement-mappings','source-focus','concepts','teaching-stages','sources','notes']});
 save('prepared/chapters.json',chapters);
 chapters.forEach((chapter,i)=>save(`prepared/chapter-${i+1}.html`,`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${chapter.title}</title></head><body style="margin:0;padding:24px;background:white;">${chapter.contentHtml}</body></html>`));return chapters;
}
async function visual(){
 const browser=await chromium.launch({channel:'chrome',headless:true});try{
  const tab=await browser.newPage(),report=[];
  for(const [i]of read('prepared/chapters.json').entries())for(const width of [1440,390]){
   await tab.setViewportSize({width,height:1000});await tab.goto(pathToFileURL(path.join(root,`prepared/chapter-${i+1}.html`)).href,{waitUntil:'networkidle'});await tab.evaluate(()=>document.fonts.ready);
   const metrics=await tab.evaluate(async()=>{const e=document.querySelector('.toshba-teacher-guide'),images=[...e.querySelectorAll('img')];await Promise.all(images.map(i=>i.decode().catch(()=>{})));return{viewport:innerWidth,scroll:document.documentElement.scrollWidth,brokenImages:images.filter(i=>!i.naturalWidth).length,bodyFont:getComputedStyle(e).fontSize,tasks:e.querySelectorAll('[data-guide-task]').length};});assert.ok(metrics.scroll<=width+2);assert.equal(metrics.brokenImages,0);assert.equal(metrics.bodyFont,'18px');
   await tab.screenshot({path:path.join(root,`prepared/chapter-${i+1}-${width}-top.png`),fullPage:false});await tab.screenshot({path:path.join(root,`prepared/chapter-${i+1}-${width}-full.png`),fullPage:true});
   const interaction=await verifyDisclosure(tab,width);report.push({chapter:i+1,...metrics,...interaction});console.log(JSON.stringify(report.at(-1)));
  }
  save('prepared/visual-qa.json',report);
 }finally{await browser.close();}
}
async function verifyDisclosure(tab,width){
 const state=await tab.locator('.toshba-teacher-guide details').evaluateAll(elements=>elements.map(el=>el.open));
 const first=tab.locator('.toshba-teacher-guide details > summary').first();
 if(state.length){
  await first.focus();await first.press('Enter');const toggled=await tab.locator('.toshba-teacher-guide details').evaluateAll(elements=>elements.map(el=>el.open));assert.equal(toggled[0],!state[0]);assert.deepEqual(toggled.slice(1),state.slice(1));
  await first.press('Enter');
 }
 await tab.locator('.toshba-teacher-guide details').evaluateAll(elements=>elements.forEach(el=>el.open=true));
 const expanded=await tab.evaluate(()=>({scroll:document.documentElement.scrollWidth,answers:[...document.querySelectorAll('[data-guide-answer]')].map(el=>({height:el.getBoundingClientRect().height,font:getComputedStyle(el).fontSize}))}));assert.ok(expanded.scroll<=width+4);assert.ok(expanded.answers.every(a=>a.height>0&&a.font==='18px'));
 const anchors=await tab.locator('.toshba-teacher-guide nav a').evaluateAll(elements=>elements.map(el=>({hash:el.hash,target:!!document.getElementById(el.hash.slice(1))})));assert.ok(anchors.every(a=>a.target));
 await tab.locator('.toshba-teacher-guide details').evaluateAll((elements,state)=>elements.forEach((el,i)=>el.open=state[i]),state);
 return{disclosures:state.length,keyboardTogglePassed:state.length>0,expandedScroll:expanded.scroll,answerPanels:expanded.answers.length,pageAnchors:anchors.length};
}

async function submit(c,form,overrides){
 const values=serialize(form);for(const [name,value]of Object.entries(overrides))values.set(name,String(value));
 const r=await c.post(form.action,{data:values.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);
 const d=new JSDOM(await r.text(),{url:r.url(),virtualConsole:new VirtualConsole()}).window.document;
 if(d.querySelector('form.mform')&&new URL(r.url()).pathname===new URL(form.action).pathname){
  save('live/native-form-error.json',{path:new URL(r.url()).pathname,errors:[...d.querySelectorAll('.invalid-feedback,[id^=id_error]')].map(e=>e.textContent.trim()).filter(Boolean)});throw Error('Moodle kept the submitted form open; inspect native-form-error.json');
 }
 return{d,url:r.url()};
}
function chaptersAt(d){return [...d.querySelectorAll('.book_toc li')].map(li=>{const a=[...li.querySelectorAll('a[href]')].find(a=>new URL(a.href).pathname==='/mod/book/view.php'&&new URL(a.href).searchParams.has('chapterid')),strong=li.querySelector('strong');return{title:(a?.getAttribute('title')??a?.textContent??strong?.textContent??'').replace(/^\s*\d+\.\s*/u,'').trim(),url:a?.href??null};}).filter(c=>c.title);}
async function orderBookChapters(c,ledger,chapters){
 const expected=chapters.map(ch=>ch.title),before=chaptersAt(await doc(c,ledger.bookUrl)).map(ch=>ch.title);assert.deepEqual([...before].sort(),[...expected].sort());let moves=0;
 for(const [index,title]of expected.entries())for(let guard=0;guard<chapters.length;guard++){
  const d=await doc(c,ledger.bookUrl),items=chaptersAt(d),position=items.findIndex(item=>item.title===title);assert.ok(position>=index);if(position===index)break;
  const li=[...d.querySelectorAll('.book_toc li')][position],up=[...li.querySelectorAll('a[href]')].find(a=>/^העברת פרק מעלה/u.test(a.getAttribute('title')??''));assert.ok(up);
  const url=new URL(up.href);assert.equal(url.origin,origin);assert.equal(url.pathname,'/mod/book/move.php');assert.equal(url.searchParams.get('id'),String(ledger.bookCmid));
  await doc(c,url.href);moves++;
 }
 const after=chaptersAt(await doc(c,ledger.bookUrl)).map(ch=>ch.title);assert.deepEqual(after,expected);save('live/chapter-order.json',{before,after,moves});
}

async function publish(){
 const c=await contextForMoodle();try{
  const chapters=read('prepared/chapters.json'),before=read('before/section.json'),current=await section(c),name=`מדריך למורה - 2. ${read('prepared/input.json').lessonName}`;
  const ledgerFile='live/ledger.json';let ledger=fs.existsSync(path.join(root,ledgerFile))?read(ledgerFile):null;
  if(ledger&&!ledger.bookCmid){
   assert.equal(ledger.status,'started');assert.equal(ledger.name,name);
   const matches=current.items.filter(i=>i.kind==='book'&&i.name===name);assert.equal(matches.length,1,'Inspect incomplete creation before retrying; never create a duplicate');
   const settings=fields(await readForm(c,`${origin}/course/modedit.php?update=${matches[0].cmid}&return=1`));assert.equal(settings.find(f=>f.name==='visible').value,'0');
   Object.assign(ledger,{status:'book-created',bookCmid:matches[0].cmid,bookUrl:matches[0].url,recoveredAfterCreateRedirect:true});save(ledgerFile,ledger);
  }
  if(!ledger){assert.deepEqual(current,before,'Section changed since preparation');assert.ok(!current.items.some(i=>i.kind==='book'&&i.name===name));ledger={status:'started',name,started:new Date().toISOString()};save(ledgerFile,ledger);
   const d=await doc(c,`${origin}/course/modedit.php?add=book&type&course=${course}&section=${current.number}&return=0&beforemod=1855574`),form=[...d.forms].find(f=>f.querySelector('[name=modulename][value=book]'));assert.ok(form);assert.equal(form.querySelector('[name=course]').value,String(course));
   const overrides={name,visible:0,'introeditor[text]':'<p dir="rtl">מדריך הוראה, הישגים ותשובות למורה לשיעור 2: מצוות ביכורים.</p>','introeditor[format]':1};
   if(form.querySelector('[name=customtitles]'))overrides.customtitles=1;if(form.querySelector('[name=numbering]'))overrides.numbering=0;
   const result=await submit(c,form,overrides),url=new URL(result.url);let bookId=url.pathname==='/mod/book/view.php'?url.searchParams.get('id'):url.pathname==='/mod/book/edit.php'?url.searchParams.get('cmid'):null;
   if(!bookId)bookId=(await section(c)).items.find(i=>i.kind==='book'&&i.name===name)?.cmid;assert.ok(bookId);Object.assign(ledger,{status:'book-created',bookCmid:Number(bookId),bookUrl:`${origin}/mod/book/view.php?id=${bookId}`});save(ledgerFile,ledger);
  }
  assert.ok(ledger.bookCmid,'Inspect interrupted creation before retrying');
  for(const [i,chapter]of chapters.entries()){
   const page=await doc(c,ledger.bookUrl),existing=chaptersAt(page);if(existing.some(ch=>ch.title===chapter.title))continue;
   const d=await doc(c,`${origin}/mod/book/edit.php?cmid=${ledger.bookCmid}${i?`&pagenum=${i+1}`:''}`),form=[...d.forms].find(f=>f.querySelector('[name="content_editor[text]"]'));assert.ok(form);
   await submit(c,form,{title:chapter.title,'content_editor[text]':chapter.contentHtml,'content_editor[format]':1,subchapter:0});console.log(JSON.stringify({createdChapter:i+1,title:chapter.title}));
  }
  await orderBookChapters(c,ledger,chapters);
  const after=await section(c);assert.deepEqual(after.items.filter(i=>i.cmid!==ledger.bookCmid),before.items);assert.deepEqual(after.items.slice(0,2).map(i=>i.cmid),[protectedCmid,cmid]);
  assert.deepEqual(chaptersAt(await doc(c,ledger.bookUrl)).map(ch=>ch.title),chapters.map(ch=>ch.title));
  const bookSettings=fields(await readForm(c,`${origin}/course/modedit.php?update=${ledger.bookCmid}&return=1`));assert.equal(bookSettings.find(f=>f.name==='visible').value,'0');save('live/book-settings.json',bookSettings);
  Object.assign(ledger,{status:'published',chapters:chapters.map(ch=>({title:ch.title,questions:ch.questionCount}))});save(ledgerFile,ledger);save('live/section.json',after);console.log(JSON.stringify({status:ledger.status,url:ledger.bookUrl,hiddenFromStudents:true}));
 }finally{await c.dispose();}
}

async function verify(){
 const c=await contextForMoodle(),browser=await chromium.launch({channel:'chrome',headless:true});try{
  const ledger=read('live/ledger.json'),chapters=read('prepared/chapters.json'),b=await browser.newContext({storageState:await c.storageState(),viewport:{width:1440,height:1000}}),tab=await b.newPage(),book=await doc(c,ledger.bookUrl),items=chaptersAt(book);assert.equal(items.length,3);
  assert.deepEqual(items.map(item=>item.title),chapters.map(chapter=>chapter.title));
  const results=[];
  for(const [i,item]of items.entries()){
   const url=item.url??ledger.bookUrl,d=await doc(c,url),content=d.querySelector('.book_content');assert.ok(content);assert.equal(key(plain(content.innerHTML)),key(plain(chapters[i].contentHtml)));
   await tab.goto(url,{waitUntil:'domcontentloaded',timeout:90000});await tab.locator('.book_content .toshba-teacher-guide').waitFor();await tab.evaluate(()=>document.fonts.ready);
   const widths=[];
   for(const width of [1440,390]){
    await tab.setViewportSize({width,height:width===390?844:1000});const measured=await tab.evaluate(async()=>{const e=document.querySelector('.toshba-teacher-guide'),images=[...e.querySelectorAll('img')];await Promise.all(images.map(i=>i.decode().catch(()=>{})));return{width:innerWidth,documentWidth:document.documentElement.scrollWidth,guideWidth:e.getBoundingClientRect().width,guideScroll:e.scrollWidth,questions:e.querySelectorAll('[data-guide-task]').length,brokenImages:images.filter(i=>!i.naturalWidth).length,heading:e.querySelector('h1').textContent,font:getComputedStyle(e).fontFamily,bodyFont:getComputedStyle(e).fontSize};});assert.equal(measured.brokenImages,0);assert.ok(measured.documentWidth<=width+4);assert.ok(measured.guideScroll<=measured.guideWidth+4);const interaction=await verifyDisclosure(tab,width);widths.push({...measured,...interaction});await tab.screenshot({path:path.join(root,`live/chapter-${i+1}-${width}.png`),fullPage:true});
   }
   results.push({title:item.title,url,widths});save('live/chapter-verification.json',results);console.log(JSON.stringify({chapter:i+1,viewports:2,questions:widths[0].questions}));
  }
  const preservation=[];
  for(const [n,id]of[[1,protectedCmid],[2,cmid]]){const after=await snapshot(c,id),before=read(`before/lesson-${n}.json`);save(`live/lesson-${n}-after.json`,after);assert.equal(worksheetDigest(after),worksheetDigest(before),`Worksheet ${n} changed`);preservation.push({lesson:n,cmid:id,digest:worksheetDigest(after),questions:after.questions.questionCount,contentPages:after.content.contentCount,unchanged:true,ignoredInactiveDateGroups:['timeopen','timeclose','completionexpected']});save('live/worksheet-preservation.json',preservation);console.log(JSON.stringify({worksheet:n,unchanged:true}));}
  Object.assign(ledger,{status:'verified',finished:new Date().toISOString(),worksheetsUnchanged:[cmid,protectedCmid]});save('live/ledger.json',ledger);
 }finally{await browser.close();await c.dispose();}
}

async function bookChapterForms(c,ledger){
 const main=await doc(c,ledger.bookUrl),items=chaptersAt(main),links=new Map();
 for(const item of items)if(item.url)links.set(item.title,item.url);
 if(items.some(item=>!item.url)){
  const alternate=items.find(item=>item.url);assert.ok(alternate);
  for(const item of chaptersAt(await doc(c,alternate.url)))if(item.url)links.set(item.title,item.url);
 }
 const result=[];
 for(const item of items){
  const url=links.get(item.title);assert.ok(url);
  const id=new URL(url).searchParams.get('chapterid');assert.match(id,/^\d+$/u);
  const editUrl=`${origin}/mod/book/edit.php?cmid=${ledger.bookCmid}&id=${id}`,d=await doc(c,editUrl),form=[...d.forms].find(f=>f.querySelector('[name="content_editor[text]"]'));assert.ok(form);
  assert.equal(form.querySelector('[name=cmid]').value,String(ledger.bookCmid));
  assert.equal(form.querySelector('[name=title]').value,item.title);
  result.push({id,editUrl,title:item.title,contentHtml:form.querySelector('[name="content_editor[text]"]').value,fields:fields(form)});
 }
 return result;
}
async function backupRedesign(){
 assert.notEqual(root,previousRoot,'Use a separate output directory for the redesign');
 const previous=name=>JSON.parse(fs.readFileSync(path.join(previousRoot,name),'utf8')),ledger=previous('live/ledger.json');assert.equal(ledger.bookCmid,1855584);
 const c=await contextForMoodle();try{
  const chapters=await bookChapterForms(c,ledger),expected=previous('prepared/chapters.json');
  assert.deepEqual(chapters.map(ch=>ch.title),expected.map(ch=>ch.title));
  chapters.forEach((ch,i)=>assert.equal(key(plain(ch.contentHtml)),key(plain(expected[i].contentHtml)),'Book changed manually; reconcile before redesigning'));
  if(fs.existsSync(path.join(root,'before/book-chapters.json')))assert.deepEqual(chapters.map(ch=>({title:ch.title,html:norm(ch.contentHtml)})),read('before/book-chapters.json').map(ch=>({title:ch.title,html:norm(ch.contentHtml)})));
  else save('before/book-chapters.json',chapters);
  const settings=fields(await readForm(c,`${origin}/course/modedit.php?update=${ledger.bookCmid}&return=1`));
  if(fs.existsSync(path.join(root,'before/book-settings.json')))assert.deepEqual(stableFields(settings),stableFields(read('before/book-settings.json')));
  else save('before/book-settings.json',settings);
  const currentSection=await section(c);if(fs.existsSync(path.join(root,'before/section.json')))assert.deepEqual(currentSection,read('before/section.json'));else save('before/section.json',currentSection);
  for(const [n,id]of[[1,protectedCmid],[2,cmid]]){const s=await snapshot(c,id),file=`before/lesson-${n}.json`;if(fs.existsSync(path.join(root,file)))assert.equal(worksheetDigest(s),worksheetDigest(read(file)));else save(file,s);console.log(JSON.stringify({backedUpWorksheet:n}));}
  save('prepared/input.json',previous('prepared/input.json'));save('live/ledger.json',{...ledger,status:'redesign-prepared',previousVerifiedAt:ledger.finished});
  renderPrepared();console.log(JSON.stringify({status:'redesign-prepared',book:ledger.bookCmid,chapters:chapters.length}));
 }finally{await c.dispose();}
}
async function updateBookDesign(){
 const c=await contextForMoodle();try{
  const ledger=read('live/ledger.json'),baseline=read('before/book-chapters.json'),chapters=read('prepared/chapters.json');assert.equal(ledger.bookCmid,1855584);
  assert.deepEqual(await section(c),read('before/section.json'),'Section changed since the redesign backup');
  const current=await bookChapterForms(c,ledger);assert.deepEqual(current.map(ch=>ch.id),baseline.map(ch=>ch.id));
  assert.deepEqual(chapters.map(ch=>ch.title),baseline.map(ch=>ch.title));
  for(const [i,item]of current.entries()){
   const content=norm(item.contentHtml);assert.ok(content===norm(baseline[i].contentHtml)||key(plain(content))===key(plain(chapters[i].contentHtml)),'Chapter edited after backup; do not overwrite');
   if(content===norm(chapters[i].contentHtml))continue;
   const d=await doc(c,item.editUrl),form=[...d.forms].find(f=>f.querySelector('[name="content_editor[text]"]'));assert.ok(form);
   assert.equal(norm(form.querySelector('[name="content_editor[text]"]').value),content,'Chapter changed while updating');
   await submit(c,form,{'content_editor[text]':chapters[i].contentHtml});console.log(JSON.stringify({updatedChapter:i+1}));
  }
  const after=await bookChapterForms(c,ledger);after.forEach((ch,i)=>{
   assert.equal(key(plain(ch.contentHtml)),key(plain(chapters[i].contentHtml)));
   const stable=chapter=>stableFields(chapter.fields.filter(f=>f.name!=='content_editor[text]'));assert.deepEqual(stable(ch),stable(baseline[i]));
  });
  assert.deepEqual(await section(c),read('before/section.json'));
  const settings=fields(await readForm(c,`${origin}/course/modedit.php?update=${ledger.bookCmid}&return=1`));assert.deepEqual(stableFields(settings),stableFields(read('before/book-settings.json')));assert.equal(settings.find(f=>f.name==='visible').value,'0');
  save('live/book-settings.json',settings);save('live/book-chapters.json',after);Object.assign(ledger,{status:'redesign-published',designVersion:'v2'});save('live/ledger.json',ledger);console.log(JSON.stringify({status:ledger.status,url:ledger.bookUrl}));
 }finally{await c.dispose();}
}
function diagnose(){
 const before=read('before/lesson-1.json'),after=read('live/lesson-1-after.json');
 const diff=(left,right)=>{const a=Object.fromEntries(left.map(f=>[f.name,f.checked??norm(f.value)])),b=Object.fromEntries(right.map(f=>[f.name,f.checked??norm(f.value)]));return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(name=>JSON.stringify(a[name])!==JSON.stringify(b[name]));};
 console.log(JSON.stringify({slotsSame:hash(before.slots)===hash(after.slots),connectionsSame:hash(before.connections)===hash(after.connections),contentSame:hash(before.content.contentPages)===hash(after.content.contentPages),settingsDiff:diff(before.settings,after.settings),questions:before.forms.flatMap(q=>{const a=after.forms.find(a=>a.slotId===q.slotId),changed=diff(q.fields,a.fields);return changed.length||a.questionId!==q.questionId?[{slot:q.slotId,changed}]:[];})}));
}
const mode=process.argv[2];if(mode==='prepare')await prepare();else if(mode==='backup-redesign')await backupRedesign();else if(mode==='render')renderPrepared();else if(mode==='visual')await visual();else if(mode==='publish'){assert.ok(process.argv.includes('--apply'));await publish();}else if(mode==='update-design'){assert.ok(process.argv.includes('--apply'));await updateBookDesign();}else if(mode==='verify')await verify();else if(mode==='diagnose')diagnose();else throw Error('Choose prepare, backup-redesign, render, visual, publish --apply, update-design --apply, verify, or diagnose');
