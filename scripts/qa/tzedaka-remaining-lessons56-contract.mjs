import assert from 'node:assert/strict';
import {JSDOM, VirtualConsole} from 'jsdom';
import {transform} from './tzedaka-remaining-lessons56.mjs';

const Q = 'questiontext[text]', C = 'html_editor[text]';
const context = (cmid, slot, field = Q) => ({cmid, slot: `slot-${slot}`, field});
const content = (cmid, contentId) => ({cmid, contentId, field: C});
let checks = 0;
function inspect(html, fn) {
  const dom = new JSDOM(html, {virtualConsole: new VirtualConsole()});
  try { return fn(dom.window.document); } finally { dom.window.close(); }
}
function changed(html, ctx, expected) {
  const result = transform(html, ctx); assert.notEqual(result.html, html);
  assert.ok(result.reasons.includes(expected));
  assert.deepEqual(transform(result.html, ctx), {html: result.html, reasons: []}, 'Idempotence');
  checks++; return result.html;
}
function unchanged(html, ctx) {
  assert.deepEqual(transform(html, ctx), {html, reasons: []}); checks++;
}
const consonants = html => inspect(html, d => d.body.textContent.normalize('NFD').replace(/[^א-ת]/gu, ''));

const glossary = '<section class="word-toshba-concept"><p><strong>אוֹנָאָה</strong> – הגדרה.<br>אונאת ממון – הגדרה א.<br>אונאת דברים – הגדרה ב.</p></section><p>אונאת דברים – מחוץ למילון.</p>';
const bold = changed(glossary, content(1847741, 72217), 'bold-two-glossary-labels');
inspect(bold, d => {
  assert.deepEqual([...d.querySelectorAll('strong')].map(e => e.textContent), ['אוֹנָאָה', 'אונאת ממון', 'אונאת דברים']);
  assert.equal(d.body.lastElementChild.innerHTML, 'אונאת דברים – מחוץ למילון.');
});
unchanged(glossary, content(1847745, 72217));
unchanged(glossary, content(1847741, 72218));
unchanged('<section class="word-toshba-concept">אונאת ממון – בלבד.</section>', content(1847741, 72217));

const picture = '<p>שאלה</p><figure class="word-embedded-image" style="margin:18px 0"><img src="diagram.png" alt="תוכן משמעותי" width="1400" height="700" style="object-fit:cover"></figure>';
for (const slot of [205007, 205009]) {
  const result = changed(picture, context(1847741, slot), 'uniform-responsive-contain-frame');
  inspect(result, d => {
    const f = d.querySelector('figure'), img = f.querySelector('img');
    assert.equal(f.style.aspectRatio, '4 / 3'); assert.equal(f.style.maxWidth, '640px');
    assert.equal(img.style.objectFit, 'contain'); assert.equal(img.style.width, '100%');
    assert.equal(img.style.height, '100%'); assert.equal(img.getAttribute('src'), 'diagram.png');
    assert.equal(img.alt, 'תוכן משמעותי'); assert.equal(img.getAttribute('width'), '1400');
    assert.equal(f.style.overflow, 'visible');
  });
}
unchanged(picture, context(1847741, 205007, 'responsetemplate[text]'));
unchanged(picture + picture, context(1847741, 205007));

const quoted = '<p>נאמר: "ויראת מא-להיך". וגם "לא תונו איש את־עמיתו".</p>';
const pointed = changed(quoted, content(1847741, 72220), 'cached-short-quote-vocalization');
assert.equal(consonants(pointed), consonants(quoted));
assert.ok(pointed.includes('וְיָרֵאתָ מֵאֱ-לֹהֶיךָ')); assert.ok(pointed.includes('לֹא תוֹנוּ אִישׁ אֶת־עֲמִיתוֹ'));
const alternative = '<p>נאמר "ויראת מא-לקיך".</p>';
const alternativeResult = changed(alternative, content(1847741, 72221), 'cached-short-quote-vocalization');
assert.ok(alternativeResult.includes('מא-לקיך')); assert.equal(consonants(alternativeResult), consonants(alternative));
unchanged('<p>הביטוי ויראת מא-להיך מופיע כאן בלי ציטוט.</p>', content(1847741, 72220));
unchanged('<p>"ויראת [מא-להיך]"</p>', context(1847741, 190639));
const gaps = '<p>נאמר: ["ויראת מא-להיך".] וגם "ויראת מא-להיך".</p>';
const gapResult = changed(gaps, context(1847741, 190639), 'cached-short-quote-vocalization');
assert.ok(gapResult.includes('["ויראת מא-להיך".]')); assert.equal(consonants(gapResult), consonants(gaps));
unchanged(quoted, context(1847741, 190638, 'responsetemplate[text]'));
unchanged(quoted, content(1847745, 72237));
const inline = '<p>נאמר "<b>ויראת</b> <span>מא-להיך</span>"</p>';
const inlineResult = changed(inline, context(1847741, 190638), 'cached-short-quote-vocalization');
assert.equal(consonants(inlineResult), consonants(inline));
inspect(inlineResult, d => assert.ok(d.querySelector('b').textContent.includes('וְיָרֵאתָ')));

