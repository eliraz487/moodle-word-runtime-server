import assert from "node:assert/strict";
import JSZip from "jszip";
import { JSDOM } from "jsdom";
import { parseLessonDocx, parseQuestion } from "../../src/word-lesson/parseLessonDocx.ts";
import { extractGoogleDriveWordFilesFromHtml } from "../../src/word-lesson/parse/googleDriveFolder.ts";
import { buildModuleArtifactsFromParsedLesson } from "../../src/word-lesson/lessonModuleArtifacts.ts";
import { createMatchingQuestion } from "../../src/class-e-to-xmlModule/matching.ts";
import { annotateParsedLessonContentPresentations } from "../../src/word-lesson/contentPresentation.ts";

const escapeXml = (value) => String(value)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;");

const paragraph = (text, { bold = false, highlight = null, color = null } = {}) => [
  "<w:p>",
  "  <w:pPr><w:bidi/></w:pPr>",
  "  <w:r>",
  [
    "    <w:rPr>",
    bold ? "<w:b/>" : "",
    highlight ? `<w:highlight w:val="${escapeXml(highlight)}"/>` : "",
    color ? `<w:color w:val="${escapeXml(color)}"/>` : "",
    "<w:rtl/>",
    "</w:rPr>",
  ].join(""),
  `    <w:t xml:space="preserve">${escapeXml(text)}</w:t>`,
  "  </w:r>",
  "</w:p>",
].join("");

const mixedParagraph = (runs) => [
  "<w:p>",
  "  <w:pPr><w:bidi/></w:pPr>",
  ...runs.map(({ text, bold = false, highlight = null, color = null }) => [
    "  <w:r>",
    [
      "    <w:rPr>",
      bold ? "<w:b/>" : "",
      highlight ? `<w:highlight w:val="${escapeXml(highlight)}"/>` : "",
      color ? `<w:color w:val="${escapeXml(color)}"/>` : "",
      "<w:rtl/>",
      "</w:rPr>",
    ].join(""),
    `    <w:t xml:space="preserve">${escapeXml(text)}</w:t>`,
    "  </w:r>",
  ].join("")),
  "</w:p>",
].join("");

const table = (rows) => [
  "<w:tbl>",
  ...rows.map((row) => [
    "<w:tr>",
    ...row.map((cell) => [
      "<w:tc>",
      paragraph(cell),
      "</w:tc>",
    ].join("")),
    "</w:tr>",
  ].join("")),
  "</w:tbl>",
].join("");

const parsedParagraph = (
  text,
  { isListItem = false, highlight = null, bold = false, color = null } = {},
) => ({
  text,
  isListItem,
  runs: [{
    text,
    style: {
      bold,
      color,
      font: null,
      highlight,
      italic: false,
      rtl: true,
      shading: null,
      size: null,
      strike: false,
      underline: null,
    },
  }],
});

const parseFixtureQuestion = (questionType, paragraphs, overrides = {}) => parseQuestion({
  questionNumber: 1,
  questionType,
  sourceLink: null,
  paragraphs,
  promptPreamble: [],
  groupsQuestionLikeContinuations: false,
  nestedTables: [],
  tableIndex: -1,
  rowIndex: -1,
  rawCellsText: [],
  promptHtml: null,
  responseTemplateHtml: null,
  teacherAnswerHtml: null,
  embeddedImages: [],
  ...overrides,
});

