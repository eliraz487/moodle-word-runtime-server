import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {transform, createTransform} from './tzedaka-remaining-lessons12.mjs';
import {documentFor, textOf, resourceSignature, recordingHelp} from './mishna-cross-unit-format.mjs';
import {loadVerseIndex, buildVerseIndex, consonants} from './mishna-scripture-review.mjs';

const content = (cmid, contentId) => ({cmid, contentId, field: 'html_editor[text]'});
const question = (cmid, slot) => ({cmid, slot, field: 'questiontext[text]'});
const inspect = (html, check) => {
  const d = documentFor(html);
  try { check(d); } finally { d.defaultView.close(); }
};
let checks = 0;
function check(html, context, fn = transform) {
  const result = fn(html, context);
  assert.deepEqual(resourceSignature(result.html), resourceSignature(html));
  assert.deepEqual(fn(result.html, context), {html: result.html, reasons: []}, 'Second pass must be a byte-identical no-op');
  checks++;
  return result;
}

const media = '<img src="/image.png" alt="source" width="120"><a href="/source">מקור</a><video controls><source src="/recording.mp4"></video>';
const heading = '<section class="word-toshba-segment-title"><p><span style="font-weight:400">חכמים מסבירים את מצוות צדקה</span></p></section><p>מקור מלא</p>' + media;
const bold = check(heading, content(1847723, 72153));
assert.deepEqual(bold.reasons, ['lesson-1-heading-bold']);
assert.equal(textOf(bold.html), textOf(heading));
inspect(bold.html, d => {
  assert.equal(d.querySelector('section').style.fontWeight, '700');
  assert.equal(d.querySelector('span').style.fontWeight, 'inherit');
});

const story = '<p>פתיח שנשמר.</p><section class="mishna-rav-pappa-story" dir="rtl"><h3>הסיפור בגמרא — בבא בתרא דף י עמוד א</h3><p>רַב פָּפָּא הֲוָה סָלֵיק בְּדַרְגָּא,\nאִישְׁתְּמִיט כַּרְעֵיהּ.</p><p>המשך <span style="font-size:12px;font-family:serif">המקור</span></p><h3>תרגום לעברית</h3><p>רב פפא היה עולה במדרגות.</p><p>המשך התרגום ' + media + '</p></section><p>מושג ושאלות נשמרים.</p>';
const panels = check(story, content(1847726, 72167));
assert.equal(textOf(panels.html), textOf(story));
inspect(panels.html, d => {
  const source = d.querySelector('[data-tzedaka-story-panel="aramaic"]');
  const translation = d.querySelector('[data-tzedaka-story-panel="hebrew"]');
  assert.ok(source && translation);
  assert.equal(source.querySelectorAll('p').length, 2);
  assert.equal(translation.querySelectorAll('p').length, 2);
  for (const panel of [source, translation]) {
    assert.ok(panel.style.fontFamily.includes('Assistant'));
    assert.equal(panel.style.fontSize, '1.125rem');
    assert.equal(panel.style.lineHeight, '1.85');
    assert.equal(panel.querySelector('h3').style.fontSize, '1.5rem');
    assert.equal(panel.querySelector('p').style.fontSize, 'inherit');
  }
  assert.notEqual(source.style.backgroundColor, translation.style.backgroundColor);
  assert.notEqual(source.querySelector('h3').style.color, translation.querySelector('h3').style.color);
});
for (const incomplete of [story.replace('<h3>תרגום לעברית</h3>', ''), story.replace('תרגום לעברית', 'כותרת לא מוכרת'), '<p>אין סיפור</p>']) {
  assert.deepEqual(check(incomplete, content(1847726, 72167)), {html: incomplete, reasons: []});
}

const verses = '<p>בתורה: "כי בגלל הדבר הזה יברכך…", בנביאים: "הלא פרוס…", ובכתובים: "וצדקה <strong>תציל</strong> ממות, רודף צדקה וחסד ימצא חיים…"</p><p>פרשנות ללא ניקוד: צדקה וחסד ימצא חיים.</p>' + media;
const vocal = check(verses, content(1847726, 72168));
assert.equal(consonants(textOf(vocal.html)), consonants(textOf(verses).replace('"הלא פרוס…"', '"הלוא פרס…"')));
assert.ok(vocal.reasons.includes('verified-quoted-orthography-correction:Isaiah 58:7'));
assert.ok(vocal.reasons.includes('verified-short-verse-vocalization:Proverbs 11:4'));
assert.ok(textOf(vocal.html).includes('וּצְדָקָה תַּצִּיל מִמָּוֶת'.normalize('NFC')));
assert.ok(textOf(vocal.html).includes('הֲלוֹא פָרֹס'.normalize('NFC')));
assert.ok(textOf(vocal.html).includes('רודף צְדָקָה וָחָסֶד יִמְצָא חַיִּים'.normalize('NFC')));
assert.ok(vocal.html.includes('<p>פרשנות ללא ניקוד: צדקה וחסד ימצא חיים.</p>'));
inspect(vocal.html, d => assert.equal(d.querySelector('strong').textContent, 'תַּצִּיל'.normalize('NFC')));
for (const untouched of ['<p>בפרשנות: הלא פרוס…</p>', '<p>"הלא פרוס"</p>', '<p>"הלא פרוס..."</p>', '<p>"הלא פרוש…"</p>']) {
  assert.deepEqual(check(untouched, content(1847726, 72168)), {html: untouched, reasons: []});
}
assert.deepEqual(check(verses, content(1847726, 72168), createTransform(new Map())), {html: verses, reasons: []});
const conflicting = buildVerseIndex([{book: 'Proverbs', he: Array.from({length: 11}, (_, i) => i === 10 ? ['', '', '', 'לֹא יוֹעִיל הוֹן בְּיוֹם עֶבְרָה וּצְדָקָה תַּצִּיל מִמָּוֶת'] : [])}]);
const candidates = conflicting.get('וצדקה תציל ממות');
candidates.push({verse: {...candidates[0].verse, words: candidates[0].verse.words.map(w => ({...w, text: w.text.replace('תַּצִּיל'.normalize('NFC'), 'תִּצִּיל'.normalize('NFC'))}))}, at: 5});
assert.deepEqual(check(verses, content(1847726, 72168), createTransform(conflicting)), {html: verses, reasons: []});

