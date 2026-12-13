import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {root,load,save,parse,plain,value,cmid,courseId} from './halacha-lesson-1-review.mjs';

assert.ok(!fs.existsSync(path.join(root,'plan.json')),'Preserve an existing applied plan');
const before=load('before.json'),source=JSON.parse(fs.readFileSync('output/qa/live/halacha-transfer-2026-10-19/unit-1/prepared/lesson-1.parsed.json','utf8'));
const questions=[],contents=[],additions=[];
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const style="direction:rtl;text-align:right;font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;box-sizing:border-box;overflow-wrap:anywhere;";
const p=text=>`<p style="margin:0 0 0.75rem;">${esc(text)}</p>`;
const normal=html=>`<div dir="rtl" style="${style}">${html}</div>`;
const old=n=>before.questions.find(q=>q.slot===`slot-${202472+n}`);
const content=n=>before.content.find(c=>c.id===before.connections.find(c=>c.page===n).contentId);
function qchange(n,values,reason){const q=old(n);assert.ok(q);let item=questions.find(i=>i.slot===q.slot);if(!item){item={slot:q.slot,qid:q.qid,values:{},reasons:[]};questions.push(item);}Object.assign(item.values,values);item.reasons.push(reason);}
function prompt(n,body){const d=parse(value(old(n).fields,'questiontext[text]'));const number=[...d.querySelectorAll('strong')].find(e=>/^\d+\.$/u.test(e.textContent.trim()));assert.ok(number?.nextElementSibling);number.nextElementSibling.innerHTML=body;const html=d.body.innerHTML;d.defaultView.close();return html;}
function numbered(body){return prompt(1,body);}
function parts(n){const d=parse(content(n).html),parts=[...d.body.children].map(e=>e.outerHTML);d.defaultView.close();return parts;}
function boxBody(html){const d=parse(html),node=d.querySelector('[style*="font-size: 1.125rem"]');assert.ok(node);const body=node.innerHTML;d.defaultView.close();return body;}
function withBoxBody(html,body){const d=parse(html),node=d.querySelector('[style*="font-size: 1.125rem"]');assert.ok(node);node.innerHTML=body;const result=d.body.innerHTML;d.defaultView.close();return result;}
function header(title){const d=parse(parts(3)[0]);d.querySelector('h2').textContent=title;d.querySelector('h2').style.letterSpacing='0';const h=d.body.innerHTML;d.defaultView.close();return h;}
function changeContent(n,html,reason){const c=content(n);contents.push({id:c.id,url:c.url,before:c.html,after:html,reason});}
function add(key,page,kind,html,sourceFields){const item={key,page,kind,html,mark:kind==='description'?'0':'1',sourceFields};additions.push(item);return item;}
const blue=parts(3)[2],primary=parts(2)[1],summaryTemplate=parts(8)[3];
function summary(text){const d=parse(summaryTemplate),body=d.querySelector('div[dir="rtl"][style*="text-align: right"]');assert.ok(body);body.innerHTML=p(text);const html=d.body.innerHTML;d.defaultView.close();return html;}

