import "reflect-metadata";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { buildModuleArtifactsFromParsedLesson } from "../../src/word-lesson/lessonModuleArtifacts.ts";
import { MODULAR_TALMUD_URL } from "../../src/word-lesson/companionSource.ts";
import { createToshbaTemplateSettings } from "../../src/word-lesson/template-settings/defaults.ts";

const ROOT = path.resolve("output/qa/live/gemara-unit-sections/prepared-lesson-11");
const OUT = path.join(ROOT, "prepared");
const SOURCE = path.resolve("output/qa/live/gemara-unit-sections/lesson-11-source.docx");
const UNIT_NAME = "יחידה 4 - היזק ראייה";
const LESSON_NAME = "השלכת דין אבן גזית במשנה על אמה טרקסין בבית המקדש (חלק א)";
const WORKSHEET_NAME = `11. ${LESSON_NAME} (${UNIT_NAME})`;
const CATEGORY_PATH = `$course$/Imported/גמרא/${UNIT_NAME}/11`;

const companionSource = {
  enabled: true,
  kind: "modularTalmud",
  reference: "בבא בתרא ג ע\"א-ג ע\"ב",
  title: "דף הגמרא",
  url: MODULAR_TALMUD_URL,
};

const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;");

const paragraphHtml = (value) => `<p>${escapeHtml(value)}</p>`;
const tableHtml = (headers, rows) => [
  '<table dir="rtl" style="width:100%;border-collapse:collapse;table-layout:fixed;text-align:right;">',
  "<thead><tr>",
  ...headers.map((header) => `<th style="border:1px solid #94a3b8;padding:0.75rem;vertical-align:top;">${escapeHtml(header)}</th>`),
  "</tr></thead><tbody>",
  ...rows.map((row) => `<tr>${row.map((cell) => `<td style="border:1px solid #94a3b8;padding:0.75rem;vertical-align:top;">${cell ? escapeHtml(cell) : "<p><br></p>"}</td>`).join("")}</tr>`),
  "</tbody></table>",
].join("");

function plainParagraph(text) {
  return {
    text,
    isListItem: false,
    runs: [{
      text,
      style: {
        highlight: null,
        color: null,
        underline: null,
        bold: false,
        shading: null,
        italic: false,
        strike: false,
        rtl: true,
        font: null,
        size: null,
      },
    }],
  };
}

function setPrompt(question, text) {
  question.questionText = text;
  question.raw.promptHtml = paragraphHtml(text);
  question.raw.paragraphs = [plainParagraph(text)];
}

function setContent(block, text) {
  block.text = text;
  block.formattedHtml = paragraphHtml(text);
}

const editorialTooltipPattern = /(?:עד כאן תסריט|טוב ששמת|נשעה מזה|כיוון שבשלב זה|אני נצמד להגדרות)/u;

function removeEditorialTooltips(html) {
  if (!html || !editorialTooltipPattern.test(html)) return html;
  const document = new JSDOM(`<body>${html}</body>`).window.document;
  for (const element of document.querySelectorAll("[data-tooltip], [title]")) {
    const tooltip = `${element.getAttribute("data-tooltip") ?? ""} ${element.getAttribute("title") ?? ""}`;
    if (!editorialTooltipPattern.test(tooltip)) continue;
    element.replaceWith(...element.childNodes);
  }
  return document.body.innerHTML;
}

function replaceQuestionEverywhere(question, pattern, replacement) {
  if (question.questionText) question.questionText = question.questionText.replace(pattern, replacement);
  if (question.raw.promptHtml) question.raw.promptHtml = question.raw.promptHtml.replace(pattern, replacement);
  for (const paragraph of question.raw.paragraphs ?? []) {
    paragraph.text = paragraph.text.replace(pattern, replacement);
    for (const run of paragraph.runs) run.text = run.text.replace(pattern, replacement);
  }
}

function findQuestion(page, matcher) {
  const question = page.questions.find((candidate) => matcher(candidate));
  assert.ok(question, `Missing expected question on source page ${page.pageNumber}`);
  return question;
}

