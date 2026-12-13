import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm } from "./audit-berakhot-review.mjs";
import { createToshbaTemplateSettings } from "../../src/word-lesson/template-settings/defaults.ts";
import { renderTemplateSection } from "../../src/word-lesson/template-settings/renderer.ts";
import { buildModuleArtifactsFromParsedLesson } from "../../src/word-lesson/lessonModuleArtifacts.ts";
import { createMoeMarkerQuestion } from "../../src/class-e-to-xmlModule/moemarker.ts";

const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN required");
const root = path.resolve(process.env.BERAKHOT_DESIGN_SAMPLE_DIR ?? "output/qa/live/berakhot-design-sample-2026-10-12");
const baseline = path.resolve("output/qa/live/berakhot-unused-questions-2026-10-12");
fs.mkdirSync(path.join(root, "prepared"), { recursive: true });
const save = (name, value) => fs.writeFileSync(path.join(root, "prepared", name), typeof value === "string" ? value : JSON.stringify(value, null, 2));
const name = "ברכות - דוגמת כל הרכיבים והעיצוב החדש";
const clean = s => String(s ?? "").replace(/\s+/gu, " ").trim();
const esc = s => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const doc = html => new JSDOM(html).window.document;
const settings = createToshbaTemplateSettings();
const source = fs.readFileSync(path.join(root, "source-design.txt"), "utf8");
const headings = ["כותרת מקטע", "כותרת מקטע עם 2 שורות:", "לוח פתקים:", "מעבר לסקר:", "מעבר לענו מילים:", "מושגים:", "סיכום בסוף עמוד:", "הזמנה ללמידה:", "אסיף:", "שאלת בגרות לתרגול:", "סיכום בסוף עמוד:"];
let cursor = 0;
const positions = headings.map(h => { const p = source.indexOf(h, cursor); assert.ok(p >= cursor, h); cursor = p + h.length; return p; });
const snippets = headings.slice(0, -1).map((h, i) => {
  const body = source.slice(positions[i] + h.length, positions[i + 1]);
  assert.ok(body.includes("<"), h);
  return doc(body.slice(body.indexOf("<"))).body.innerHTML.trim();
});
save("document-snippets.json", Object.fromEntries(headings.slice(0, -1).map((h, i) => [h, snippets[i]])));
const previous = [1843923,1843919,1843920,1843921,1843922,1844144].map(cmid => ({ cmid, ...JSON.parse(fs.readFileSync(path.join(baseline, String(cmid), "after.json"))) }));
const corpus = previous.flatMap(s => [...s.content.map(c => ({ cmid: s.cmid, source: `content:${c.id}`, html: c.html })), ...s.slots.map(q => ({ cmid: s.cmid, source: `question:${q.qid}`, html: q.fields.find(f => f.name === "questiontext[text]")?.value ?? "" }))]);
const coverage = [];
function unchanged(key, selector) {
  for (const entry of corpus) {
    const node = doc(entry.html).querySelector(selector);
    if (!node || node.outerHTML.includes("/draftfile.php/")) continue;
    coverage.push({ key, changed: false, source: entry.source, sourceCmid: entry.cmid });
    return node.outerHTML;
  }
  throw new Error(`Missing unchanged sample: ${key}`);
}
function fallback(key, text) {
  coverage.push({ key, changed: false, source: "current-template" });
  return renderTemplateSection(settings.templates.content[key], { content: { textHtml: `<p>${esc(text)}</p>` } }, []).shellHtml;
}
function changed(key, index) { coverage.push({ key, changed: true, source: headings[index] }); return snippets[index]; }
const label = (title, html) => `<div data-design-sample="${esc(title)}" style="margin:24px 0;"><h3 style="font-family:Assistant,Arial,sans-serif;font-size:1.125rem;line-height:1.5;color:#374151;margin:0 0 16px;">${esc(title)}</h3>${html}</div>`;
const wrap = html => `<div dir="rtl" style="font-family:Assistant,Arial,sans-serif;font-size:1.125rem;line-height:1.7;text-align:right;box-sizing:border-box;max-width:900px;margin:0 auto;">${html}</div>`;
const content = [];
function addPage(pageNumber, title, parts) { content.push({ pageNumber, contentName: `${pageNumber}. ${title}`, contentHtml: wrap(parts.join("\n")) }); }