for (const [cmid, slot, count] of [[1847741, 190644, 3], [1847745, 190672, 5]]) {
  for (let i = 0; i < count; i++) {
    const html = '<span style="font-size:18px">היגד <b>מלא</b></span>';
    const result = changed(html, context(cmid, slot, `subquestions[${i}][text]`), 'local-match-spacing');
    inspect(result, d => {
      assert.equal(d.body.firstElementChild.dataset.tzedakaMatch, String(slot));
      assert.equal(d.body.firstElementChild.style.padding, '12px 0px');
      assert.equal(d.querySelector('span').innerHTML, 'היגד <b>מלא</b>');
      assert.equal(d.querySelectorAll('style').length, 0);
    });
  }
  unchanged('<p>נכון</p>', context(cmid, slot, 'subanswers[0]'));
  unchanged('<p>אחר</p>', context(cmid, slot, `subquestions[${count}][text]`));
}
const legacyCss = '.que.match table.answer{width:100% !important;table-layout:fixed !important;}.que.match table.answer td.text{width:58% !important;min-width:0 !important;overflow-wrap:anywhere !important;word-break:normal !important;}.que.match table.answer td.control{width:42% !important;min-width:0 !important;}.que.match table.answer td.control select{display:block !important;width:100% !important;max-width:100% !important;min-width:0 !important;}';
const oldMatching = `<p>הוראה</p><style>${legacyCss}</style><style>.unrelated{color:red}</style>`;
const matching = changed(oldMatching, context(1847745, 190672), 'local-match-spacing');
assert.ok(!matching.includes('.que')); assert.ok(matching.includes('.unrelated{color:red}'));
unchanged(oldMatching, context(1847745, 190673));

const blue = "<p>סמן בכחול את 'האומרים' במשנה</p>";
const green = '<p>סמן בירוק את המקרה בו קיימת מחלוקת.</p>';
const source = '\n<p data-source="same">לֹא יָבֹר אֶת הַגְּרִיסִין, דִּבְרֵי אַבָּא שָׁאוּל;</p>\n<p>וַחֲכָמִים מַתִּירִין.</p>\n';
const palette = '<script type="application/json">{"blue":[1,2],"green":[3],"unchanged":"&amp;"}</script>';
const marker = `<h3>מסכת בבא מציעא פרק ד משנה יב</h3><div class="word-moemarker-instruction"><p>הנחיה</p></div><div class="word-moemarker-source"><div class="word-toshba-wordselect-text">${blue}${green}${source}</div></div>${palette}`;
const moved = changed(marker, context(1847745, 190655), 'marker-instructions-outside-source');
assert.ok(moved.includes(source)); assert.ok(moved.includes(palette));
inspect(moved, d => {
  assert.equal(d.querySelector('.word-toshba-wordselect-text').innerHTML, source);
  assert.ok(d.querySelector('.word-moemarker-instruction').textContent.includes("סמן בכחול את 'האומרים' במשנה"));
  assert.ok(d.querySelector('.word-moemarker-instruction').textContent.includes('סמן בירוק'));
  assert.equal(d.querySelector('h3').textContent, 'מסכת בבא מציעא פרק ד משנה יב');
});
unchanged(marker.replace(green, ''), context(1847745, 190655));
unchanged(marker, context(1847745, 190655, 'generalfeedback[text]'));
unchanged(marker, context(1847741, 190655));