function promoteFilledPromptTableToResponseTemplate(question) {
  assert.ok(question.raw.promptHtml?.includes("<table"), "Expected a filled source table");
  const promptDocument = new JSDOM(`<body>${question.raw.promptHtml}</body>`).window.document;
  const sourceTable = promptDocument.querySelector("table");
  assert.ok(sourceTable, "Expected a table in the question prompt");

  const teacherTable = sourceTable.outerHTML;
  const responseDocument = new JSDOM(`<body>${teacherTable}</body>`).window.document;
  for (const row of Array.from(responseDocument.querySelectorAll("tbody tr")).slice(1)) {
    const cells = Array.from(row.querySelectorAll(":scope > td, :scope > th"));
    cells.slice(1).forEach((cell) => { cell.innerHTML = "<p><br></p>"; });
  }
  sourceTable.remove();
  question.raw.promptHtml = promptDocument.body.innerHTML.trim() || paragraphHtml(question.questionText);
  question.raw.responseTemplateHtml = responseDocument.body.innerHTML.trim();
  question.raw.teacherAnswerHtml = [
    "<p><strong>מפתח תשובות למורה:</strong></p>",
    teacherTable,
  ].join("\n");
}

function studentVisibleCorpus(lesson) {
  return lesson.pages.flatMap((page) => [
    ...page.contentBlocks.flatMap((block) => [block.text, block.formattedHtml ?? ""]),
    ...page.questions.flatMap((question) => [
      question.questionText ?? "",
      question.raw.promptHtml ?? "",
      question.raw.responseTemplateHtml ?? "",
      ...(question.parsed.options ?? []),
      ...(question.parsed.pairs ?? []).flatMap((pair) => [pair.right, pair.left]),
    ]),
  ]).join("\n");
}

fs.mkdirSync(OUT, { recursive: true });
const lesson = await parseLessonDocx(SOURCE);
assert.equal(lesson.pages.length, 9, "The source must resolve to nine pedagogical pages");
assert.equal(lesson.pages.reduce((sum, page) => sum + page.questions.length, 0), 22);

lesson.meta = {
  unitName: UNIT_NAME,
  cluster: null,
  pair: null,
  lessonNumber: "11",
  lessonName: LESSON_NAME,
  lessonType: "גמרא",
  description: "בשיעור ננתח את היחס בין רוחב כותל גזית לגובהו, את דין אמה טרקסין ואת הסבר הגמרא להבדל בין הבית הראשון לבית השני.",
  mishnaReference: "בבא בתרא ג ע\"א-ג ע\"ב",
};

const pageTitles = [
  "פתיחה: אמה טרקסין",
  "הקדמה ללימוד הסוגיה",
  "מבנה הסוגיה",
  "היחס בין רוחב הכותל לגובהו",
  "אמה טרקסין ותשובת הגמרא",
  "אמה טרקסין בבית המקדש השני",
  "כיצד יודעים שבית שני היה גבוה יותר",
  "הבנת דרשת הפסוק",
  "כרטיס יציאה: סיכום ביניים",
];
lesson.pages.forEach((page, index) => {
  page.pageNumber = index + 1;
  page.pageTitle = pageTitles[index];
  for (const block of page.contentBlocks) {
    block.formattedHtml = removeEditorialTooltips(block.formattedHtml);
    if (Array.isArray(block.tooltips)) {
      block.tooltips = block.tooltips.filter((item) => !editorialTooltipPattern.test(item.tooltip ?? ""));
    }
  }
  for (const question of page.questions) {
    question.raw.promptHtml = removeEditorialTooltips(question.raw.promptHtml);
    question.raw.responseTemplateHtml = removeEditorialTooltips(question.raw.responseTemplateHtml);
    if (Array.isArray(question.raw.tooltips)) {
      question.raw.tooltips = question.raw.tooltips.filter((item) => !editorialTooltipPattern.test(item.tooltip ?? ""));
    }
  }
});

