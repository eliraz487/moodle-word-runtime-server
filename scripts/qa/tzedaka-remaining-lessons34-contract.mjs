import assert from 'node:assert/strict';
import {test} from 'node:test';
import {transform} from './tzedaka-remaining-lessons34.mjs';
import {documentFor,textOf,resourceSignature} from './mishna-cross-unit-format.mjs';

const question=(slot,cmid=1847730)=>({cmid,slot,field:'questiontext[text]'});
const content=contentId=>({cmid:1847730,contentId,field:'html_editor[text]'});
const closeDOM=d=>d.defaultView.close();
const prompt='האם לדעתכם אדם זה נחשב עני וראוי לתת לו צדקה, או לא:';
const description="אדם שיש לו עבודה ומשכורת קבועה, יש לו מה לאכול, אבל הוא נמצא ב'מינוס' (משיכת יתר/אוברדרפט) של 100,000 ₪ בבנק.";
const case3=`<p dir="rtl"><strong id="number">3. </strong>עני / לא עני</p>\n<div dir="rtl"><p>${prompt}</p><p>${description}</p></div>`;
const url='https://www.yeshiva.org.il/wiki/index.php/%D7%A2%D7%9D_%D7%94%D7%90%D7%A8%D7%A5';
const linkPrompt='מהו פירוש הביטוי \'עם הארץ\' (בימי בית שני) עפ"י אתר ישיבה ';
const consonants=text=>text.normalize('NFD').replace(/\p{M}/gu,'').replace(/[^א-ת]/gu,'');
const noChange=(html,scope)=>assert.deepEqual(transform(html,scope),{html,reasons:[]});
const idempotent=(html,scope)=>{
 const result=transform(html,scope);
 assert.ok(result.reasons.length);
 assert.deepEqual(transform(result.html,scope),{html:result.html,reasons:[]});
 return result;
};

test('three photographed cases share a prompt without changing their circumstances',()=>{
 const result=idempotent(case3,question('slot-202834'));
 assert.equal(textOf(result.html),`3. ${prompt} ${description}`);
 const d=documentFor(result.html);
 try{
  assert.equal(d.querySelector('strong').id,'number');
  assert.equal(d.querySelector('p').textContent,`3. ${prompt}`);
  assert.equal(d.querySelector('div p').textContent,description);
 }finally{closeDOM(d);}
 for(const [slot,n,description]of[
  ['slot-202833',2,'אדם מובטל, שאין לו עבודה, אבל יש לו מה לאכול ביום יום.'],
  ['slot-202835',4,'אדם מובטל, שיש לו חסכונות בבנק שיספיקו לו לפרנסה של 9 חודשים.'],
 ])noChange(`<p dir="rtl"><strong>${n}. </strong>${prompt}</p><p>${description}</p>`,question(slot));
});

test('case changes fail closed after a concurrent wording change or on another case',()=>{
 noChange(case3.replace('100,000','200,000'),question('slot-202834'));
 noChange(case3,question('slot-202833'));
 noChange(case3,question('slot-202836'));
});

test('only observed full commentator-name variants change in the allowed locations',()=>{
 for(const variant of ['שמשון משאנז','שמעון משאנז','שמעון משאנץ']){
  const html=`<p>הרב ${variant}</p>\n<p><span title="תוספות שאנץ" data-tooltip="מקור">${variant}</span></p>`;
  for(const scope of [content(72181),content('72182'),question('slot-190566'),question('slot-190567')]){
   const result=idempotent(html,scope);
   assert.equal(textOf(result.html),'הרב שמשון משאנץ שמשון משאנץ');
   const d=documentFor(result.html);
   try{assert.equal(d.querySelector('span').getAttribute('data-tooltip'),'מקור');}
   finally{closeDOM(d);}
  }
 }
 noChange('<p>רבי שמשון משאנץ; שמעון; תוספות שאנץ; משאנז</p>',content(72181));
 noChange('<p>שמעון משאנזי</p>',content(72181));
});

test('short Leviticus quotes use the cached vocalization without adding consonants',()=>{
 const html='<p>לסיכום: "וכי ימוך אחיך... והחזקת בו" (ויקרא פרק כה פסוק כה).</p><p><em>"כי ימוך אחיך והחזקת בו"</em></p>';
 const result=idempotent(html,content(72183));
 assert.ok(result.html.includes('וְכִי יָמוּךְ אָחִיךָ... וְהֶחֱזַקְתָּ בּוֹ'));
 assert.ok(result.html.includes('"כִּי יָמוּךְ אָחִיךָ וְהֶחֱזַקְתָּ בּוֹ"'));
 assert.equal(consonants(textOf(result.html)),consonants(textOf(html.replace('פסוק כה','פסוק לה'))));
 assert.ok(result.html.includes('(ויקרא פרק כה פסוק לה)'));
 assert.ok(result.html.includes('<em>'));
 noChange('<p>ימוך הוא משל; החזקת בו היא הוראה.</p>',content(72183));
 noChange('<p>"כִּי יָמוּךְ אָחִיךָ וְהֶחֱזַקְתָּ בּוֹ" (ויקרא פרק כה פסוק לה).</p>',content(72183));
});

test('all no-op inputs are returned byte-for-byte, including already vocalized text',()=>{
 noChange('<p dir=\'rtl\'>וְכִי יָמוּךְ אָחִיךָ... וְהֶחֱזַקְתָּ בּוֹ</p>',content(72183));
 noChange('',content(72183));
 noChange('<p>שמעון משאנז</p>',{});
});

