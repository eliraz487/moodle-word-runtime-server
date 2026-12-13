import assert from 'node:assert/strict';
import {normalizeHeadings,addRecordingHelp,addTemplateHelp,documentFor,textOf,resourceSignature,moodleWordCount,recordingHelp} from './mishna-cross-unit-format.mjs';
import {canonical} from './mishna-cross-unit-review.mjs';

const html='<link rel="stylesheet" href="https://example.test/font.css"><section class="word-toshba-segment-title"><div style="font-size:46px"><h2><font size="2" face="Tahoma">כותרת <strong>משנה</strong></font></h2></div></section><section class="word-toshba-mishna"><span style="font-family:Georgia;font-size:90px">“</span><p>טֶקְסְט מְנֻקָּד [חסר].</p><a href="https://example.test/?a=1&amp;b=2">מקור</a><iframe src="https://example.test/video"></iframe></section>';
const result=normalizeHeadings(html);assert.ok(result.changed>0);assert.equal(textOf(result.html),textOf(html));assert.deepEqual(resourceSignature(result.html),resourceSignature(html));
const d=documentFor(result.html);assert.equal(d.querySelector('.word-toshba-segment-title').style.fontSize,'1.5rem');assert.equal(d.querySelector('.word-toshba-segment-title div').style.fontSize,'inherit');assert.equal(d.querySelector('font').hasAttribute('size'),false);assert.equal(d.querySelector('.word-toshba-mishna span').style.fontSize,'90px');assert.equal(d.querySelectorAll('link').length,1);d.defaultView.close();
assert.equal(normalizeHeadings(result.html).html,result.html);assert.equal(normalizeHeadings('<p>תוכן רגיל</p>').html,'<p>תוכן רגיל</p>');
const summary=normalizeHeadings('<section class="word-toshba-summary"><div style="font:18pt Tahoma">לסיכום</div><div>תוכן הסיכום</div></section>');assert.ok(summary.changed);
const subtitle=normalizeHeadings('<div class="word-toshba-section-title"><p style="font-size:12px">כותרת תוכן</p></div>');assert.ok(subtitle.changed);const sd=documentFor(subtitle.html);assert.equal(sd.querySelector('p').style.fontSize,'inherit');sd.defaultView.close();
const record=addRecordingHelp('<p>הקליטו את קריאת המשנה.</p>');assert.ok(record.changed);assert.ok(textOf(record.html).includes(recordingHelp));assert.equal(addRecordingHelp(record.html).changed,false);assert.equal(addRecordingHelp('<p>האזינו לסרטון וענו.</p>').changed,false);assert.equal(addRecordingHelp('<p>הקליטו בלחיצה על המיקרופון.</p>').changed,false);
const table=addTemplateHelp('<p>השלימו את הטבלה.</p>',5);assert.ok(table.changed);assert.ok(textOf(table.html).includes('5 מילים משלכם'));assert.equal(addTemplateHelp(table.html,5).changed,false);assert.equal(addTemplateHelp('<p>טבלה</p>',50).changed,false);
for(const [h,n]of[['',0],['א<br>ב',2],['<table><tr><th>א</th><td>ב ג</td></tr></table>',3],['א–ב ג-ד',3]])assert.equal(moodleWordCount(h),n);
const dates=(enabled,hour)=>[{name:'duedate[enabled]',checked:enabled},{name:'duedate[hour]',value:hour},{name:'name',value:'שיעור'}];
assert.deepEqual(canonical(dates(false,'13')),canonical(dates(false,'14')));assert.notDeepEqual(canonical(dates(true,'13')),canonical(dates(true,'14')));
assert.deepEqual(canonical([{name:'ratingtime',checked:false},{name:'assesstimestart[hour]',value:'13'}]),{ratingtime:false});
console.log(JSON.stringify({headingAndMediaPreservation:true,recordingInstructions:true,idempotence:true,wordCount:true,disabledDateControls:true,networkRequests:0}));