// Page 1: no playable video URL exists in the source, so present the supplied script honestly.
setContent(lesson.pages[0].contentBlocks[1], "תלמידים יקרים, לפני שנתחיל בשיעור קראו את תסריט הפתיחה שלפניכם:");
setContent(lesson.pages[0].contentBlocks[5], "ההיכל הוא החלל המרכזי של הבניין שאליו הגיעו דרך האולם. בהיכל ניצבו כלי הקודש המרכזיים: מנורת הזהב, שולחן לחם הפנים ומזבח הקטורת. ההיכל נקרא גם \"הקודש\".");
setContent(lesson.pages[0].contentBlocks[8], "לפני בניית בית המקדש הראשון, כאשר העבודה הייתה במשכן, פרוכת מבד הפרידה בין הקודש לקודש הקודשים. הפרוכת הייתה תלויה על ארבעה עמודים.");
setPrompt(
  lesson.pages[0].questions[0],
  "לאחר שקראתם את תסריט הפתיחה, ענו על שתי השאלות: מה הקשר בין הנושא שלמדנו בשיעור הקודם לבין קיר אמה טרקסין שהיה בבית המקדש הראשון? מדוע בבית המקדש השני לא בנו קיר אמה טרקסין?",
);
lesson.pages[0].questions[0].raw.teacherAnswerHtml = paragraphHtml(
  "תשובה לדוגמה: בשיעור הקודם נלמדו מידותיו של כותל גזית; אמה טרקסין היה כותל גזית שהפריד בין הקודש לקודש הקודשים. בבית המקדש השני לא בנו אותו משום שהבית היה גבוה יותר, ורוחב של אמה לא הספיק ליציבות הכותל בגובה זה.",
);

// Page 2: preserve the visual source and give the student a usable response table.
setContent(lesson.pages[1].contentBlocks[3], "על פי הסוגיה שלמדנו בשיעור הקודם, אבני גזית הן:");
const sourceMatching = lesson.pages[1].questions[0];
setPrompt(sourceMatching, "התאימו בין כל סוג כותל לבין המקור שממנו הוא נלמד בגמרא. היעזרו בתרשים המצורף.");
sourceMatching.raw.responseTemplateHtml = tableHtml(
  ["סוג הכותל", "המקור שממנו הוא נלמד"],
  ["כותל לבנים", "כותל גזית", "כותל גויל", "כותל כפיסין"].map((wall) => [wall, ""]),
);
sourceMatching.raw.teacherAnswerHtml = tableHtml(
  ["סוג הכותל", "המקור שממנו הוא נלמד"],
  [
    ["כותל גזית", "נלמד מפסוק מפורש בספר מלכים"],
    ["כותל גויל", "גמרא גמירי לה - נלמד במסורת"],
    ["כותל כפיסין", "מוכח ממציאות הבנייה בימי הגמרא"],
    ["כותל לבנים", "מוכח ממציאות הבנייה בימי הגמרא"],
  ],
);

// Page 3: answers from the authored table belong in teacher feedback, not in the student editor.
promoteFilledPromptTableToResponseTemplate(lesson.pages[2].questions[0]);