const definition = 'לא יהיה אחד בפה ואחד בלב. אלא תוכו כברו, והענין שבלב הוא הדבר שבפה.';
const cases = [
  'לא ימכור לנכרי בשר נבילה במקום בשר שחוטה',
  'ולא מנעל של מתה במקום מנעל של שחוטה',
  'ולא יסרהב (=יפציר) בחבירו שיאכל אצלו והוא יודע שאינו אוכל',
  'ולא ירבה לו בתקרובת והוא יודע שאינו מקבל',
  'ולא יפתח לו חביות שהוא צריך לפותחן למוכרן כדי לפתותו שבשביל כבודו פתח',
];
const concept = '<section class="word-toshba-concept"><div>💡</div><div>יש לי מושג:</div><p>1. תוכו כברו.</p><p>2. אחד בפה ואחד בלב.</p></section>';
const conceptImage = '<figure><img src="definitions.png" alt="הגדרות"></figure>';
const caption = '<p>חמשת המקרים שמביא הרמב"ם באינפוגרפיקה.</p>';
const diagram = '<figure class="word-embedded-content-image"><img src="corrupt.png" alt="תוכן חזותי 1"></figure>';
const rambam = `${concept}${conceptImage}<blockquote><p>${definition}</p><p>${cases.join(', ')}.</p><p>רמב"ם הלכות דעות פרק ב הלכה ו</p></blockquote>${caption}${diagram}`;
const fixedRambam = changed(rambam, content(1847745, 72236), 'verified-rambam-cases-replace-corrupt-diagram');
inspect(fixedRambam, d => {
  assert.equal(d.querySelector('.word-toshba-concept'), null);
  assert.ok(d.body.textContent.includes(definition));
  assert.equal(d.querySelector('img').getAttribute('src'), 'definitions.png');
  assert.deepEqual([...d.querySelectorAll('[data-tzedaka-rambam-cases] li')].map(e => e.textContent), cases);
  assert.equal(d.querySelectorAll('img').length, 1); assert.ok(!d.body.textContent.includes('אינפוגרפיקה'));
});
unchanged(concept + conceptImage, content(1847745, 72236));
unchanged(concept + `<p hidden>${definition}</p>`, content(1847745, 72236));
const realDefinition = concept.replace('1. תוכו כברו.', '1. תוכו כברו. הסבר ייחודי.');
unchanged(realDefinition + `<p>${definition}</p>`, content(1847745, 72236));
unchanged(caption + diagram, content(1847745, 72236));
unchanged(rambam, content(1847745, 72238));
unchanged(rambam, content(1847741, 72236));
const missingSource = rambam.replace(cases[3], 'מקור אחר').replace(concept, '');
unchanged(missingSource, content(1847745, 72236));

const oldUpload = 'הגישו כאן את הפרומפט, התוצר והרפלקציה. אפשר להקליד תשובה או לצרף קובץ באמצעות העורך. המורה יבדוק את התוצר.';
const ai = `<h3>משימת AI</h3><p>דרישות ותוצר ללא שינוי.</p><p>${oldUpload}</p>`;
const aiResult = changed(ai, context(1847745, 205025), 'upload-and-acknowledgement-instructions');
assert.ok(aiResult.includes('באזור הקבצים המצורפים')); assert.ok(aiResult.includes('לפחות חמש מילים'));
assert.ok(aiResult.includes('אינם הערכת איכות התוצר')); assert.ok(!aiResult.includes('המורה יבדוק'));
assert.ok(aiResult.includes('<p>דרישות ותוצר ללא שינוי.</p>'));
unchanged(ai, context(1847745, 205025, 'graderinfo[text]'));
unchanged(ai, context(1847745, 205025, 'responsetemplate[text]'));
unchanged(ai, context(1847745, 204859));
unchanged(ai + `<p>${oldUpload}</p>`, context(1847745, 205025));

// Approved/closed remarks, disconnected content, response/settings fields and
// neighbouring bank entries must not be accidentally pulled into this helper.
for (const ctx of [context(1847741, 205005), context(1847741, 205013), context(1847741, 190637),
  context(1847745, 190670), context(1847745, 190673), content(1847745, 72237),
  {cmid: 1847741, slot: '205007', contentId: 72217, field: Q},
  {cmid: 1847741, slot: '205007'}, {}, {cmid: 1843919, contentId: 72217, field: C}]) {
  unchanged(`${glossary}${picture}${ai}${marker}`, ctx);
}
for (const field of ['defaultmark', 'penalty', 'attachments', 'responseformat', 'minwordlimit', 'page']) {
  unchanged('<p>נתון</p>', context(1847745, 205025, field));
}
const input = Object.freeze(context(1847741, 205007)); transform(picture, input);
assert.equal(input.slot, 'slot-205007');
console.log(JSON.stringify({passed: true, checks, portableFixtures: true, networkRequests: 0, fileWrites: 0}));