test('existing raw-URL anchor becomes the single word Yeshiva with the identical URL',()=>{
 const html=`<p>${linkPrompt}<a href="${url}" target="_blank" rel="noopener noreferrer" class="source"><u>${url}</u></a>?</p>`;
 const result=idempotent(html,question('slot-190614',1847736));
 assert.equal(textOf(result.html),linkPrompt.trim()+'?');
 assert.deepEqual(resourceSignature(result.html),resourceSignature(html));
 const d=documentFor(result.html);
 try{
  assert.equal(d.querySelectorAll('a').length,1);
  assert.equal(d.querySelector('a').getAttribute('href'),url);
  assert.equal(d.querySelector('a').textContent,'ישיבה');
  assert.equal(d.querySelector('a u').textContent,'ישיבה');
  assert.equal(d.querySelector('a').className,'source');
 }finally{closeDOM(d);}
});

test('the same literal URL can be linked when the input has no anchor',()=>{
 const result=idempotent(`<p>25. ${linkPrompt}${url}?</p>`,question('slot-190614',1847736));
 const d=documentFor(result.html);
 try{
  assert.equal(d.querySelector('a').getAttribute('href'),url);
  assert.equal(d.querySelector('a').textContent,'ישיבה');
 }finally{closeDOM(d);}
 assert.equal(textOf(result.html),'25. '+linkPrompt.trim()+'?');
});

test('different source URLs, wording and already correct links remain untouched',()=>{
 const scope=question('slot-190614',1847736);
 noChange(`<p>${linkPrompt}<a href="${url}">ישיבה</a>?</p>`,scope);
 noChange(`<p>${linkPrompt}<a href="${url}?v=2">${url}</a>?</p>`,scope);
 noChange(`<p>מקור אחר <a href="${url}">${url}</a></p>`,scope);
});

test('image reference names only the visible central figure and the inspected speech bubble',()=>{
 const image="<p><strong>15. </strong>התבוננו בתמונה, האם לדעתך אפשר לומר על אדם כזה שזו 'מידה בינונית' או שזו 'מידת סדום'? נמק!</p>";
 const scope=question('slot-204995',1847736),result=idempotent(image,scope);
 assert.equal(textOf(result.html),'15. התבוננו באיש היושב במרכז התמונה ואומר: "לא תודה! אני לא רוצה שום דבר". '+
  "האם לדעתכם אפשר לומר עליו שזו 'מידה בינונית' או שזו 'מידת סדום'? נמקו!");
 assert.ok(result.html.includes('<strong>15. </strong>'));
 assert.doesNotMatch(result.html,/עשיר|קמצן|מסרב לתת/u);
 noChange(image.replace('אדם כזה','העני'),scope);
 noChange(image,{...scope,field:'responsetemplate[text]'});
 noChange('<figure><img src="https://example.test/person.png" alt="תוכן חזותי 1"></figure>',{cmid:1847736,contentId:72202,field:'html_editor[text]'});
});

test('both versions of editable-table help stay intact',()=>{
 const table='<table><tr><td>ציטוט המקרה</td><td></td></tr></table>';
 for(const help of ['מגבלת המילים המזערית לשאלה זו הינה 24 וההגשה שלך כוללת 19 מילים.',
  'השלימו את התאים הריקים. יש להוסיף לפחות 5 מילים משלכם מעבר לטקסט המוכן בטבלה.']){
  noChange(`${table}<p class="mishna-template-help">${help}</p>`,question('slot-204997',1847736));
 }
});

test('recording sources, all response settings, marks and answer keys are out of scope',()=>{
 const html=`${case3}<p>שמעון משאנז</p><p>וכי ימוך אחיך... והחזקת בו</p>`;
 for(const field of ['responsetemplate[text]','responseformat','responserequired','attachments',
  'attachmentsrequired','minwordlimit','itemcount','enableautograde','defaultmark','maxmark',
  'penalty','answer[0][text]','fraction[0]','generalfeedback[text]']){
  noChange(html,{...question('slot-202834'),field});
  noChange(html,{...content(72181),field});
 }
 for(const slot of ['slot-190563','slot-204981'])noChange(html,question(slot));
 for(const slot of ['slot-190593','slot-204991'])noChange(html,question(slot,1847736));
});

test('wrong lessons, unknown fields and conflicting identifiers never mutate content',()=>{
 for(const cmid of [1843923,1843920,1847723,1847741,1847736,undefined])
  noChange(case3,{...question('slot-202834'),cmid});
 noChange(case3,{...question('slot-202834'),contentId:72181});
 noChange('<p>שמעון משאנז</p>',{...content(72181),slot:'slot-190566'});
 noChange('<p>שמעון משאנז</p>',content(75640));
});

test('media, style blocks and attributes survive targeted visible-text corrections',()=>{
 const html='<link rel="stylesheet" href="https://example.test/font.css"><style>.x{color:red}</style>'+
  '<p class="x" data-source="שמעון משאנז">הרב שמעון משאנז</p>'+
  '<script>const name="שמעון משאנז";</script><img src="https://example.test/a.png" alt="שמעון משאנז">'+
  '<iframe src="https://example.test/video"></iframe><code>שמעון משאנז</code>';
 const result=idempotent(html,content(72181));
 assert.deepEqual(resourceSignature(result.html),resourceSignature(html));
 const d=documentFor(result.html);
 try{
  assert.equal(d.querySelector('p').textContent,'הרב שמשון משאנץ');
  assert.equal(d.querySelector('p').getAttribute('data-source'),'שמעון משאנז');
  assert.equal(d.querySelector('code').textContent,'שמעון משאנז');
  assert.equal(d.querySelector('script').textContent,'const name="שמעון משאנז";');
  assert.equal(d.querySelector('style').textContent,'.x{color:red}');
 }finally{closeDOM(d);}
});