// Page 4: remove production placeholders and turn the unfinished visual choice into a valid text choice.
setContent(lesson.pages[3].contentBlocks[8], "עברו לדף הגמרא המשולב בדף העבודה, פתחו את דף ה ע\"א ועיינו במשנה.");
setContent(lesson.pages[3].contentBlocks[9], "כעת עברו להבנת השאלה. למדו את החלק הראשון של שאלת הגמרא, על פי החלוקה בטבלה שבתחילת הסעיף, וענו על השאלות הבאות. היעזרו ברש\"י ד\"ה כל ד' אמות.");
setContent(lesson.pages[3].contentBlocks[10], "בעקבות החיבור בין ההלכות בשתי המשניות הבינה הגמרא שצריך להיות יחס קבוע בין רוחב כותל הגזית לבין גובהו, כדי שהכותל לא ייפול.");
const wallChoice = lesson.pages[3].questions[1];
wallChoice.questionType = "חד ברירה";
setPrompt(wallChoice, "על פי המשניות בדף ב ע\"א ובדף ה ע\"א, איזה תיאור מתאים לכותל הגזית שיש לבנות?");
wallChoice.parsed.options = [
  "רוחב 5 טפחים וגובה 4 אמות",
  "רוחב 4 אמות וגובה 5 טפחים",
  "רוחב 5 טפחים וגובה 4 טפחים",
  "רוחב 5 אמות וגובה 4 אמות",
];
wallChoice.parsed.correctOptionIndexes = [0];
delete wallChoice.raw.optionMetadata;
const wallImage = wallChoice.raw.embeddedImages?.[0];
if (wallImage) {
  wallChoice.raw.teacherAnswerHtml = [
    "<p><strong>התשובה הנכונה: רוחב 5 טפחים וגובה 4 אמות.</strong></p>",
    `<p><img src="data:${wallImage.mimeType};base64,${wallImage.base64}" alt="תרשים הכותל הנכון" style="display:block;max-width:100%;height:auto;margin:12px auto;"></p>`,
  ].join("\n");
  wallChoice.raw.embeddedImages = [];
}
replaceQuestionEverywhere(lesson.pages[3].questions[2], /הההלכה/gu, "ההלכה");
const lawWordParagraph = lesson.pages[3].questions[2].raw.paragraphs?.find(
  (paragraph) => paragraph.runs.some((run) => run.text === "הה")
    && paragraph.runs.some((run) => run.text === "הלכה"),
);
if (lawWordParagraph) {
  const duplicatedPrefix = lawWordParagraph.runs.find((run) => run.text === "הה");
  if (duplicatedPrefix) duplicatedPrefix.text = "ה";
  lawWordParagraph.text = lawWordParagraph.runs.map((run) => run.text).join("");
}

// Page 5: use the supplied script terminology and direct student wording.
setContent(lesson.pages[4].contentBlocks[1], "בחלק ב של השאלה הגמרא מזכירה את המושג אמה טרקסין. פגשנו מושג זה כבר בתסריט הפתיחה; חזרו אליו במידת הצורך.");
setContent(lesson.pages[4].contentBlocks[4], "למדו את תשובת הגמרא וענו על השאלה הבאה. היעזרו ברש\"י ד\"ה דאיכא טפח.");

// Page 6: provide clear, editable answer fields and keep the key hidden from students.
setContent(lesson.pages[5].contentBlocks[0], "ה. מדוע בבית המקדש השני לא הייתה אמה טרקסין");
const gemaraCopy = lesson.pages[5].questions[0];
setPrompt(gemaraCopy, "העתיקו את שאלת הגמרא ואת תשובתה.");
gemaraCopy.raw.responseTemplateHtml = tableHtml(
  ["חלק", "העתקה מן הגמרא"],
  [["שאלת הגמרא", ""], ["תשובת הגמרא", ""]],
);
gemaraCopy.raw.teacherAnswerHtml = tableHtml(
  ["חלק", "מפתח למורה"],
  [
    ["שאלת הגמרא", "ובמקדש שני מ\"ט לא עבוד אמה טרקסין"],
    ["תשובת הגמרא", "כי קאי בתלתין קאי, טפי לא קאי"],
  ],
);
setPrompt(
  lesson.pages[5].questions[1],
  "תרגמו את שאלת הגמרא במילים שלכם. רמז: השאלה דומה לשאלה השנייה ששאלנו בתחילת השיעור. ראשי התיבות מ\"ט פירושם 'מאי טעמא'.",
);
lesson.pages[5].questions[1].raw.teacherAnswerHtml = paragraphHtml(
  "תשובה לדוגמה: מדוע בבית המקדש השני לא בנו קיר אמה טרקסין?",
);