async function createFixture() {
  const body = [
    paragraph("[עמוד 1]"),
    paragraph("[כותרת מקטע]"),
    paragraph("משנה ברכות, ו,ב", { bold: true }),
    paragraph("[פרוש משנת רפאל]"),
    paragraph("המקרה הראשון מודגש, והמשך הפירוש נשאר קריא.", { bold: true }),
    paragraph("[סימון כאמדט]"),
    paragraph("קראו את המשנה. בכל חלק יש מקרה ודין."),
    paragraph("סמנו את המקרים בירוק ואת הדין בצהוב"),
    paragraph('בֵּרַךְ עַל פֵּרוֹת הָאִילָן "בּוֹרֵא פְּרִי הָאֲדָמָה" - יָצָא.'),
    paragraph('וְעַל פֵּרוֹת הָאָרֶץ "בּוֹרֵא פְּרִי הָעֵץ" - לא יָצָא.'),
    paragraph('עַל כֻּלָּם - אִם אָמַר "שֶׁהַכֹּל נִהְיָה בִּדְבָרוֹ" - יָצָא.'),
    paragraph("[תת כותרת]"),
    paragraph("מקרה ראשון"),
    paragraph("ענן מילים"),
    paragraph("כתבו דוגמאות לדברים שאין גידולם מן הארץ."),
    paragraph("[משימת סידור]"),
    paragraph("סדרו את המאכלים לפי סדר הקדימות."),
    paragraph("לחם"),
    paragraph("יין"),
    paragraph("תמר"),
    paragraph("[לוח פתקאות]"),
    paragraph("מדוע ברכת שהכול מופיעה בסוף?"),
    paragraph("[עמוד 2]"),
    paragraph("[אסיף]"),
    paragraph("[סרט]"),
    paragraph("https://youtu.be/i14Y7AQE790"),
    paragraph("שאלת התאמה"),
    paragraph("התאימו בין המושג להסבר."),
    table([
      ["המושג", "ההסבר"],
      ["נפסדו", "היו טובים והתקלקלו"],
      ["מזיק לעולם", "גורם נזק לתבואה"],
    ]),
    paragraph("תמונה"),
    paragraph("התבוננו בתרשים המסכם."),
    paragraph("משפטי נכון / לא נכון:"),
    paragraph("לפי תנא קמא מברכים שהכול. נכון"),
    paragraph("רבי יהודה מסכים בכל המקרים. לא נכון"),
    paragraph("[עמוד 3]"),
    paragraph("[שאלת בגרות לתרגול]"),
    paragraph("[שאלה פתוחה]"),
    paragraph("א. הסבירו את הדין."),
    paragraph("ב. הביאו דוגמה."),
    paragraph("ג. נמקו את תשובתכם."),
    paragraph("[סיכום]"),
    paragraph("בשיעור היום למדנו את עיקרי המשנה."),
    "<w:sectPr/>",
  ].join("");
  const documentXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    `<w:body>${body}</w:body>`,
    "</w:document>",
  ].join("");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file("word/document.xml", documentXml);
  zip.file(
    "word/_rels/document.xml.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

const parsed = await parseLessonDocx(await createFixture());
assert.equal(parsed.pages.length, 3);
assert.equal(parsed.pages[0].questions[0]?.questionType, "MOE Marker");
assert.equal(parsed.pages[0].questions[0]?.parsed.markedWords, undefined);
assert.deepEqual(
  parsed.pages[0].questions.map((question) => question.questionType),
  ["MOE Marker", "ענן מילים", "סידור פריטים", "לוח פתקים"],
);
assert.equal(parsed.pages[0].contentBlocks[1]?.presentation, "mishnaCommentary");
assert.match(parsed.pages[0].contentBlocks[1]?.formattedHtml ?? "", /<strong>/u);
assert.equal(parsed.pages[1].contentBlocks[0]?.presentation, "gather");
assert.equal(parsed.pages[1].contentBlocks[1]?.presentation, "video");
assert.equal(parsed.pages[1].contentBlocks.some((block) => /שאלת התאמה/u.test(block.text)), false);
assert.deepEqual(
  parsed.pages[1].questions.map((question) => question.questionType),
  ["התאמה", "נכון או לא נכון"],
);
assert.equal(parsed.pages[1].questions[0]?.parsed.pairs?.length, 2);
assert.equal(parsed.pages[1].questions[1]?.parsed.pairs?.length, 2);
assert.equal(parsed.pages[2].contentBlocks[0]?.presentation, "practiceExam");
assert.equal(parsed.pages[2].contentBlocks[0]?.renderWhenEmpty, true);
assert.equal(parsed.pages[2].questions.length, 3);
assert.deepEqual(
  parsed.pages[2].questions.map((question) => question.questionType),
  ["שאלה פתוחה", "שאלה פתוחה", "שאלה פתוחה"],
);

const artifacts = buildModuleArtifactsFromParsedLesson(parsed, {
  contentPlacementMode: "questionAdjacent",
  designProfile: "toshba",
});
const partialMarkerPromptLesson = structuredClone(parsed);
partialMarkerPromptLesson.pages[0].questions[0].raw.promptHtml = "<p>סימון קמד״ט</p>";
const partialMarkerPromptArtifacts = buildModuleArtifactsFromParsedLesson(partialMarkerPromptLesson, {
  contentPlacementMode: "questionAdjacent",
  designProfile: "toshba",
});
assert.match(
  partialMarkerPromptArtifacts.moduleXml,
  /עַל כֻּלָּם - אִם אָמַר/u,
  "MOE Marker must retain source paragraphs when legacy promptHtml is partial",
);
assert.match(artifacts.moduleXml, /class="word-moemarker-separated"/u);
assert.match(artifacts.moduleXml, /class="word-moemarker-instruction"/u);
assert.match(artifacts.moduleXml, /class="word-moemarker-source"/u);
assert.ok(
  artifacts.moduleXml.indexOf("קראו את המשנה") <
    artifacts.moduleXml.indexOf("בֵּרַךְ עַל פֵּרוֹת הָאִילָן"),
  "MOE Marker instruction must be rendered before its selectable source",
);
assert.equal(
  (artifacts.moduleXml.match(/קראו את המשנה\. בכל חלק יש מקרה ודין\./gu) ?? []).length,
  1,
  "MOE Marker instruction must not be duplicated",
);
const exportedQuestionBlocks = artifacts.moduleXml.match(/<question type="(?!category)[^"]+">[\s\S]*?<\/question>/gu) ?? [];
const closedGradeTotal = exportedQuestionBlocks
  .filter((block) => !/<question type="(?:essayautograde|description)">/u.test(block))
  .reduce((total, block) => {
    const grade = Number(block.match(/<defaultgrade>([0-9.]+)<\/defaultgrade>/u)?.[1] ?? 0);
    return total + grade;
  }, 0);
const finalOpenGradeTotal = exportedQuestionBlocks
  .filter((block) => /<question type="essayautograde">/u.test(block) && /עמוד 4 \| שאלה/u.test(block))
  .reduce((total, block) => {
    const grade = Number(block.match(/<defaultgrade>([0-9.]+)<\/defaultgrade>/u)?.[1] ?? 0);
    return total + grade;
  }, 0);
assert.match(artifacts.moduleXml, /<question type="moemarker">/u);
assert.match(artifacts.moduleXml, /data-word-external-activity="wordcloud"/u);
assert.match(artifacts.moduleXml, /data-word-external-activity="stickynotes"/u);
assert.doesNotMatch(
  artifacts.moduleXml,
  /<question type="essayautograde">[\s\S]*?\u05de\u05d3\u05d5\u05e2 \u05d1\u05e8\u05db\u05ea \u05e9\u05d4\u05db\u05d5\u05dc \u05de\u05d5\u05e4\u05d9\u05e2\u05d4 \u05d1\u05e1\u05d5\u05e3\?/u,
);
assert.equal(closedGradeTotal, 70);
assert.equal(finalOpenGradeTotal, 30);
assert.equal(
  (artifacts.moduleXml.match(/<hint format="html">/gu) ?? []).length,
  exportedQuestionBlocks.filter((block) => !/<question type="(?:essayautograde|description)">/u.test(block)).length,
);
assert.match(artifacts.moduleXml, /נסו שוב/u);
assert.match(artifacts.moduleXml, /לא נורא, תצליח יותר בשאלה הבאה/u);
assert.match(artifacts.moduleXml, /<enableautograde>0<\/enableautograde>/u);
assert.match(artifacts.moduleXml, /<correctfeedback format="html"><text\/><\/correctfeedback>/u);

for (const answers of [["נכון"], ["לא נכון"], ["נכון", "נכון"], ["לא נכון", "לא נכון"], ["נכון", "לא נכון"], ["נכון", "נכון", "נכון"]]) {
  const binaryLesson = structuredClone(parsed);
  const binaryQuestion = structuredClone(parsed.pages[1].questions[1]);
  binaryQuestion.parsed.pairs = answers.map((left, index) => ({ right: `היגד מספר ${index + 1}`, left }));
  binaryQuestion.parsed.matchingDistractors = [];
  binaryQuestion.questionText = "קבעו אם כל היגד נכון או לא נכון.";
  binaryQuestion.raw.promptHtml = "<p>קבעו אם כל היגד נכון או לא נכון.</p>";
  binaryLesson.pages = [{ ...structuredClone(parsed.pages[1]), pageNumber: 1, contentBlocks: [], questions: [binaryQuestion] }];
  const beforePairs = structuredClone(binaryQuestion.parsed.pairs);
  const binaryArtifacts = buildModuleArtifactsFromParsedLesson(binaryLesson, { designProfile: "toshba" });
  const xml = new JSDOM(binaryArtifacts.moduleXml, { contentType: "text/xml" }).window.document;
  const q = xml.querySelector('question:not([type="category"]):not([type="description"])');
  assert.ok(q);
  if (answers.length === 1) {
    assert.equal(q.getAttribute("type"), "multichoice");
    assert.match(q.querySelector("questiontext text").textContent, /היגד מספר 1/u);
    assert.equal(q.querySelectorAll("answer").length, 2);
    const correct = q.querySelector('answer[fraction="100"] text').textContent;
    assert.equal(new JSDOM(correct).window.document.body.textContent, answers[0]);
    assert.equal(q.querySelector("single").textContent, "true");
  } else {
    assert.equal(q.getAttribute("type"), "matching");
    const rows = [...q.querySelectorAll("subquestion")];
    const nonemptyRows = rows.filter(r => r.querySelector(":scope > text").textContent);
    assert.equal(nonemptyRows.length, answers.length, "No fake or blank prompt should be added");
    assert.deepEqual(nonemptyRows.map(r => r.querySelector("answer text").textContent), answers);
    assert.deepEqual([...new Set(rows.map(r => r.querySelector("answer text").textContent))].sort(), ["לא נכון", "נכון"]);
    assert.ok(rows.length >= 3, "The Moodle editor needs at least three answer rows");
  }
  assert.equal(q.querySelectorAll("hint").length, 1);
  assert.ok(Number(q.querySelector("defaultgrade").textContent) > 0);
  assert.deepEqual(binaryQuestion.parsed.pairs, beforePairs, "Rendering must not mutate the parsed source");
}

const twoPairs = [
  { leftHtml: "<p>פרט ראשון</p>", rightHtml: "קטגוריה אחת" },
  { leftHtml: "<p>פרט שני</p>", rightHtml: "קטגוריה שנייה" },
];
const matchingModel = createMatchingQuestion(false, "two-pairs", "שני זוגות", "התאימו", twoPairs);
const matchingXml = new JSDOM(matchingModel.toXml("test"), { contentType: "text/xml" }).window.document;
assert.equal(matchingModel.pairs.length, 2);
assert.equal(twoPairs.length, 2);
assert.equal(matchingXml.querySelectorAll("subquestion").length, 3);
assert.equal(matchingXml.querySelectorAll("subquestion")[2].querySelector(":scope > text").textContent, "");
assert.deepEqual([...new Set([...matchingXml.querySelectorAll("answer text")].map(e => e.textContent))], twoPairs.map(p => p.rightHtml));

const tableLesson = structuredClone(parsed);
tableLesson.pages = [structuredClone(parsed.pages[2])];
tableLesson.pages[0].questions = [structuredClone(parsed.pages[2].questions[0])];
tableLesson.pages[0].questions[0].raw.responseTemplateHtml = '<p>מלאו את הטבלה</p><table><tr><th colspan="2">תשובה</th></tr><tr><td rowspan="2">מקור</td><td></td></tr><tr><td>&nbsp;</td></tr></table><script>alert(1)</script>';
tableLesson.pages[0].questions[0].raw.teacherAnswerHtml = '<p>תשובה שמיועדת רק למורה</p>';
const tableArtifacts = buildModuleArtifactsFromParsedLesson(tableLesson, { designProfile: "toshba" });
const tableXml = new JSDOM(tableArtifacts.moduleXml, { contentType: "text/xml" }).window.document;
const tableQuestion = tableXml.querySelector('question[type="essayautograde"]');
assert.equal(tableQuestion.querySelector("responseformat").textContent, "editor");
const tableHtml = tableQuestion.querySelector("responsetemplate text").textContent;
const tableDoc = new JSDOM(tableHtml).window.document;
assert.equal(tableDoc.querySelectorAll("table").length, 1);
assert.equal(tableDoc.querySelector("th").getAttribute("colspan"), "2");
assert.equal(tableDoc.querySelector("td").getAttribute("rowspan"), "2");
assert.equal(tableDoc.querySelectorAll("td p br").length, 2);
assert.doesNotMatch(tableHtml, /script|תשובה שמיועדת רק למורה|שורה 1:/u);
assert.ok(tableArtifacts.pageEmbeds.some(p => /<table\b/u.test(p.questionsHtml ?? "")));
for (const fixture of [
  { html: "<p>לפי רבן גמליאל</p><p>לפי חכמים</p>", labels: ["לפי רבן גמליאל", "לפי חכמים"], blanks: 2 },
  { html: "<p>א. תשובה</p><p>ב. תשובה</p><p>ג. תשובה</p>", labels: ["א. תשובה", "ב. תשובה", "ג. תשובה"], blanks: 3 },
  { html: "<p>אנשי כנסת הגדולה היו ______</p><p>שלוש תקנות:</p><p>א. ______</p><p>ב. ______</p><p>ג. ______</p>", labels: ["אנשי כנסת הגדולה היו:", "שלוש תקנות:", "א.", "ב.", "ג."], blanks: 4, section: true },
  { html: "<p>הברכה של ____ טובה יותר כי היא ____.</p><p>זה דומה למה שלמדתי במשנה ש____</p>", labels: ["הברכה של:", "טובה יותר כי היא:", "זה דומה למה שלמדתי במשנה:"], blanks: 3 },
  { html: "<ul><li>__________ 2. __________ 3. __________</li></ul>", labels: ["1.", "2.", "3."], blanks: 3 },
  { html: "<p>תשובה</p>", labels: ["תשובה"], blanks: 1 },
]) {
  const lesson = structuredClone(tableLesson);
  lesson.pages[0].questions[0].raw.responseTemplateHtml = fixture.html;
  const result = buildModuleArtifactsFromParsedLesson(lesson, { designProfile: "toshba" });
  const xml = new JSDOM(result.moduleXml, { contentType: "text/xml" }).window.document;
  const question = xml.querySelector('question[type="essayautograde"]');
  assert.equal(question.querySelector("responseformat").textContent, "editor");
  const html = question.querySelector("responsetemplate text").textContent;
  const doc = new JSDOM(html).window.document;
  assert.deepEqual([...doc.querySelectorAll("th")].map(e => e.textContent), fixture.labels);
  assert.equal(doc.querySelectorAll("td p br").length, fixture.blanks);
  assert.ok([...doc.querySelectorAll("td")].every(e => !e.textContent.trim()));
  if (fixture.section) assert.equal(doc.querySelector('th[colspan="2"]')?.textContent, "שלוש תקנות:");
  assert.doesNotMatch(html, /תשובה שמיועדת רק למורה/u);
  assert.ok(result.pageEmbeds.some(p => /<table\b/u.test(p.questionsHtml ?? "")));
  assert.equal(lesson.pages[0].questions[0].raw.responseTemplateHtml, fixture.html);
  const literature = buildModuleArtifactsFromParsedLesson(lesson, { designProfile: "literature" });
  assert.match(literature.moduleXml, /<responseformat>plain<\/responseformat>/u);
}
const noTemplateLesson = structuredClone(tableLesson);
noTemplateLesson.pages[0].questions[0].raw.responseTemplateHtml = "<p>______</p>";
assert.doesNotMatch(buildModuleArtifactsFromParsedLesson(noTemplateLesson, { designProfile: "toshba" }).moduleXml, /<table\b/u);
assert.equal(artifacts.pageEmbeds.length, 4);
assert.equal(artifacts.pageEmbeds[0].contentHtml ?? "", "");
assert.match(artifacts.pageEmbeds[0].questionsHtml ?? "", /בֵּרַךְ עַל פֵּרוֹת הָאִילָן/u);
assert.match(artifacts.pageEmbeds[1].contentHtml ?? "", /data:image\/png;base64/u);
assert.match(artifacts.pageEmbeds[1].contentHtml ?? "", /https:\/\/www\.mishnayot\.co\.il\//u);
assert.match(artifacts.pageEmbeds[2].contentHtml ?? "", /<iframe/u);
assert.doesNotMatch(artifacts.pageEmbeds[3].contentHtml ?? "", /בשיעור היום למדנו את עיקרי המשנה/u);
assert.match(artifacts.pageEmbeds[3].questionsHtml ?? "", /בשיעור היום למדנו את עיקרי המשנה/u);
assert.match(artifacts.moduleXml, /עמוד 4 \| סיכום העמוד/u);
assert.equal(artifacts.pageEmbeds[3].contentHtml ?? "", "");
assert.match(artifacts.pageEmbeds[3].questionsHtml ?? "", /שאלת בגרות<\/span>/u);
assert.ok(
  artifacts.moduleXml.indexOf("עמוד 4 | שאלת בגרות") <
    artifacts.moduleXml.indexOf("עמוד 4 | שאלה"),
);

const missingVideoUrlParsed = structuredClone(parsed);
const videoWithoutUrl = missingVideoUrlParsed.pages[1].contentBlocks.find(
  (block) => block.presentation === "video",
);
assert.ok(videoWithoutUrl);
videoWithoutUrl.text = "צפו בסרטון וחשבו מה אתם הייתם בוחרים.";
videoWithoutUrl.formattedHtml = "<p>צפו בסרטון וחשבו מה אתם הייתם בוחרים.</p>";
const missingVideoUrlArtifacts = buildModuleArtifactsFromParsedLesson(
  missingVideoUrlParsed,
  {
    contentPlacementMode: "questionAdjacent",
    designProfile: "toshba",
  },
);
assert.match(
  missingVideoUrlArtifacts.pageEmbeds[2].contentHtml ?? "",
  /צפו בסרטון וחשבו מה אתם הייתם בוחרים/u,
);
assert.doesNotMatch(
  missingVideoUrlArtifacts.pageEmbeds[2].contentHtml ?? "",
  /<iframe[^>]+src=["']\s*["']/u,
);

const surveyQuestion = parseFixtureQuestion("\u05e1\u05e7\u05e8", [
  parsedParagraph("\u05e2\u05dc \u05d0\u05d9\u05d6\u05d5 \u05d0\u05e8\u05d5\u05d7\u05d4 \u05d4\u05d9\u05d9\u05ea\u05dd \u05e8\u05d5\u05e6\u05d9\u05dd \u05dc\u05d4\u05d5\u05d3\u05d5\u05ea?"),
  parsedParagraph("\u05e7\u05e2\u05e8\u05ea \u05de\u05e8\u05e7 \u05d9\u05e8\u05e7\u05d5\u05ea", { isListItem: true }),
  parsedParagraph("\u05dc\u05d7\u05dd", { isListItem: true }),
  parsedParagraph("\u05e4\u05d9\u05e8\u05d5\u05ea \u05de\u05e9\u05d1\u05e2\u05ea \u05d4\u05de\u05d9\u05e0\u05d9\u05dd", { isListItem: true }),
]);
assert.equal(surveyQuestion.parsed.activityKind, "survey");
assert.deepEqual(surveyQuestion.parsed.options, [
  "\u05e7\u05e2\u05e8\u05ea \u05de\u05e8\u05e7 \u05d9\u05e8\u05e7\u05d5\u05ea",
  "\u05dc\u05d7\u05dd",
  "\u05e4\u05d9\u05e8\u05d5\u05ea \u05de\u05e9\u05d1\u05e2\u05ea \u05d4\u05de\u05d9\u05e0\u05d9\u05dd",
]);
const parsedWithSurvey = structuredClone(parsed);
parsedWithSurvey.pages[0].questions.push(surveyQuestion);
const surveyArtifacts = buildModuleArtifactsFromParsedLesson(parsedWithSurvey, {
  contentPlacementMode: "questionAdjacent",
  designProfile: "toshba",
});
assert.match(surveyArtifacts.moduleXml, /data-word-external-activity="choice"/u);
assert.match(surveyArtifacts.moduleXml, /data-word-external-options=/u);
assert.match(surveyArtifacts.moduleXml, /data-word-external-placeholder="__WORD_EXTERNAL_ACTIVITY_URL_[a-f0-9]+__"/u);
assert.doesNotMatch(
  surveyArtifacts.moduleXml,
  /<question type="multichoice">[\s\S]*?\u05e2\u05dc \u05d0\u05d9\u05d6\u05d5 \u05d0\u05e8\u05d5\u05d7\u05d4/u,
);

const compactBinaryMatching = parseFixtureQuestion("התאמה", [
  parsedParagraph("על פי הסרטון, מה עיקר ומה טפל בקרמבו?"),
  parsedParagraph("קצפת עיקר", { isListItem: true }),
  parsedParagraph("ביסקוויט טפל", { isListItem: true }),
]);
assert.deepEqual(compactBinaryMatching.parsed.pairs, [
  { right: "קצפת", left: "עיקר" },
  { right: "ביסקוויט", left: "טפל" },
]);

const compactRepeatedSuffixMatching = parseFixtureQuestion("התאמה", [
  parsedParagraph("כתבו ליד כל מזון מהי הברכה האחרונה המתאימה לו."),
  parsedParagraph("לחם ברכת המזון"),
  parsedParagraph("ביצה בורא נפשות"),
  parsedParagraph("עוגיה מעין שלוש"),
  parsedParagraph("חלה ברכת המזון"),
  parsedParagraph("תמר מעין שלוש"),
  parsedParagraph("שניצל בורא נפשות"),
]);
assert.equal(compactRepeatedSuffixMatching.parsed.pairs?.length, 6);
assert.deepEqual(compactRepeatedSuffixMatching.parsed.pairs?.[0], {
  right: "לחם",
  left: "ברכת המזון",
});

const matchingWithPairRowsInsidePrompt = parseFixtureQuestion("התאמה", [{
  ...parsedParagraph(
    "התאימו בין כל מילה למה שהיא מלמדת?\nהמשנה כתבה בונים את הכותל א\nהמשנה כתבה בונים באמצע ב\nא. דין הכותל\nב. מקום הכותל",
  ),
  runs: parsedParagraph(
    "התאימו בין כל מילה למה שהיא מלמדת?\nהמשנה כתבה בונים את הכותל א\nהמשנה כתבה בונים באמצע ב\nא. דין הכותל\nב. מקום הכותל",
  ).runs,
}]);
assert.deepEqual(matchingWithPairRowsInsidePrompt.parsed.pairs, [
  { right: "המשנה כתבה בונים את הכותל", left: "דין הכותל" },
  { right: "המשנה כתבה בונים באמצע", left: "מקום הכותל" },
]);
assert.equal(
  matchingWithPairRowsInsidePrompt.questionText,
  "התאימו בין כל מילה למה שהיא מלמדת?",
);
assert.doesNotMatch(
  matchingWithPairRowsInsidePrompt.raw.promptHtml ?? "",
  /המשנה כתבה בונים/u,
);

const matchingWithTrailingPairLabels = parseFixtureQuestion("התאמה", [
  parsedParagraph("התאימו בין כל מילה למה שהיא מלמדת?"),
  parsedParagraph("המשנה כתבה בונים את הכותל א", { isListItem: true }),
  parsedParagraph("המשנה כתבה בונים באמצע ב", { isListItem: true }),
  parsedParagraph("א. דין הכותל"),
  parsedParagraph("ב. מקום הכותל"),
]);
assert.deepEqual(matchingWithTrailingPairLabels.parsed.pairs, [
  { right: "המשנה כתבה בונים את הכותל", left: "דין הכותל" },
  { right: "המשנה כתבה בונים באמצע", left: "מקום הכותל" },
]);
assert.equal(
  matchingWithTrailingPairLabels.questionText,
  "התאימו בין כל מילה למה שהיא מלמדת?",
);
assert.doesNotMatch(
  matchingWithTrailingPairLabels.raw.promptHtml ?? "",
  /המשנה כתבה בונים/u,
);

const openQuestionWithInlineMarker = parseFixtureQuestion(
  "שאלה פתוחה",
  [parsedParagraph("ברכות")],
  { promptHtml: "<p>[שאלה פתוחה]<br/><strong>ברכות</strong></p>" },
);
assert.doesNotMatch(openQuestionWithInlineMarker.raw.promptHtml ?? "", /\[שאלה\s+פתוחה\]/u);
assert.match(openQuestionWithInlineMarker.raw.promptHtml ?? "", /<strong>ברכות<\/strong>/u);

const mixedChoiceNumbering = parseFixtureQuestion("חד ברירה", [
  parsedParagraph("מדוע אין לומר את המילים האלה?"),
  parsedParagraph("כי זו ברכה אחרת.", { isListItem: true }),
  parsedParagraph("כי זו אינה מטרת הישיבה בארץ.", {
    isListItem: true,
    highlight: "yellow",
  }),
  parsedParagraph("כי הפירות אינם משובחים.", { isListItem: true }),
  parsedParagraph("4. כי הברכה צריכה להיות קצרה."),
]);
assert.deepEqual(mixedChoiceNumbering.parsed.options, [
  "כי זו ברכה אחרת.",
  "כי זו אינה מטרת הישיבה בארץ.",
  "כי הפירות אינם משובחים.",
  "כי הברכה צריכה להיות קצרה.",
]);
assert.deepEqual(mixedChoiceNumbering.parsed.correctOptionIndexes, [1]);

const neutralWordColorChoice = parseFixtureQuestion("חד ברירה", [
  parsedParagraph("איזו ברכה מתאימה?"),
  parsedParagraph("בורא פרי העץ.", { isListItem: true, color: "303030" }),
  parsedParagraph("שהכול נהיה בדברו.", {
    isListItem: true,
    color: "303030",
    highlight: "yellow",
  }),
  parsedParagraph("בורא מיני מזונות.", { isListItem: true, color: "303030" }),
]);
assert.equal(neutralWordColorChoice.questionType, "חד ברירה");
assert.deepEqual(neutralWordColorChoice.parsed.correctOptionIndexes, [1]);

const trueFalseWithColumnHeader = parseFixtureQuestion("נכון או לא נכון", [
  parsedParagraph("סמנו אם כל היגד נכון או לא נכון."),
  parsedParagraph("נכון / לא נכון"),
  parsedParagraph("היגד ראשון. נכון"),
  parsedParagraph("היגד שני. לא נכון"),
  parsedParagraph("היגד שלישי. נכון"),
]);
assert.deepEqual(trueFalseWithColumnHeader.parsed.pairs, [
  { right: "היגד ראשון", left: "נכון" },
  { right: "היגד שני", left: "לא נכון" },
  { right: "היגד שלישי", left: "נכון" },
]);

const explicitLawWordSelect = parseFixtureQuestion("סימון מילים", [
  parsedParagraph("קראו את המשנה וסמנו בצהוב את הדין הנלמד מהמשנה."),
  parsedParagraph("הביאו לפניו מליח ופת עמו."),
  parsedParagraph("זֶה הַכְּלָל:"),
  parsedParagraph("כָּל שֶׁהוּא עִקָּר וְעִמּוֹ טְפֵלָה,"),
  parsedParagraph("מְבָרֵךְ עַל הָעִקָּר וּפוֹטֵר אֶת הַטְּפֵלָה."),
]);
assert.deepEqual(explicitLawWordSelect.parsed.markedWords, [
  "כָּל שֶׁהוּא עִקָּר וְעִמּוֹ טְפֵלָה",
  "מְבָרֵךְ עַל הָעִקָּר וּפוֹטֵר אֶת הַטְּפֵלָה",
]);

const qamdtWordSelect = parseFixtureQuestion("סימון מילים", [
  parsedParagraph('כאמד"ט (כותרת, אומר, מקרה, דין, טעם)', { bold: true }),
  parsedParagraph("קראו את המשנה וסמנו את החלקים שמרכיבים אותה."),
  parsedParagraph("סמנו בכתום את הכותרת."),
  parsedParagraph("במשנה יש שלושה מקרים: סמנו בירוק את המקרים וסמנו בצהוב את שלושת הדינים."),
  parsedParagraph("תוכן:"),
  parsedParagraph("כיצד מברכים על הפירות?"),
  parsedParagraph('על פירות האילן אומר: "בורא פרי העץ".'),
  parsedParagraph('ועל פירות הארץ אומר: "בורא פרי האדמה".'),
  parsedParagraph('ועל הירקות אומר: "בורא פרי האדמה".'),
  parsedParagraph('רבי יהודה אומר: "בורא מיני דשאים".'),
]);
assert.equal(qamdtWordSelect.questionType, "MOE Marker");
assert.equal(qamdtWordSelect.parsed.markedWords, undefined);
assert.match(qamdtWordSelect.questionText ?? "", /כיצד מברכים על הפירות/u);
assert.match(qamdtWordSelect.questionText ?? "", /רבי יהודה אומר/u);

const extensionlessWordRows = extractGoogleDriveWordFilesFromHtml([
  '<tr data-id="word-file-id" data-target="doc">',
  '  <strong class="DNoYtb">שיעור 1 - מבוא</strong>',
  '  <span aria-label="שיעור 1 - מבוא Microsoft Word Shared"></span>',
  '</tr>',
].join(""));
assert.equal(extensionlessWordRows.length, 1);
assert.equal(extensionlessWordRows[0]?.fileName, "שיעור 1 - מבוא.docx");

const aliasZip = new JSZip();
const aliases = [
  ["סידור היגדים", "סידור פריטים"],
  ["שאלת נכון/לא נכון", "נכון או לא נכון"],
  ["שאלת רב-ברירה", "רב ברירה"],
  ["שאלה רב-ברירה", "רב ברירה"],
  ["שאלת לוח שיתופי", "לוח פתקים"],
  ["השלמה מתרמילון", "השלמה עם תרמילון"],
  ["שאלת השלמה מתרמילון", "השלמה עם תרמילון"],
  ["שאלת סימון", "סימון מילים"],
  ["משימת סימון", "סימון מילים"],
  ["משימת התאמה", "התאמה"],
  ["שאלה פתוחה קצרה", "שאלה פתוחה"],
  ["צרוף קובץ", "צירוף קובץ"],
];
aliasZip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${aliases.map(([tag], index) => paragraph(`[עמוד ${index + 1}]`) + paragraph(`[${tag}]`) + paragraph("הנחיה לבדיקת זיהוי הרכיב.")).join("")}</w:body></w:document>`);
const aliasLesson = await parseLessonDocx(await aliasZip.generateAsync({ type: "nodebuffer" }));
assert.deepEqual(aliasLesson.pages.flatMap(p => p.questions.map(q => q.questionType)), aliases.map(([, type]) => type));
const trueFalseSeparateLine = parseFixtureQuestion("נכון או לא נכון", [
  parsedParagraph("היגד לבדיקה."),
  { ...parsedParagraph("נכון / לא נכון"), runs: [...parsedParagraph("נכון", { highlight: "green" }).runs, ...parsedParagraph(" / לא נכון").runs] },
]);
assert.deepEqual(trueFalseSeparateLine.parsed.pairs, [{ right: "היגד לבדיקה", left: "נכון" }]);
const trueFalseTrailingPeriod = parseFixtureQuestion("נכון או לא נכון", [
  { ...parsedParagraph("היגד נוסף נכון / לא נכון."), runs: [...parsedParagraph("היגד נוסף נכון / ").runs, ...parsedParagraph("לא נכון.", { highlight: "yellow" }).runs] },
]);
assert.deepEqual(trueFalseTrailingPeriod.parsed.pairs, [{ right: "היגד נוסף", left: "לא נכון" }]);

const indexedGapLesson = structuredClone(parsed);
indexedGapLesson.pages = [{ pageNumber: 1, pageTitle: null, contentBlocks: [], questions: [{
  questionNumber: 1, questionType: "השלמה עם תרמילון", sourceLink: null,
  questionText: "השלימו את המילה. צדקה היא צדקה.",
  parsed: { missingWords: ["צדקה"] },
  raw: { cellsText: [], tableIndex: -1, rowIndex: -1, promptHtml: "<p>השלימו את המילה.</p><p>[[1]] היא צדקה.</p>" },
}] }];
const indexedGapArtifacts = buildModuleArtifactsFromParsedLesson(indexedGapLesson, { designProfile: "toshba" });
const indexedGapXml = new JSDOM(indexedGapArtifacts.moduleXml, { contentType: "text/xml" }).window.document;
const indexedGapQuestion = indexedGapXml.querySelector('question[type="gapfill"]');
assert.equal(indexedGapQuestion.querySelectorAll("answer").length, 1);
assert.match(indexedGapQuestion.querySelector("questiontext > text").textContent, /\[צדקה\] היא צדקה/u);

const boldTrueFalseHighlight = parseFixtureQuestion("נכון או לא נכון", [{
  ...parsedParagraph("היגד מודגש. נכון / לא נכון"),
  runs: [...parsedParagraph("היגד מודגש. ", { bold: true }).runs,
    ...parsedParagraph("נכון", { bold: true, highlight: "green" }).runs,
    ...parsedParagraph(" / לא נכון", { bold: true }).runs],
}]);
assert.deepEqual(boldTrueFalseHighlight.parsed.pairs, [{ right: "היגד מודגש", left: "נכון" }]);
const boundedVideoLesson = structuredClone(indexedGapLesson);
boundedVideoLesson.pages[0].contentBlocks = [{ kind: "body", presentation: "video", text: "צפו בסרטון.\nhttps://www.youtube.com/watch?v=0BGuD5xAHUU&end=148" }];
const boundedVideo = buildModuleArtifactsFromParsedLesson(boundedVideoLesson, { designProfile: "toshba" });
assert.match(JSON.stringify(boundedVideo.splitPageEmbeds), /youtube\.com\/embed\/0BGuD5xAHUU\?end=148/u);

const tableWordSelectLesson = structuredClone(indexedGapLesson);
tableWordSelectLesson.pages = [{
  pageNumber: 1,
  pageTitle: "ראיה מן התוספתא",
  contentBlocks: [],
  questions: [{
    questionNumber: 1,
    questionType: "סימון מילים",
    sourceLink: null,
    questionText: "לפניכם טבלה ובה ציטוט דברי התוספתא ופירושם. סמנו את המשפט שממנו הוכיחה הגמרא שמחיצה היא גודא.",
    parsed: { markedWords: ["מחיצת הכרם שנפרצה"] },
    raw: {
      cellsText: [],
      tableIndex: -1,
      rowIndex: -1,
      promptHtml: [
        "<p>לפניכם טבלה ובה ציטוט דברי התוספתא ופירושם. סמנו את המשפט שממנו הוכיחה הגמרא שמחיצה היא גודא.</p>",
        '<table style="border:1px solid red"><tr><th style="font-size:30px">ציטוט דברי התוספתא</th><th>פירוש</th></tr>',
        "<tr><td>מחיצת הכרם שנפרצה</td><td>הגדר שהפרידה בין הכרם לשדה נפרצה</td></tr>",
        "<tr><td>אומר לו גדור</td><td>על בעל הכרם לתקן את הפרצה</td></tr></table>",
      ].join(""),
      paragraphs: [parsedParagraph("לפניכם טבלה ובה ציטוט דברי התוספתא ופירושם. סמנו את המשפט שממנו הוכיחה הגמרא שמחיצה היא גודא.")],
    },
  }],
}];
const tableWordSelectArtifacts = buildModuleArtifactsFromParsedLesson(tableWordSelectLesson, {
  contentPlacementMode: "sourcePages",
  designProfile: "toshba",
});
const tableWordSelectXml = new JSDOM(
  tableWordSelectArtifacts.moduleXml,
  { contentType: "text/xml" },
).window.document;
const tableWordSelectQuestion = tableWordSelectXml.querySelector('question[type="wordselect"]');
assert.ok(tableWordSelectQuestion);
const tableWordSelectInstruction = tableWordSelectQuestion.querySelector("introduction")?.textContent ?? "";
const tableWordSelectPrompt = tableWordSelectQuestion.querySelector("questiontext > text")?.textContent ?? "";
assert.match(tableWordSelectInstruction, /לפניכם טבלה/u);
assert.match(tableWordSelectPrompt, /\[מחיצת הכרם שנפרצה\]/u);
assert.match(tableWordSelectPrompt, /הגדר שהפרידה בין הכרם לשדה נפרצה/u);
assert.match(tableWordSelectPrompt, /אומר לו גדור/u);
assert.doesNotMatch(tableWordSelectPrompt, /לפניכם טבלה|<table|style=/u);

const contentOnlyLesson = structuredClone(indexedGapLesson);
contentOnlyLesson.pages = [{
  pageNumber: 1,
  pageTitle: "הסבר",
  contentBlocks: [{ kind: "body", presentation: "pageBody", text: "הסבר לימודי לתלמיד." }],
  questions: [],
}];
const contentOnlyArtifacts = buildModuleArtifactsFromParsedLesson(contentOnlyLesson, {
  contentPlacementMode: "sourcePages",
  includePageDescriptionQuestions: false,
  designProfile: "toshba",
});
assert.match(contentOnlyArtifacts.moduleXml, /קראו את ההסבר המופיע לצד דף הגמרא/u);
assert.doesNotMatch(contentOnlyArtifacts.moduleXml, /data-word-content-page-anchor=&quot;true&quot; hidden/u);

const framedAuthoringNoteLesson = annotateParsedLessonContentPresentations({
  meta: {
    unitName: "תושבע",
    cluster: null,
    pair: null,
    lessonNumber: "1",
    lessonName: "בדיקת מסגרת",
    lessonType: null,
  },
  sourceFormat: "color-coded",
  pages: [{
    pageNumber: 1,
    pageTitle: null,
    contentBlocks: [{
      kind: "body",
      presentation: "pageBody",
      text: "מבנה המשפט ומונח",
      formattedHtml: "<p>מבנה המשפט ומונח</p>",
      tooltips: [
        { text: "מבנה המשפט", tooltip: "לעצב במסגרת" },
        { text: "מונח", tooltip: "הסבר אמיתי" },
      ],
    }],
    questions: [],
  }],
});
assert.equal(
  framedAuthoringNoteLesson.pages[0]?.contentBlocks[0]?.presentation,
  "styledText",
);
assert.deepEqual(framedAuthoringNoteLesson.pages[0]?.contentBlocks[0]?.tooltips, [
  { text: "מונח", tooltip: "הסבר אמיתי" },
]);
const framedAuthoringNoteArtifacts = buildModuleArtifactsFromParsedLesson(
  framedAuthoringNoteLesson,
  { contentPlacementMode: "sourcePages", designProfile: "toshba" },
);
assert.match(
  framedAuthoringNoteArtifacts.pageEmbeds[0]?.contentHtml ?? "",
  /word-toshba-styled-text/u,
);
assert.match(framedAuthoringNoteArtifacts.pageEmbeds[0]?.contentHtml ?? "", /הסבר אמיתי/u);
assert.doesNotMatch(
  framedAuthoringNoteArtifacts.pageEmbeds[0]?.contentHtml ?? "",
  /לעצב במסגרת/u,
);

const gatherLeadZip = new JSZip();
gatherLeadZip.file("word/document.xml", [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  paragraph("מקטע 1", { highlight: "cyan" }),
  paragraph("פתיחה", { color: "0000ff", bold: true }),
  paragraph("פתיחת השיעור."),
  paragraph("סקר", { highlight: "yellow" }),
  paragraph("מה דעתכם?"),
  paragraph("אפשרות ראשונה"),
  paragraph("אפשרות שנייה"),
  paragraph("שאלה פתוחה", { highlight: "yellow" }),
  paragraph("כתבו משפט קצר."),
  paragraph("מקטע 2", { highlight: "cyan" }),
  paragraph("אסיף", { highlight: "magenta" }),
  paragraph("לפניכם שלושה חלקים של הסוגיה. התאימו לכל כותרת את תפקידה."),
  paragraph("התאמה", { highlight: "yellow" }),
  paragraph("חלק א של הסוגיה"),
  table([
    ["המונח", "התפקיד"],
    ["מחיצה", "כותל"],
  ]),
  "</w:body></w:document>",
].join(""));
const gatherLeadLesson = await parseLessonDocx(
  await gatherLeadZip.generateAsync({ type: "nodebuffer" }),
);
assert.equal(gatherLeadLesson.pages.length, 2);
assert.equal(gatherLeadLesson.pages[1]?.questions.length, 1);
assert.match(
  gatherLeadLesson.pages[1]?.questions[0]?.raw.promptHtml ?? "",
  /לפניכם שלושה חלקים של הסוגיה/u,
);
assert.doesNotMatch(
  gatherLeadLesson.pages[1]?.contentBlocks.map((block) => block.text).join("\n") ?? "",
  /לפניכם שלושה חלקים של הסוגיה/u,
);
assert.ok(gatherLeadLesson.pages[1]?.contentBlocks.some(
  (block) => block.presentation === "gather" && block.renderWhenEmpty === true,
));

const legacyGemaraZip = new JSZip();
legacyGemaraZip.file("word/document.xml", [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  paragraph("מקטע 1", { highlight: "cyan" }),
  paragraph("כותרת מקטע", { color: "0000ff", bold: true }),
  paragraph("פתיחה ללימוד הסוגיה."),
  paragraph("סקר", { highlight: "yellow" }),
  paragraph("מה דעתכם?"),
  paragraph("אפשרות ראשונה"),
  paragraph("אפשרות שנייה"),
  paragraph("אפשרות שלישית"),
  paragraph("בשיעור היום נברר את הסוגיה.", { bold: true }),
  paragraph("מקטע 2", { highlight: "cyan" }),
  paragraph("שאלת רב ברירה", { highlight: "yellow" }),
  paragraph("בחרו את התשובה."),
  paragraph("תשובה ראשונה", { bold: true }),
  paragraph("תשובה שנייה", { bold: true }),
  paragraph("תשובה שלישית", { bold: true }),
  paragraph("תשובה רביעית", { bold: true }),
  paragraph("בדרך כלל ממשיכים מכאן להסבר.", { bold: true }),
  paragraph("עמוד חדש", { highlight: "magenta" }),
  paragraph("תשובת רב ברירה", { highlight: "yellow" }),
  paragraph("כתבו את מספר התמונה המתאימה: _2__"),
  paragraph("שאלת התאמה"),
  paragraph("התאימו בין המשפטים להסברים."),
  paragraph("משפט ראשון א"),
  paragraph("משפט שני ב"),
  paragraph("א. הסבר ראשון"),
  paragraph("ב. הסבר שני"),
  paragraph("אסיף", { highlight: "magenta" }),
  paragraph("סיכום השיעור."),
  "</w:body></w:document>",
].join(""));
const legacyGemaraLesson = await parseLessonDocx(
  await legacyGemaraZip.generateAsync({ type: "nodebuffer" }),
);
assert.equal(legacyGemaraLesson.pages.length, 4);
assert.equal(legacyGemaraLesson.pages[0]?.questions.length, 1);
assert.equal(legacyGemaraLesson.pages[0]?.questions[0]?.parsed.options?.length, 3);
assert.match(
  legacyGemaraLesson.pages[0]?.contentBlocks.map((block) => block.text).join("\n") ?? "",
  /בשיעור היום נברר/u,
);
assert.equal(legacyGemaraLesson.pages[1]?.questions.length, 1);
assert.equal(legacyGemaraLesson.pages[1]?.questions[0]?.parsed.options?.length, 4);
assert.match(
  legacyGemaraLesson.pages[1]?.contentBlocks.map((block) => block.text).join("\n") ?? "",
  /בדרך כלל ממשיכים/u,
);
assert.deepEqual(
  legacyGemaraLesson.pages[2]?.questions.map((question) => question.questionType),
  ["שאלה פתוחה", "התאמה"],
);
assert.match(legacyGemaraLesson.pages[2]?.questions[0]?.questionText ?? "", /_____/u);
assert.doesNotMatch(legacyGemaraLesson.pages[2]?.questions[0]?.questionText ?? "", /_2__/u);
assert.deepEqual(legacyGemaraLesson.pages[2]?.questions[1]?.parsed.pairs, [
  { right: "משפט ראשון", left: "הסבר ראשון" },
  { right: "משפט שני", left: "הסבר שני" },
]);
assert.equal(legacyGemaraLesson.pages[3]?.pageTitle, "אסיף");
assert.equal(legacyGemaraLesson.pages[3]?.contentBlocks[0]?.presentation, "gather");

const numberedLegacyGemaraZip = new JSZip();
numberedLegacyGemaraZip.file("word/document.xml", [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  paragraph("מדריך למורה"),
  paragraph("הערות שאינן מיועדות לתלמיד."),
  paragraph("עמוד 1", { highlight: "cyan" }),
  paragraph("טקסט", { highlight: "yellow", color: "0000ff" }),
  paragraph("פתיחה ללימוד הסוגיה."),
  paragraph("הערת עריכה למחיקה", { color: "ff0000" }),
  mixedParagraph([
    { text: "הסבר מקדים שנשאר בתוכן. " },
    { text: "העתקה", highlight: "yellow", color: "0000ff", bold: true },
  ]),
  paragraph("העתיקו את תשובת הגמרא."),
  paragraph("רב", { highlight: "yellow" }),
  paragraph("3. העמקה"),
  paragraph("הסבר העמקה שמופיע אחרי השאלה."),
  paragraph("עמוד 2", { highlight: "cyan" }),
  paragraph("שאלת חד ברירה", { highlight: "yellow", color: "0000ff" }),
  paragraph("בחרו את התשובה הנכונה."),
  paragraph("תשובה נכונה", { highlight: "yellow" }),
  paragraph("מסיח ראשון"),
  paragraph("מסיח שני"),
  paragraph("1. ניתוח מבנה 7 השלבים"),
  paragraph("הערת בקרה שאינה מיועדת לתלמיד."),
  "</w:body></w:document>",
].join(""));
const numberedLegacyGemaraLesson = await parseLessonDocx(
  await numberedLegacyGemaraZip.generateAsync({ type: "nodebuffer" }),
);
assert.equal(numberedLegacyGemaraLesson.pages.length, 2);
assert.equal(numberedLegacyGemaraLesson.pages[0]?.questions[0]?.questionType, "שאלה פתוחה");
assert.match(
  numberedLegacyGemaraLesson.pages[0]?.contentBlocks.map((block) => block.text).join("\n") ?? "",
  /הסבר מקדים שנשאר בתוכן/u,
);
assert.match(
  numberedLegacyGemaraLesson.pages[0]?.contentBlocks.map((block) => block.text).join("\n") ?? "",
  /3\. העמקה[\s\S]*הסבר העמקה/u,
);
assert.doesNotMatch(
  numberedLegacyGemaraLesson.pages[0]?.questions[0]?.questionText ?? "",
  /העמקה/u,
);
assert.match(
  numberedLegacyGemaraLesson.pages[0]?.questions[0]?.raw.teacherAnswerHtml ?? "",
  /רב/u,
);
assert.equal(numberedLegacyGemaraLesson.pages[1]?.questions[0]?.questionType, "חד ברירה");
assert.doesNotMatch(
  numberedLegacyGemaraLesson.pages[0]?.contentBlocks.map((block) => block.text).join("\n") ?? "",
  /הערת עריכה/u,
);
assert.doesNotMatch(
  numberedLegacyGemaraLesson.pages.flatMap((page) => page.contentBlocks).map((block) => block.text).join("\n"),
  /מדריך למורה/u,
);
assert.doesNotMatch(
  JSON.stringify(numberedLegacyGemaraLesson),
  /הערת בקרה/u,
);

const assifTablesGemaraZip = new JSZip();
assifTablesGemaraZip.file("word/document.xml", [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  paragraph("מקטע 1", { highlight: "cyan" }),
  paragraph("כותרת מקטע", { color: "0000ff", bold: true }),
  paragraph("פתיחה ללימוד הסוגיה."),
  paragraph("שאלה פתוחה", { highlight: "yellow" }),
  paragraph("כתבו מה למדתם."),
  paragraph("מקטע 2", { highlight: "cyan" }),
  paragraph("שאלה פתוחה", { highlight: "yellow" }),
  paragraph("סכמו את המהלך."),
  paragraph("אסיף", { highlight: "magenta" }),
  paragraph("לפניכם שלושת חלקי הסוגיה. התאימו בין הציטוט להסבר."),
  paragraph("התאמה", { highlight: "yellow" }),
  paragraph("חלק א של הסוגיה - מחיצה = כותל", { bold: true }),
  table([
    ["הציטוט", "ההסבר"],
    ["מאי מחיצה גודא", "פירוש מחיצה ככותל"],
  ]),
  paragraph("חלק ב של הסוגיה - מחיצה = חלוקה", { bold: true }),
  table([
    ["הציטוט", "ההסבר"],
    ["ואימא מחיצה פלוגתא", "ניסיון להסבר חלופי"],
  ]),
  paragraph("חלק ג של הסוגיה - הקשיים הלשוניים במשנה", { bold: true }),
  table([
    ["הציטוט", "ההסבר"],
    ["שרצו לחצות מבעי ליה", "קושי לשוני"],
  ]),
  paragraph("טבלה פתוחה", { highlight: "yellow" }),
  paragraph("השוו בין שני הפירושים והשלימו את הטבלה."),
  table([
    ["פירוש", "מסקנה"],
    ["מחיצה = כותל", ""],
  ]),
  "</w:body></w:document>",
].join(""));
const assifTablesGemaraLesson = await parseLessonDocx(
  await assifTablesGemaraZip.generateAsync({ type: "nodebuffer" }),
);
assert.equal(assifTablesGemaraLesson.pages.length, 3);
assert.equal(assifTablesGemaraLesson.pages[2]?.pageTitle, "אסיף");
assert.deepEqual(
  assifTablesGemaraLesson.pages[2]?.questions.map((question) => question.questionType),
  ["התאמה", "התאמה", "התאמה", "טבלה פתוחה"],
);
assert.match(
  assifTablesGemaraLesson.pages[2]?.questions[0]?.raw.promptHtml ?? "",
  /לפניכם שלושת חלקי הסוגיה/u,
);
assert.deepEqual(
  assifTablesGemaraLesson.pages[2]?.questions.slice(0, 3).map((question) =>
    question.parsed.pairs?.[0]?.right
  ),
  ["מאי מחיצה גודא", "ואימא מחיצה פלוגתא", "שרצו לחצות מבעי ליה"],
);

const sequencedGemaraZip = new JSZip();
sequencedGemaraZip.file("word/document.xml", [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  paragraph("מקטע 1", { highlight: "cyan" }),
  paragraph("כותרת מקטע", { color: "0000ff", bold: true }),
  paragraph("פתיחה ללימוד הגמרא."),
  paragraph("סקר", { highlight: "yellow" }),
  paragraph("מה דעתכם?"),
  paragraph("1. אפשרות ראשונה"),
  paragraph("2. אפשרות שנייה"),
  paragraph("כעת נעבור להסבר הבא.", { bold: true }),
  paragraph("שאלת רב ברירה", { highlight: "yellow" }),
  paragraph("בחרו את התשובה."),
  paragraph("1. תשובה ראשונה", { bold: true }),
  paragraph("2. תשובה שנייה", { bold: true }),
  paragraph("מקטע 2", { highlight: "cyan" }),
  paragraph("שאלה פתוחה", { highlight: "yellow" }),
  paragraph("סכמו את מה שלמדתם."),
  "</w:body></w:document>",
].join(""));
const sequencedGemaraLesson = await parseLessonDocx(
  await sequencedGemaraZip.generateAsync({ type: "nodebuffer" }),
);
assert.equal(sequencedGemaraLesson.pages.length, 2);
assert.equal(sequencedGemaraLesson.pages[0]?.questions.length, 2);
assert.equal(sequencedGemaraLesson.pages[1]?.questions.length, 1);
assert.match(
  sequencedGemaraLesson.pages[0]?.contentBlocks.map((block) => block.text).join("\n") ?? "",
  /כעת נעבור/u,
);

const continuedWordBankGemaraZip = new JSZip();
continuedWordBankGemaraZip.file("word/document.xml", [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  paragraph("מקטע 1", { highlight: "cyan" }),
  paragraph("פתיחה ללימוד הגמרא."),
  paragraph("טבלה פתוחה", { highlight: "yellow" }),
  paragraph("השלימו את הטבלה בעזרת המילים [תרמילון:"),
  table([
    ["ציטוט", "תפקיד בסוגיה"],
    ["סברוה מאי מחיצה גודא", ""],
  ]),
  paragraph("פירוש המילה: מחיצה", { bold: true }),
  paragraph("מונח הדיון: סברוה", { bold: true }),
  paragraph("הסבר המונח: כך דרשו בבית המדרש]", { bold: true }),
  paragraph("הבנת מהלך הסוגיה", { bold: true, color: "0000ff" }),
  paragraph("כעת ממשיכים להסבר הבא."),
  paragraph("מקטע 2", { highlight: "cyan" }),
  paragraph("שאלה פתוחה", { highlight: "yellow" }),
  paragraph("סכמו את החלק הראשון."),
  paragraph("שאלה פתוחה", { highlight: "yellow" }),
  paragraph("כתבו שאלה שנותרה לכם."),
  "</w:body></w:document>",
].join(""));
const continuedWordBankGemaraLesson = await parseLessonDocx(
  await continuedWordBankGemaraZip.generateAsync({ type: "nodebuffer" }),
);
assert.ok(continuedWordBankGemaraLesson.pages.length >= 1);
assert.equal(continuedWordBankGemaraLesson.pages[0]?.questions.length, 1);
assert.match(
  JSON.stringify(continuedWordBankGemaraLesson.pages[0]?.questions[0] ?? {}),
  /פירוש המילה: מחיצה/u,
);
assert.doesNotMatch(
  continuedWordBankGemaraLesson.pages.flatMap((page) => page.contentBlocks).map((block) => block.text).join("\n"),
  /פירוש המילה: מחיצה/u,
);
assert.match(
  continuedWordBankGemaraLesson.pages.flatMap((page) => page.contentBlocks).map((block) => block.text).join("\n"),
  /הבנת מהלך הסוגיה/u,
);
console.log("Toshba template regression passed.");