addPage(1, "כותרות וטקסט", [
  label("כותרת מקטע", changed("segmentTitle", 0)),
  label("כותרת מקטע בשתי שורות", changed("segmentTitleTwoLines", 1)),
  label("כותרת משנה", unchanged("sectionTitle", ".word-toshba-section-title")),
  label("טקסט רגיל", unchanged("pageBody", ".word-toshba-body")),
]);
addPage(2, "הזמנה ללמידה וסרטון", [
  label("הזמנה ללמידה", changed("instructions", 7)),
  label("סרטון והנחיית צפייה", unchanged("video", ".word-toshba-video")),
]);
addPage(3, "מקור משנה", [label("מקור משנה", unchanged("mishnaSource", ".word-toshba-mishna"))]);
addPage(4, "פירוש ומושגים", [
  label("פירוש משנת רפאל", unchanged("mishnaCommentary", ".word-toshba-mishna-commentary")),
  label("מושגים", changed("concept", 5)),
]);
addPage(5, "ראשונים ואחרונים", [
  label("מקור ראשונים", unchanged("earlyCommentary", ".word-toshba-early-commentary")),
  label("מקור אחרונים", unchanged("lateCommentary", ".word-toshba-late-commentary")),
]);
addPage(6, "העמקה ותוכן חזותי", [
  label("העמקה", fallback("deepening", "קראו שוב את המקור ובדקו אילו מילים מסייעות להבין את הכלל.")),
  label("תמונה", unchanged("image", "img[alt='תוכן חזותי 1']")),
]);
addPage(7, "סיכומים", [
  label("סיכום השיעור", unchanged("summary", ".word-toshba-summary")),
  label("סיכום בסוף עמוד", changed("pageSummary", 6)),
]);
addPage(8, "אסיף ושאלת בגרות", [
  label("אסיף", changed("gather", 8)),
  label("שאלת בגרות לתרגול", changed("practiceExam", 9)),
]);
addPage(9, "השלמה, גרירה ומיון", [fallback("pageBody", "בדקו שההנחיה מופיעה בנפרד מתיבת המשימה ושאפשרויות המענה מוצגות ברכיב המענה בלבד.")]);
addPage(10, "פעילויות שיתופיות", [fallback("pageBody", "שלוש הפעילויות בעמוד זה הן פעילויות דוגמה נפרדות, ואינן משנות את פעילויות השיעורים.")]);
// MOE Marker owns the content pane. Page 11 deliberately has no linked content page.
addPage(12, "סימון מילים", [fallback("pageBody", "בדוגמה זו ההנחיה נפרדת מהטקסט שעליו מסמנים.")]);