// Page 7: normalize names and explanatory matching labels.
setContent(lesson.pages[6].contentBlocks[3], "תשובת הגמרא בשלב הקודם התבססה על כך שבית המקדש השני היה גבוה יותר מבית המקדש הראשון. מניין הגמרא יודעת זאת?");
setContent(lesson.pages[6].contentBlocks[4], "זאת בדיוק שאלת הגמרא: \"ומנלן דהוה גבוה טפי?\" כלומר, מניין לנו שבית המקדש השני היה גבוה יותר מבית המקדש הראשון?");
lesson.pages[6].questions[1].parsed.pairs = [
  { right: "אמוראי ארץ ישראל", left: "רבי יוחנן ורבי אלעזר" },
  { right: "אמוראי בבל", left: "רב ושמואל" },
];
lesson.pages[6].questions[2].parsed.pairs = [
  { right: "חד אמר... וחד אמר...", left: "אין ודאות מי מן החכמים אמר כל אחד מן הפירושים" },
  { right: "ואמרי לה", left: "יש גרסה אחרת לזהות החכמים שאמרו את הדברים" },
];
lesson.pages[6].questions[3].parsed.options = lesson.pages[6].questions[3].parsed.options.map((option) => option.replace(/פרשו/gu, "פירשו"));

// Page 8: separate the deepening heading and provide a structured response table.
setContent(lesson.pages[7].contentBlocks[5], "על פי רש\"י אצלנו, בד\"ה בבנין, גובה בית המקדש השני היה 100 אמה, כמעט 50 מטר. לעומת זאת, בעל תוספות יום טוב על המשנה במסכת יומא סבור שרש\"י התכוון לגובה של 40 אמה. לשני הפירושים יש ביסוס במסכת מידות, המפרטת את מידות בית המקדש השני.");
const middotQuestion = lesson.pages[7].questions[3];
middotQuestion.sourceLink = "https://www.sefaria.org.il/Mishnah_Middot.4.6?lang=he";
setPrompt(middotQuestion, "עיינו בפרק ד משנה ו במסכת מידות, והעתיקו משפט שממנו משתמע שגובה ההיכל היה 100 אמה ומשפט שממנו משתמע שגובהו היה 40 אמה.");
middotQuestion.raw.responseTemplateHtml = tableHtml(
  ["המידה", "המשפט מן המשנה"],
  [["גובה של 100 אמה", ""], ["גובה של 40 אמה", ""]],
);
middotQuestion.raw.teacherAnswerHtml = tableHtml(
  ["המידה", "מפתח למורה"],
  [["גובה של 100 אמה", "עַל רוּם מֵאָה"], ["גובה של 40 אמה", "וְגָבְהוֹ אַרְבָּעִים אַמָּה"]],
);

// Structural and student-safety checks before rendering.
for (const page of lesson.pages) {
  page.questions.forEach((question, index) => { question.questionNumber = index + 1; });
  for (const question of page.questions) {
    assert.ok(question.questionText?.trim(), `Empty question on page ${page.pageNumber}`);
    if (/ברירה/u.test(question.questionType ?? "")) {
      assert.ok((question.parsed.options?.length ?? 0) >= 2, `Choice without options on page ${page.pageNumber}`);
      assert.ok((question.parsed.correctOptionIndexes?.length ?? 0) >= 1, `Choice without answer on page ${page.pageNumber}`);
      assert.ok(question.parsed.correctOptionIndexes.every((index) => index >= 0 && index < question.parsed.options.length));
    }
    if (/התאמה|נכון\s+או\s+לא\s+נכון/u.test(question.questionType ?? "")) {
      assert.ok((question.parsed.pairs?.length ?? 0) >= 2, `Matching without pairs on page ${page.pageNumber}`);
    }
    if (/השלמה/u.test(question.questionType ?? "")) {
      assert.ok((question.parsed.missingWords?.length ?? 0) >= 1, `Gapfill without answers on page ${page.pageNumber}`);
    }
  }
}