// Apply highlights at their original run positions, never by global word replacement.
function highlightedBody(q){return q.raw.paragraphs.map(par=>{
 let out='',selected='';const flush=()=>{if(selected){const lead=selected.match(/^\s*/u)[0],tail=selected.match(/\s*$/u)[0],trimmed=selected.trim(),prefix=trimmed.match(/^['"]+/u)?.[0]??'',suffix=trimmed.match(/['"]+$/u)?.[0]??'',text=trimmed.slice(prefix.length,trimmed.length-suffix.length);out+=esc(lead+prefix)+(text?`[${esc(text)}]`:'')+esc(suffix+tail);selected='';}};
 for(const run of par.runs){if(run.style?.highlight==='yellow')selected+=run.text;else{flush();out+=esc(run.text);}}flush();
 assert.equal(plain(out.replaceAll('[','').replaceAll(']','')),par.text,'Highlight wrapping must preserve the complete source text');return `<p style="margin:0 0 0.75rem;">${out}</p>`;
}).join('');}

const introDescription=source.meta.description;
const intro=`<section dir="rtl" style="${style}background:#fff;margin:1.25rem auto;padding:1.5rem;max-width:960px;">
<img src="https://lomdot.education.gov.il/sulamot/toshba/shabat.png" alt="נרות שבת, חלות וכוס קידוש" width="260" height="237" style="display:block;max-width:100%;height:auto;margin:0 auto 1.5rem;">
<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:1.25rem;margin-bottom:1.5rem;">
<span style="font-size:6rem;line-height:1;font-weight:800;color:#1565c0;">1</span><div><h2 style="font-size:2.625rem;line-height:1.2;margin:0;color:#1565c0;">ארבעת יסודות השבת</h2><p style="font-size:1.25rem;margin:0.5rem 0 0;color:#1565c0;">מבוא להלכות שבת – שפת השבת</p></div></div>
<div style="max-width:800px;margin:auto;border-top:1px solid #d7e6f6;padding-top:1.25rem;"><h3 style="font-size:1.375rem;color:#1565c0;margin:0 0 0.75rem;">מה נלמד היום?</h3>${p(introDescription)}</div></section>`;

changeContent(1,parts(1)[0]+normal(p('כאן יצורף סרטון.')),'replace-producer-script-with-requested-video-placeholder');
// The poll already has the ten requested options and no answer key; do not recreate it.
assert.equal(before.activities[0].fields.filter(f=>/^option\[\d+\]$/u.test(f.name)&&f.value).length,10);
qchange(3,{responseformat:'editor',responsefieldlines:'5',attachments:'0',attachmentsrequired:'0'},'remove-upload-control-and-requirement-keep-original-instruction');
const kiddush=value(old(5).fields,'questiontext[text]');const kd=parse(kiddush);let text=kd.querySelector('p').textContent;
text=text.replace('זִכָּרוֹן לְמַעֲשֵׂה בְרֵאשִׁית','{זִכָּרוֹן} {לְמַעֲשֵׂה} {בְרֵאשִׁית}').replace('זֵכֶר לִיצִיאַת מִצְרָיִם','{זֵכֶר} {לִיצִיאַת} {מִצְרָיִם}');
assert.equal((text.match(/\{[^}]+\}/gu)??[]).length,6);kd.querySelector('p').textContent=text;qchange(5,{'questiontext[text]':kd.body.innerHTML,delimitchars:'{}'},'correct-two-events-without-grading-optional-bracketed-text');kd.defaultView.close();
const rashbam='כשהגיע יום השבת כבר ברא הקב״ה כל צורכי הבריות ומזונותם, ונמצא השבת מבורך מכל טוב. ולכן ויקדשהו – לשבות בו לעדות, כמו ששבת הקב״ה, שברא תחילה את הכל ואחר כך שבת.';
add('rashbam',2,'description',normal(p('קראו את דברי הרשב״ם בפירושו לעשרת הדיברות:')+p(rashbam)+p('(רשב״ם, שמות כ׳, י׳)')));
changeContent(2,parts(2).slice(0,2).join(''),'move-rashbam-once-between-original-questions-5-and-6');
for(let i=0;i<4;i++){
 const name=`subquestions[${i}][text]`,d=parse(value(old(8).fields,name));d.body.insertAdjacentHTML('afterbegin',`<strong>${['א','ב','ג','ד'][i]}.</strong> `);qchange(8,{[name]:d.body.innerHTML},'label-matching-statements');d.defaultView.close();
}
qchange(9,{'questiontext[text]':prompt(9,highlightedBody(source.pages[1].questions[4])),fixedgapsize:false},'restore-exact-run-position-gaps-and-compact-fields');
const c3=parts(3),verses=value(old(10).fields,'questiontext[text]').replaceAll('[','').replaceAll(']','');
assert.ok(boxBody(blue).includes('הרמב')); // Keep the existing Rambam source completely unchanged.
changeContent(3,c3[0]+withBoxBody(primary,verses)+withBoxBody(primary,c3[1])+c3[2],'style-two-biblical-sources-keep-rambam-source');
qchange(12,{'answer[3][text]':'','fraction[3]':'0.0'},'remove-page-summary-from-choice-options');
add('summary3',3,'description',summary('בחלקים הבאים של השיעור נלמד מה נכלל בכל אחד מארבעת יסודות דיני השבת: שמור, זכור, כבוד ועונג.'));
const c4=parts(4),c4d=parse(c4[1]),c4p=[...c4d.querySelectorAll('p')];assert.equal(c4p.length,4);
changeContent(4,c4[0]+normal(c4p[1].outerHTML)+withBoxBody(blue,c4p.slice(2).map(p=>p.outerHTML).join('')),'remove-crossed-out-intro-and-style-ramban-as-early-commentary');c4d.defaultView.close();
qchange(14,{'questiontext[text]':prompt(14,highlightedBody(source.pages[3].questions[1])),fixedgapsize:false},'restore-source-gaps-without-matching-prefixes-or-repeating-shabbat');
const c5=parts(5),c5d=parse(c5[1]),c5body=c5d.querySelector('[style*="font-size: 1.125rem"]');assert.ok(plain(c5body.firstElementChild.outerHTML).includes('בספר המצוות'));const c5lead=c5body.firstElementChild.outerHTML;c5body.firstElementChild.remove();
changeContent(5,c5[0]+normal(c5lead)+c5d.body.innerHTML,'move-rambam-introduction-outside-quote');c5d.defaultView.close();
const c6=parts(6),c6d=parse(c6[1]),c6body=c6d.querySelector('[style*="font-size: 1.125rem"]');assert.ok(plain(c6body.lastElementChild.outerHTML).startsWith('בהלכה זו'));const c6comment=c6body.lastElementChild.outerHTML;c6body.lastElementChild.remove();
assert.equal(c6.length,3);changeContent(6,c6[0]+c6d.body.innerHTML+normal(c6comment),'separate-explanation-from-source-and-move-listening-instruction-to-question');c6d.defaultView.close();
const q17original=parse(value(old(17).fields,'questiontext[text]'));const q17number=[...q17original.querySelectorAll('strong')].find(e=>/^\d+\.$/u.test(e.textContent.trim()));
qchange(17,{'questiontext[text]':prompt(17,c6[2]+q17number.nextElementSibling.innerHTML),responsefieldlines:'5'},'put-listening-instruction-before-response-and-shorten-editor');q17original.defaultView.close();
const new18=add('four-preparations',7,'essayautograde',numbered(p('מהן ארבעת הדרכים לכבד את השבת המופיעות בתמונות בצד ימין?')),old(18).fields);
new18.values={responseformat:'editor',responsefieldlines:'10',attachments:'0',attachmentsrequired:'0','responsetemplate[text]':'<p>א.</p><p>ב.</p><p>ג.</p><p>ד.</p>',enableautograde:'0'};
const q18text=plain(value(old(18).fields,'questiontext[text]')).replace(/^18\.\s*/u,'');qchange(18,{'questiontext[text]':prompt(18,p(q18text+' הסבירו את תשובתכם.')),responsefieldlines:'5'},'add-explanation-request-and-shorten-editor');
const c8=parts(8);assert.equal(c8.length,6);
changeContent(8,c8.slice(0,3).join(''),'keep-ramban-on-page-8-move-summary-left-and-story-to-page-9');
add('summary8',8,'description',c8[3]);
const newContent={key:'deepening',name:'עמוד 9 | העמקה',html:header('העמקה')+c8.slice(4).join('')};
const q21paras=source.pages[7].questions[2].questionText.split('\n');assert.equal(q21paras.length,2);
qchange(21,{'questiontext[text]':prompt(21,p(q21paras[0])),responsefieldlines:'5'},'split-open-question-into-independent-responses');
const second21=add('external-actions-second',8,'essayautograde',numbered(p(q21paras[1])),old(21).fields);second21.values={responsefieldlines:'5',enableautograde:'0'};
changeContent(9,parts(9)[0]+normal(p('היזכרו בסרטון הפתיחה.')),'opening-video-reminder-without-inventing-missing-link');
const match22=[['שמור – "שמור את יום השבת לקדשו"','להיות פנויים לעסוק בקודש'],['זכור – "זכור את יום השבת לקדשו"','לציין את הייחודיות של השבת'],['עונג – "וקראת לשבת ענג"','לענג את הגוף ואת הנשמה'],['כבוד – "לקדוש ה׳ מכובד"','להתכונן לשבת כמו לאירוע חשוב']];
function matching(n,pairs){const q=old(n);for(const f of q.fields.filter(f=>/^subquestions\[\d+\]\[text\]$|^subanswers\[\d+\]$/u.test(f.name)))qchange(n,{[f.name]:''},'remove-table-header-artifacts');for(const[i,[a,b]]of pairs.entries())qchange(n,{[`subquestions[${i}][text]`]:normal(esc(a)),[`subanswers[${i}]`]:b},'restore-source-table-pairs');}
matching(22,match22);matching(23,source.pages[8].questions[1].parsed.pairs.slice(1).map(p=>[p.right,p.left]));
qchange(24,{'questiontext[text]':prompt(24,p('היזכרו בסרטון שמופיע בפתיחה. איזה מבין היסודות לא מופיע בשבת כאשר ״מקיימים אותה״ ביום שלישי? מדוע השבת שלהם ״חסרה״?')),responsefieldlines:'5'},'replace-final-reflection-as-requested');
qchange(25,{'questiontext[text]':content(10).html},'display-approved-final-summary-at-full-width-without-placeholder');
const pages=[
 ['slot-202473','slot-202474','slot-202475'],
 ['slot-202477','rashbam','slot-202478','slot-202479','slot-202480','slot-202481'],
 ['slot-202482','slot-202483','slot-202484','summary3'],
 ['slot-202485','slot-202486'],['slot-202487','slot-202488'],['slot-202489'],
 ['four-preparations','slot-202490'],['slot-202491','summary8'],['slot-202492','slot-202493','external-actions-second'],
 ['slot-202494','slot-202495','slot-202496'],['slot-202497']
];
let number=0;const descriptionKeys=new Set(['rashbam','summary3','summary8','slot-202497']);
for(const [i,list]of pages.entries())for(const item of list){
 if(descriptionKeys.has(item))continue;number++;
 const q=before.questions.find(q=>q.slot===item),newQ=additions.find(q=>q.key===item);
 const fields=q?(questions.find(p=>p.slot===item)?.values??{}):{};
 const field=q?.type==='qtype_wordselect'?'introduction[text]':'questiontext[text]';
 const html=q?(fields[field]??value(q.fields,field)):newQ.html,d=parse(html),num=[...d.querySelectorAll('strong')].find(e=>/^\d+\.$/u.test(e.textContent.trim()));assert.ok(num,`Numbered prompt required: ${item}`);num.textContent=`${number}.`;
 if(q)qchange(Number(item.replace('slot-',''))-202472,{[field]:d.body.innerHTML,name:`עמוד ${i+1} | שאלה ${number}`},'keep-continuous-numbering-after-removal-and-additions');
 else{newQ.html=d.body.innerHTML;newQ.name=`עמוד ${i+1} | שאלה ${number}`;}d.defaultView.close();
}
assert.equal(number,25);assert.equal(pages.flat().length,29);
const plan={cmid,courseId,questions,contents,additions,newContent,pages,removeSlots:['slot-202476'],settings:{'introeditor[text]':intro},connections:[...before.connections.slice(0,8),{page:9,contentKey:'deepening'},{page:10,contentId:content(9).id},{page:11,contentId:'0'}],
 userClarification:{question3:'Keep the original instruction; remove only the file upload control and requirement.'},remainingSourceGaps:[{kind:'opening-video-link',note:'Requested placeholder shown; final reminder has no invented URL.'}],
 alreadySatisfied:[{item:'ungraded-poll',cmid:1854175,options:10}],checks:{sourceHighlightPositions:true,sourceQuestions:24,finalNumberedQuestions:25,finalSlots:29,pages:11}};
save('plan.json',plan);console.log(JSON.stringify({questions:questions.length,content:contents.length,newQuestions:additions.length,newContent:1,pages:pages.length,numberedQuestions:number,remainingSourceGaps:plan.remainingSourceGaps}));