const selections = [
  [1,1843923,"3491628","בחירה יחידה"],
  [2,1843923,"3491786","שאלה פתוחה"],
  [3,1843923,"3491629","התאמה"],
  [4,1843923,"3491631","רב ברירה"],
  [5,1843923,"3491637","נכון או לא נכון"],
  [6,1843922,"3456856","טבלה פתוחה"],
  [6,1843923,"3456810","שאלה פתוחה עם תבנית תשובה"],
  [7,1843920,"3491647","סידור פריטים"],
  [8,1843922,"3495346","הקלטה"],
  [9,1843919,"3491639","השלמת מילים"],
  [9,1843923,"3491638","השלמה עם תרמילון"],
  [9,1843923,"3491634","מיון בגרירה"],
  [11,1843923,"3505773","סימון קמדט"],
];
const c = await contextForMoodle();
const bankDocs = new Map();
const questions = [];
const sourceQuestionCopies = [];
async function exportQuestion(cmid, qid) {
  const stored = previous.find(s => s.cmid === cmid).slots.find(q => q.qid === qid);
  if (stored.type === "qtype_moemarker") {
    const form = await readForm(c, `${origin}/question/bank/editquestion/question.php?cmid=${cmid}&id=${qid}`);
    const xml = createMoeMarkerQuestion("", stored.name, form.querySelector("[name='questiontext[text]']").value,
      { defaultgrade: Number(form.querySelector("[name='defaultmark']").value), generalfeedbackHtml: form.querySelector("[name='generalfeedback[text]']").value }).toXml("");
    save(`source-question-${qid}.xml`, xml);
    return new JSDOM(xml, { contentType: "text/xml" }).window.document.documentElement;
  }
  if (!bankDocs.has(cmid)) {
    const inventory = JSON.parse(fs.readFileSync("output/qa/live/berakhot-default-categories-2026-10-12/category-inventory-before.json"));
    const cat = inventory.find(i => i.cmid === cmid);
    const url = new URL("/question/edit.php", origin);
    url.search = new URLSearchParams({ cmid: String(cmid), cat: `${cat.categoryId},${cat.contextId}`, qperpage: "1000", qpage: "0", filter: JSON.stringify({ category: { jointype: 1, values: [cat.categoryId], filteroptions: { includesubcategories: "0" } }, hidden: { jointype: 1, values: [0] } }) }).toString();
    const r = await c.get(url.href); assert.ok(r.ok() && new URL(r.url()).origin === origin);
    bankDocs.set(cmid, new JSDOM(await r.text(), { url: r.url() }).window.document);
  }
  const row = bankDocs.get(cmid).querySelector(`input[name='q${qid}']`)?.closest("tr");
  const link = row?.querySelector("a[href*='/exporttoxml/exportone.php']");
  assert.ok(link, `Export link missing: ${qid}`);
  const r = await c.get(link.href); assert.ok(r.ok());
  const xml = await r.text();
  const xd = new JSDOM(xml, { contentType: "text/xml" }).window.document;
  const q = xd.querySelector("quiz > question:not([type='category'])");
  assert.ok(q);
  save(`source-question-${qid}.xml`, xml);
  return q;
}
try {
  const before = await c.get(`${origin}/course/view.php?id=16845&section=1`);
  assert.ok(before.ok());
  const beforeHtml = await before.text();
  save("course-before.html", beforeHtml);
  const section = doc(beforeHtml).querySelector("#section-1"); assert.ok(section);
  assert.ok(!section.textContent.includes(name), "Sample already exists: inspect instead of duplicating");
  for (const [page, cmid, qid, kind] of selections) {
    const q = await exportQuestion(cmid, qid);
    const n = questions.length + 1;
    q.querySelector("name > text").textContent = `עמוד ${page} | שאלה ${n} (${kind})`;
    q.querySelectorAll("idnumber").forEach(e => e.remove());
    const text = q.querySelector("questiontext > text");
    const htmlDoc = doc(text.textContent);
    const numberNode = [...htmlDoc.querySelectorAll("strong")].find(e => /^\d+\.$/.test(e.textContent.trim()));
    if (numberNode) numberNode.textContent = `${n}.`;
    text.replaceChildren(q.ownerDocument.createCDATASection(htmlDoc.body.innerHTML));
    questions.push({ page, xml: q.outerHTML, kind });
    sourceQuestionCopies.push({ page, cmid, qid, kind, type: q.getAttribute("type") });
    console.log(JSON.stringify({ exported: qid, kind }));
  }
  const sourceForm = await readForm(c, `${origin}/course/modedit.php?update=1843923&return=1`);
  assert.equal(sourceForm.querySelector("[name='course']").value, "16845");
  const intro = doc(sourceForm.querySelector("[name='introeditor[text]']").value);
  const textNodes = [...intro.querySelectorAll("div")].filter(e => !e.children.length);
  for (const e of textNodes) {
    if (clean(e.textContent) === "1") e.textContent = "";
    if (clean(e.textContent) === "מבוא: ברכות ו,א") e.textContent = "דוגמת כל הרכיבים";
    if (clean(e.textContent).startsWith("בשיעור זה")) e.textContent = "בדיקת העיצובים החדשים לצד רכיבי התוכן והשאלות הקיימים.";
  }
  save("intro.html", intro.body.innerHTML);
  coverage.push({ key: "pageTitle", changed: false, source: "worksheet-header", sourceCmid: 1843923 });
} finally { await c.dispose(); }