const visibleCorpus = studentVisibleCorpus(lesson);
assert.doesNotMatch(
  visibleCorpus,
  /(?:צריך\s+ליצור|למחוק|מסתמא|הערת\s+(?:בקרה|עריכה|הפקה)|ניתוח\s+מבנה\s+7\s+השלבים|הוראה\s+למתכנת|עד כאן תסריט|טוב ששמת|נשעה מזה|כיוון שבשלב זה|אני נצמד להגדרות)/u,
);
assert.doesNotMatch(lesson.pages[2].questions[0].raw.responseTemplateHtml, /(?:למימרא|ובמקדש|ומנלן|דכתיב|וניעבדו|וליעביד)/u);
assert.match(lesson.pages[2].questions[0].raw.teacherAnswerHtml, /למימרא/u);
assert.equal(lesson.pages[3].questions[1].questionType, "חד ברירה");
assert.deepEqual(lesson.pages[3].questions[1].parsed.correctOptionIndexes, [0]);
assert.match(lesson.pages[6].questions[0].raw.teacherAnswerHtml, /רב/u);

const templateSettings = createToshbaTemplateSettings();
templateSettings.gradingPolicy = "equal-all-questions";
const artifacts = buildModuleArtifactsFromParsedLesson(lesson, {
  categoryPath: CATEGORY_PATH,
  designProfile: "toshba",
  templateSettings,
  includePageDescriptionQuestions: false,
  contentPlacementMode: "sourcePages",
  resolveRemoteUrls: false,
  companionSource,
});

const contentPages = artifacts.splitPageEmbeds.map((page) => ({
  pageNumber: page.pageNumber,
  contentName: pageTitles[page.pageNumber - 1] ?? `עמוד ${page.pageNumber}`,
  contentHtml: page.contentHtml,
}));
const moduleDocument = new JSDOM(artifacts.moduleXml, { contentType: "text/xml" }).window.document;
const renderedQuestions = Array.from(moduleDocument.querySelectorAll("question:not([type='category'])"));
assert.equal(renderedQuestions.length, 22);
assert.ok(
  renderedQuestions.every((question) => Number(question.querySelector("defaultgrade")?.textContent) === 1),
  "Every question must receive the same non-zero grade",
);
assert.equal(contentPages.length, 9);
assert.ok(contentPages.every((page) => page.contentHtml.includes('data-word-companion-source="modular-talmud"')));
assert.ok(contentPages.every((page) => page.contentHtml.includes("<iframe")));
assert.ok(contentPages.every((page) => !/<script\b/iu.test(page.contentHtml)));
assert.doesNotMatch(artifacts.moduleXml, /<script\b/iu);

const renderArtifact = {
  moduleXml: artifacts.moduleXml,
  previewPages: artifacts.pageEmbeds,
  contentPages,
  companionSource,
};
const report = [{
  lessonNumber: 11,
  name: WORKSHEET_NAME,
  sourceId: "1WTDf7PxDfSvt7xo50rUtPqWjJZy4oEbY0vQG4CGAn_g",
  sourcePages: lesson.pages.length,
  parsedQuestions: lesson.pages.reduce((sum, page) => sum + page.questions.length, 0),
  renderedQuestions: renderedQuestions.length,
  previewPages: artifacts.pageEmbeds.length,
  contentPages: contentPages.length,
  targetSection: 4,
  targetSectionId: 216138,
  companionSource,
  questionTypes: Object.fromEntries(
    [...new Set(renderedQuestions.map((question) => question.getAttribute("type")))].map((type) => [
      type,
      renderedQuestions.filter((question) => question.getAttribute("type") === type).length,
    ]),
  ),
}];

fs.writeFileSync(path.join(OUT, "lesson-11.parsed.json"), JSON.stringify(lesson, null, 2));
fs.writeFileSync(path.join(OUT, "lesson-11.render.json"), JSON.stringify(renderArtifact, null, 2));
fs.writeFileSync(path.join(OUT, "lesson-11.content.json"), JSON.stringify(contentPages, null, 2));
fs.writeFileSync(path.join(OUT, "lesson-11.module.xml"), artifacts.moduleXml);
fs.writeFileSync(path.join(OUT, "preparation-report.json"), JSON.stringify(report, null, 2));
for (const preview of artifacts.pageEmbeds) {
  fs.writeFileSync(path.join(OUT, `lesson-11-preview-${preview.pageNumber}.html`), preview.html);
}

console.log(JSON.stringify(report[0], null, 2));