const prompts = [
  [1847723, 'slot-204967', 'הקליטו את עצמכם קוראים את הפסוקים באופן מדוייק וצרפו את הקובץ כאן.'],
  [1847726, 'slot-204973', 'הקליטו את עצמכם קוראים את התוספתא והעלו לכאן את קובץ ההקלטה.'],
  [1847726, 'slot-204978', 'הקליטו את עצמכם קוראים והעלו לכאן <strong>את קובץ</strong> ההקלטה.'],
  [1847726, 'slot-204982', 'לתלמידים שלומדים ארמית, הקליטו את עצמכם קוראים את הסיפור בגמרא והעלו לכאן את קובץ ההקלטה.'],
];
for (const [cmid, slot, prompt] of prompts) {
  const html = `<p>${prompt}</p><p class="mishna-recording-help">${recordingHelp}</p>` + media;
  const result = check(html, question(cmid, slot));
  assert.ok(textOf(result.html).includes('והוסיפו את ההקלטה בתוך עורך התשובה.'));
  assert.equal(textOf(result.html).split(recordingHelp).length - 1, 1);
  const duplicate = html + `<p>${recordingHelp}</p><p class="mishna-recording-help"><strong>${recordingHelp}</strong></p>`;
  const deduped = check(duplicate, question(cmid, slot));
  assert.equal(textOf(deduped.html).split(recordingHelp).length - 1, 1);
}

for (const context of [
  content(1843919, 72153), content(1847726, 72153), content(1847723, 72167),
  content(1847726, 72165), question(1847723, 'slot-190503'), question(1847723, 'slot-204973'),
  question(1847726, 'slot-204975'), question(1847726, 'slot-204984'), {},
  {...content(1847723, 72153), field: 'questiontext[text]'},
  ...['responseformat', 'defaultmark', 'maxmark', 'minwordlimit', 'responsetemplate[text]', 'generalfeedback[text]'].map(field => ({...question(1847726, 'slot-204973'), field})),
]) {
  const html = heading + story + verses + '<p>הקליטו וצרפו את הקובץ כאן.</p>';
  assert.deepEqual(check(html, context), {html, reasons: []}, 'Unselected fields and green items must remain byte-identical');
}

let privateChecks = 0;
if (process.argv.includes('--private-baseline')) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const privateRoot = process.env.TZEDAKA_PRIVATE_BASELINE_ROOT ?? path.join(root, 'output/qa/live');
  const detailed = path.join(privateRoot, 'mishna-detailed-review-2026-11-04');
  const recording = path.join(privateRoot, 'mishna-recording-editor-2026-11-08');
  const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
  const receipts = read(path.join(detailed, 'field-receipts.json'));
  const cached = createTransform(loadVerseIndex(detailed));
  for (const [cmid, id] of [[1847723, '72153'], [1847726, '72167'], [1847726, '72168']]) {
    const module = read(path.join(detailed, `before/module-${cmid}.json`));
    const record = module.content.find(p => p.id === id);
    const html = receipts.find(r => r.kind === 'content' && r.cmid === cmid && r.id === id)?.values['html_editor[text]']
      ?? record.fields.find(f => f.name === 'html_editor[text]').value;
    const result = check(html, content(cmid, id));
    assert.ok(result.reasons.length, 'The real selected baseline must be transformed');
    assert.deepEqual(check(html, content(cmid, id), cached), result, 'Bundled evidence must agree with the cached Tanakh index');
    if (id !== '72168') assert.equal(textOf(result.html), textOf(html));
    privateChecks++;
  }
  for (const [cmid, slot] of prompts) {
    const record = read(path.join(recording, `after/${cmid}-${slot}.json`));
    const before = JSON.stringify(record);
    const html = record.fields.find(f => f.name === 'questiontext[text]').value;
    const result = check(html, question(cmid, slot));
    assert.ok(result.reasons.includes('recording-answer-editor-wording'));
    assert.equal(textOf(result.html).split(recordingHelp).length - 1, 1);
    assert.equal(JSON.stringify(record), before, 'Response format, marks and limits must not be mutated');
    privateChecks++;
  }
}

console.log(JSON.stringify({checks, privateChecks, scoped: true, idempotent: true, mediaPreserved: true, consonantsPreservedExceptExplicitQuotedOrthography: true, recordingHelpPreserved: true, networkRequests: 0, writes: 0}));