const raw = text => ({ tableIndex: -1, rowIndex: -1, cellsText: [], promptHtml: `<p>${esc(text)}</p>` });
const activityPage = { pageNumber: 10, pageTitle: null, contentBlocks: [], questions: [
  { questionNumber: 1, questionType: "לוח פתקים", questionText: "איזה רעיון מתוך לימוד הברכות תרצו לשתף? כתבו פתק קצר.", parsed: { activityKind: "stickyNotes" } },
  { questionNumber: 2, questionType: "סקר", questionText: "באיזה רכיב תרצו לתרגל את הלמידה? בחרו אפשרות אחת.", parsed: { activityKind: "survey", options: ["קריאת משנה", "סרטון", "דיון משותף"], correctOptionIndexes: [] } },
  { questionNumber: 3, questionType: "ענן מילים", questionText: "כתבו מילה שמבטאת עבורכם הכרת תודה.", parsed: { activityKind: "wordCloud" } },
].map(q => ({ ...q, sourceLink: null, raw: raw(q.questionText) })) };
const markerText = "סמנו את שם הברכה במשפט.\nלפני אכילת תפוח מברכים בורא פרי העץ.";
const marker = { pageNumber: 12, pageTitle: null, contentBlocks: [], questions: [{ questionNumber: 1, questionType: "סימון מילים", questionText: markerText,
  sourceLink: null, parsed: { markedWords: ["בורא פרי העץ"] }, raw: { ...raw(markerText), paragraphs: markerText.split("\n").map(text => ({ text, isListItem: false, runs: [{ text, style: { bold: false, italic: false, rtl: true, strike: false, color: null, font: null, highlight: null, shading: null, size: null, underline: null } }] })) } }] };
const parsed = { meta: { unitName: "ברכות - דוגמת עיצוב", lessonName: "בדיקת רכיבים", lessonNumber: "0", cluster: null, pair: null, lessonType: null }, pages: [activityPage, marker] };
const generated = buildModuleArtifactsFromParsedLesson(parsed, { designProfile: "toshba", templateSettings: settings, includeCategoryHeader: false, contentPlacementMode: "sourcePages" });
const gd = new JSDOM(generated.moduleXml, { contentType: "text/xml" }).window.document;
for (const q of gd.querySelectorAll("quiz > question:not([type='category'])")) {
  const text = q.querySelector("questiontext > text");
  const h = doc(text.textContent);
  const placeholder = h.querySelector("[data-word-external-activity]");
  const page = placeholder ? 10 : 12;
  if (placeholder) {
    const kind = placeholder.getAttribute("data-word-external-activity");
    const index = { stickynotes: 2, choice: 3, wordcloud: 4 }[kind]; assert.ok(index);
    const button = h.querySelector("a[href*='WORD_'],a[target='_blank']"); assert.ok(button);
    const reference = doc(snippets[index]).querySelector("a");
    button.setAttribute("style", reference.getAttribute("style"));
    placeholder.setAttribute("data-word-external-name", `ברכות - דוגמת עיצוב - ${reference.title.replace("מעבר ל", "")}`);
    coverage.push({ key: kind, changed: true, source: headings[index] });
  } else coverage.push({ key: "wordselect", changed: false, source: "current-template" });
  const n = questions.length + 1;
  q.querySelector("name > text").textContent = `עמוד ${page} | שאלה ${n} (${placeholder?.getAttribute("data-word-external-label") ?? "סימון מילים"})`;
  text.replaceChildren(gd.createCDATASection(h.body.innerHTML));
  questions.push({ page, xml: q.outerHTML, kind: placeholder?.getAttribute("data-word-external-activity") ?? "wordselect" });
}
questions.sort((a, b) => a.page - b.page);
for (const [i, item] of questions.entries()) {
  const x = new JSDOM(item.xml, { contentType: "text/xml" }).window.document;
  const n = x.querySelector("name > text");
  n.textContent = n.textContent.replace(/שאלה \d+/, `שאלה ${i + 1}`);
  const text = x.querySelector("questiontext > text");
  const h = doc(text.textContent);
  const numberNode = [...h.querySelectorAll("strong")].find(e => /^\d+\.$/.test(e.textContent.trim()));
  if (numberNode) numberNode.textContent = `${i + 1}.`;
  text.replaceChildren(x.createCDATASection(h.body.innerHTML));
  const introduction = x.querySelector("introduction");
  if (introduction?.textContent) {
    const ih = doc(introduction.textContent);
    const number = [...ih.querySelectorAll("strong")].find(e => /^\d+\.$/.test(e.textContent.trim()));
    if (number) number.textContent = `${i + 1}.`;
    introduction.replaceChildren(x.createCDATASection(ih.body.innerHTML));
  }
  item.xml = x.documentElement.outerHTML;
}
const moduleXml = `<?xml version="1.0" encoding="UTF-8"?><quiz>${questions.map(q => q.xml).join("\n")}</quiz>`;
assert.equal(questions.length, 17);
assert.equal(content.length, 11);
assert.ok(content.every(c => !c.contentHtml.includes("/draftfile.php/")));
const expected = settings.components.content.filter(c => c.enabled).map(c => c.key);
assert.ok(expected.every(key => coverage.some(c => c.key === key)), `Missing content keys: ${expected.filter(k => !coverage.some(c => c.key === k))}`);
save("module.xml", moduleXml);
save("content.json", content);
save("coverage.json", { sourceDocument: "1kFoKBwiCsQs1o9NdmnI7ZM8OdQuhiqSuqb9CsAgNOFM", content: coverage, questions: sourceQuestionCopies, nativeTypes: [...new Set(questions.map(q => new JSDOM(q.xml, { contentType: "text/xml" }).window.document.documentElement.getAttribute("type")))], samplePages: 12, questionCount: questions.length, omittedEmptyHeading: "The final repeated page-summary heading contains no additional design." });
save("manifest.json", { name, courseId: 16845, section: 1, pages: 12, questionCount: questions.length, contentCount: content.length });
save("gallery.html", `<!doctype html><html lang="he" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link href="https://fonts.googleapis.com/css2?family=Assistant:wght@400;600;700;800&display=swap" rel="stylesheet"><title>${name}</title><style>body{margin:0;background:#fff;font-family:Assistant,Arial,sans-serif;} main{max-width:1000px;padding:32px;margin:auto;} .sample-page{border-bottom:1px solid #ddd;margin:0 0 50px;padding-bottom:36px;} img{max-width:100%;height:auto;} h1{font-size:24px;} h2{font-size:22px;}</style></head><body><main><h1>${name}</h1>${content.map(p=>`<section class="sample-page" data-page="${p.pageNumber}"><h2>${p.contentName}</h2>${p.contentHtml}</section>`).join("")}</main></body></html>`);
console.log(JSON.stringify({ name, pages: 12, questions: questions.length, components: coverage.length, ready: true }));
