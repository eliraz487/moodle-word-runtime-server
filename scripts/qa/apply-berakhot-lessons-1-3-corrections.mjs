import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const APPLY_LIVE = String(process.env.BERAKHOT_APPLY_LIVE ?? "false").toLowerCase() === "true";
const ROOT = path.resolve(
  process.env.BERAKHOT_CORRECTIONS_OUTPUT_DIR
    ?? "output/qa/live/berakhot-lessons-1-3-corrections-2026-08-31",
);
const SOURCE_DIR = path.join(ROOT, "source-docx");
const OUTPUT_DIR = path.join(ROOT, APPLY_LIVE ? "live-apply" : "dry-run");
const ORIGIN = "https://artzi.lms.education.gov.il";

const LESSONS = [
  {
    number: 1,
    cmid: 1843923,
    examinerDescription: "בשיעור זה נפתח את לימוד המשניות בנושא ברכות ונלמד על משמעות הברכה, סוגי הברכות וברכות פירות האילן, פירות הארץ והירקות.",
  },
  {
    number: 2,
    cmid: 1843919,
    examinerDescription: "בשיעור שעבר למדנו את הברכות על גידולי קרקע, בשיעור זה נלמד מה קורה כאשר מישהו החליף בין ברכות פרי העץ ופרי האדמה - האם יצא ידי חובה בכל אחד מהמקרים? וכן נלמד על משמעות ברכת שהכול.",
  },
  {
    number: 3,
    cmid: 1843920,
    examinerDescription: "בשיעור שעבר התחלנו ללמוד על ברכת 'שהכול נהיה בדברו'. היום נרחיב ונלמד על סוגי המאכלים שברכתם שהכול: מאכלים שאינם גדלים מן האדמה (חלב, ביצים וכו') ומאכלים שאיכותם פחותה (חומץ ונובלות).",
  },
];

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function clean(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function boldTermHtml(text, term) {
  const escapedText = escapeHtml(text);
  const escapedTerm = escapeHtml(term);
  return `<p>${escapedText.replace(escapedTerm, `<strong>${escapedTerm}</strong>`)}</p>`;
}

function emptyRaw(overrides = {}) {
  return {
    cellsText: [],
    tableIndex: -1,
    rowIndex: -1,
    paragraphs: [],
    promptHtml: null,
    responseTemplateHtml: null,
    teacherAnswerHtml: null,
    embeddedImages: [],
    ...overrides,
  };
}

function rawParagraph(text, { bold = false } = {}) {
  return {
    text,
    isListItem: false,
    runs: [{
      text,
      style: {
        bold,
        color: null,
        font: null,
        highlight: null,
        italic: false,
        rtl: true,
        shading: null,
        size: null,
        strike: false,
        underline: null,
      },
    }],
  };
}

function setQuestionPromptText(question, text) {
  question.questionText = text;
  question.raw.promptHtml = `<p>${escapeHtml(text)}</p>`;
}

function prependQuestionInstruction(question, instruction) {
  if (!String(question.questionText ?? "").startsWith(instruction)) {
    question.questionText = `${instruction}\n${question.questionText ?? ""}`.trim();
  }
  const paragraphs = question.raw.paragraphs ?? [];
  if (clean(paragraphs[0]?.text) !== clean(instruction)) {
    question.raw.paragraphs = [rawParagraph(instruction, { bold: true }), ...paragraphs];
  }
}

function openQuestion(text, responseTemplateHtml = null) {
  return {
    questionNumber: 1,
    questionType: "שאלה פתוחה",
    sourceLink: null,
    questionText: text,
    parsed: {},
    raw: emptyRaw({ responseTemplateHtml }),
  };
}

function contentBlock(kind, presentation, text, overrides = {}) {
  return { kind, presentation, text, ...overrides };
}

function pageByNumber(lesson, pageNumber) {
  const page = lesson.pages.find((candidate) => candidate.pageNumber === pageNumber);
  if (!page) throw new Error(`Missing page ${pageNumber}.`);
  return page;
}

function isQamdtMarker(question) {
  return question?.questionType === "MOE Marker"
    || question?.questionType === "סימון מילים";
}

function addTooltip(block, text, tooltip) {
  block.tooltips = [...(block.tooltips ?? []), { text, tooltip }];
}

function resequencePages(lesson) {
  lesson.pages.forEach((page, pageIndex) => {
    page.pageNumber = pageIndex + 1;
    page.questions.forEach((question, questionIndex) => {
      question.questionNumber = questionIndex + 1;
    });
  });
}

function applyLesson1Corrections(input) {
  const lesson = structuredClone(input);
  lesson.meta.lessonName = clean(lesson.meta.lessonName).replace(/\s*(?:אחרי\s+)?תיקונים\s*$/u, "");

  const page1 = pageByNumber(lesson, 1);
  page1.contentBlocks = page1.contentBlocks.filter(
    (block) => !/^\[?תמונה\]?\s*[:：]\s*קישור$/u.test(clean(block.text)),
  );
  const openingSurvey = page1.questions.find((question) => question.questionType === "סקר");
  if (openingSurvey) {
    setQuestionPromptText(
      openingSurvey,
      "בסרטון הוצגו 2 עמדות: ריבוי ברכות או ברכה אחת כללית. עם איזו עמדה אתם מסכימים?",
    );
  }

  const page2 = pageByNumber(lesson, 2);
  for (const block of page2.contentBlocks) {
    if (/מהי\s+מעילה/u.test(block.text)) {
      block.formattedHtml = boldTermHtml(block.text, "מהי מעילה");
    }
  }

  const page3 = pageByNumber(lesson, 3);
  const transition = page3.contentBlocks.find((block) =>
    /נעבור\s+ללמוד\s+את\s+המשנה/u.test(block.text),
  );
  if (transition) transition.presentation = "pageSummary";

  const page5 = pageByNumber(lesson, 5);
  let currentSection = null;
  for (const block of page5.contentBlocks) {
    if (block.presentation === "sectionTitle") {
      currentSection = block.text;
      continue;
    }
    if (currentSection && block.presentation === "pageBody") {
      if (/עיינו\s+בפירוש/u.test(block.text)) {
        block.presentation = "mishnaCommentary";
      } else if (!/מהם|מדובר|במציעתא|בסיפא/u.test(block.text)) {
        block.presentation = "mishnaSource";
      }
    }
  }
  const shortAnswerTemplate = '<p style="min-height:48px;border-bottom:1px solid #94a3b8;margin:12px 0;"></p>';
  for (const question of page5.questions.filter((candidate) => candidate.questionType === "שאלה פתוחה").slice(0, 2)) {
    question.raw.responseTemplateHtml = shortAnswerTemplate;
  }

  const page7 = pageByNumber(lesson, 7);
  const titleBlock = page7.contentBlocks.find((block) => block.presentation === "segmentTitle");
  if (titleBlock) {
    addTooltip(titleBlock, "הראי\"ה קוק", "הרב אברהם יצחק הכהן קוק");
  }
  const diagramBlock = page7.contentBlocks.find((block) => (block.embeddedImages?.length ?? 0) > 0);
  if (diagramBlock) {
    diagramBlock.text = "";
    diagramBlock.formattedHtml = undefined;
  }
  const fillQuestion = page7.questions.find((question) => /תרמילון/u.test(question.questionType ?? ""));
  if (fillQuestion && !/^התבוננו\s+בתרשים/u.test(clean(fillQuestion.questionText))) {
    prependQuestionInstruction(
      fillQuestion,
      "התבוננו בתרשים שבצד ימין והשלימו את הקטע בעזרת התרמילון.",
    );
  }
  const halachaBlock = page7.contentBlocks.find((block) => /הלכה\s+למעשה/u.test(block.text));
  if (halachaBlock) {
    halachaBlock.formattedHtml = boldTermHtml(halachaBlock.text, "הלכה למעשה");
  }

  const gatherPage = pageByNumber(lesson, 8);
  const gatherTexts = gatherPage.contentBlocks
    .filter((block) => block.presentation === "gather")
    .map((block) => clean(block.text))
    .filter(Boolean);
  gatherPage.pageTitle = "אסיף";
  gatherPage.contentBlocks = [
    contentBlock("body", "gather", gatherTexts[0] ?? ""),
  ];
  gatherPage.questions = [
    openQuestion(gatherTexts[1] ?? "נסחו תשובה מנומקת על פי המקורות שנלמדו בשיעור."),
  ];

  const examPage = pageByNumber(lesson, 9);
  examPage.pageTitle = "שאלת בגרות לתרגול";
  examPage.contentBlocks = [
    contentBlock("instructions", "practiceExam", "", { renderWhenEmpty: true }),
    contentBlock(
      "body",
      "summary",
      "בשיעור זה פתחנו את לימוד המשניות בנושא ברכות ולמדנו על ברכות הארץ וברכות האילן. בשיעור הבא נעמיק בברכות אלו ונכיר את ברכת 'שהכל נהיה בדברו'.",
    ),
  ];

  resequencePages(lesson);
  return lesson;
}

function applyLesson2Corrections(input) {
  const lesson = structuredClone(input);
  lesson.meta.lessonName = clean(lesson.meta.lessonName).replace(/\s*(?:אחרי\s+)?תיקונים\s*$/u, "");

  const page1 = pageByNumber(lesson, 1);
  const videoUrlBlock = page1.contentBlocks.find((block) => /^https?:\/\//u.test(clean(block.text)));
  if (videoUrlBlock) {
    videoUrlBlock.presentation = "video";
    videoUrlBlock.text = "https://youtu.be/i14Y7AQE790";
    videoUrlBlock.formattedHtml = undefined;
  }

  const page2 = pageByNumber(lesson, 2);
  const qamdt = page2.questions.find(isQamdtMarker);
  if (qamdt && !/כאמד/u.test(qamdt.questionText ?? "")) {
    prependQuestionInstruction(qamdt, "כאמד״ט (כותרת, אומר, מקרה, דין, טעם)");
  }

  const page3 = pageByNumber(lesson, 3);
  const trueFalse = page3.questions.find((question) => /נכון/u.test(question.questionType ?? ""));
  if (trueFalse?.parsed.pairs?.length === 3) {
    const letters = ["א.", "ב.", "ג."];
    trueFalse.parsed.pairs = trueFalse.parsed.pairs.map((pair, index) => ({
      ...pair,
      right: `${letters[index]} ${pair.right}`,
    }));
  }

  const page4 = pageByNumber(lesson, 4);
  const gather = page4.contentBlocks.find((block) => block.presentation === "gather");
  if (gather) gather.renderWhenEmpty = true;

  resequencePages(lesson);
  return lesson;
}

function applyLesson3Corrections(input) {
  const lesson = structuredClone(input);
  lesson.meta.lessonName = clean(lesson.meta.lessonName).replace(/\s*(?:אחרי\s+)?תיקונים\s*$/u, "");

  const page1 = pageByNumber(lesson, 1);
  const sourceQuestion = page1.questions[0];
  if (sourceQuestion?.sourceLink) {
    const url = sourceQuestion.sourceLink;
    sourceQuestion.raw.promptHtml = [
      '<p dir="rtl">היזכרו או ',
      `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">בדקו באינטרנט</a> `,
      "מהם ראשי התיבות של סדר הברכות וכתבו אותם:</p>",
      "<p>מ=</p><p>ג=</p><p>ע=</p><p>א=</p><p>ש=</p>",
    ].join("");
  }

  const page2 = pageByNumber(lesson, 2);
  const qamdt = page2.questions.find(isQamdtMarker);
  if (qamdt && !/כאמד/u.test(qamdt.questionText ?? "")) {
    prependQuestionInstruction(qamdt, "כאמד״ט (כותרת, אומר, מקרה, דין, טעם)");
  }
  const sharedChoice = page2.questions.find((question) => /מה\s+המשותף/u.test(question.questionText ?? ""));
  if (sharedChoice) sharedChoice.parsed.correctOptionIndexes = [1];

  const analysisPage = pageByNumber(lesson, 3);
  analysisPage.contentBlocks = analysisPage.contentBlocks.filter(
    (block) => block.presentation !== "video",
  );
  for (const block of analysisPage.contentBlocks) {
    if (/רבי\s+יהודה\s+אומר/u.test(block.text)) block.presentation = "mishnaSource";
    if (/הרב\s+יום\s+טוב\s+ליפמן/u.test(block.text)) {
      block.formattedHtml = boldTermHtml(block.text, "הרב יום טוב ליפמן הלר הלוי");
      addTooltip(
        block,
        "הרב יום טוב ליפמן הלר הלוי",
        "רבי יום טוב ליפמן הלר, בעל פירוש תוספות יום טוב למשנה",
      );
    }
  }
  const matching = analysisPage.questions.find((question) => question.questionType === "התאמה");
  const diagramImages = matching?.raw.embeddedImages ?? [];
  if (matching) {
    matching.raw.embeddedImages = [];
    matching.questionText = clean(matching.questionText)
      .replace(/\s*תמונה\s*הביטו\s+בתרשים\s+המסכם\s+את\s+המחלוקת\s+בין\s+רבי\s+יהודה\s+לתנא\s+קמא,?\s*$/u, "");
  }
  if (diagramImages.length > 0) {
    const insertAt = Math.max(
      0,
      analysisPage.contentBlocks.findIndex((block) => block.presentation === "sectionTitle"),
    );
    analysisPage.contentBlocks.splice(
      insertAt,
      0,
      contentBlock("body", "pageBody", "", { embeddedImages: diagramImages }),
    );
  }

  const halachaStart = analysisPage.contentBlocks.findIndex(
    (block) => block.presentation === "sectionTitle" && /^הלכה$/u.test(clean(block.text)),
  );
  const halachaBlocks = halachaStart >= 0
    ? analysisPage.contentBlocks.splice(halachaStart)
    : [];
  const halachaQuestionIndex = analysisPage.questions.findIndex((question) =>
    /לפי\s+דברי\s+הטור/u.test(question.questionText ?? ""),
  );
  const halachaQuestions = halachaQuestionIndex >= 0
    ? analysisPage.questions.splice(halachaQuestionIndex, 1)
    : [];
  const halachaPage = {
    pageNumber: 4,
    pageTitle: "הלכה",
    contentBlocks: [
      contentBlock("title", "segmentTitle", "הלכה"),
      ...halachaBlocks.filter((block) => !(block.presentation === "sectionTitle" && /^הלכה$/u.test(clean(block.text)))),
    ],
    questions: halachaQuestions,
  };
  lesson.pages.splice(3, 0, halachaPage);

  const gatherPage = lesson.pages[4];
  const closingBody = gatherPage.contentBlocks.find((block) =>
    block.presentation === "pageBody" && /ברכת\s+["״']?שהכול/u.test(block.text),
  );
  if (closingBody) closingBody.presentation = "pageSummary";

  const examPage = lesson.pages[5];
  examPage.pageTitle = "שאלת בגרות לתרגול";

  resequencePages(lesson);
  return lesson;
}

function applyCorrections(lessonNumber, parsedLesson) {
  if (lessonNumber === 1) return applyLesson1Corrections(parsedLesson);
  if (lessonNumber === 2) return applyLesson2Corrections(parsedLesson);
  if (lessonNumber === 3) return applyLesson3Corrections(parsedLesson);
  throw new Error(`Unsupported lesson ${lessonNumber}.`);
}

async function apiPost(pathname, payload, label) {
  const response = await fetch(`${API_BASE}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(900_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${label} failed (${response.status}): ${text}`);
  return text.trim() ? JSON.parse(text) : null;
}

function parseSplitScreenXml(xml) {
  if (!String(xml ?? "").trim()) return [];
  const documentValue = new JSDOM(xml, { contentType: "text/xml" }).window.document;
  if (documentValue.querySelector("parsererror")) throw new Error("Invalid split-screen XML.");
  return Array.from(documentValue.querySelectorAll("page"))
    .map((pageNode) => ({
      pageNumber: Number(pageNode.getAttribute("pageNumber")),
      html: Array.from(pageNode.querySelectorAll("item html"))
        .map((node) => node.textContent ?? "")
        .join("\n")
        .trim(),
    }))
    .filter((page) => Number.isInteger(page.pageNumber) && page.pageNumber >= 1 && page.html)
    .sort((left, right) => left.pageNumber - right.pageNumber);
}

function moduleQuestionPageNumbers(moduleXml) {
  return new Set(
    Array.from(String(moduleXml ?? "").matchAll(/<name>\s*<text>([\s\S]*?)<\/text>\s*<\/name>/giu))
      .map((match) => clean(match[1]).match(/עמוד\s+(\d+)/u)?.[1])
      .map(Number)
      .filter((value) => Number.isInteger(value) && value >= 1),
  );
}

function buildContentPages(splitXml, moduleXml) {
  const allowed = [...moduleQuestionPageNumbers(moduleXml)].sort((left, right) => left - right);
  const pages = new Map();
  for (const page of parseSplitScreenXml(splitXml)) {
    const targetPage = allowed.includes(page.pageNumber)
      ? page.pageNumber
      : allowed.find((candidate) => candidate >= page.pageNumber) ?? allowed.at(-1) ?? page.pageNumber;
    const chunks = pages.get(targetPage) ?? [];
    chunks.push(page.html);
    pages.set(targetPage, chunks);
  }
  return [...pages.entries()]
    .sort(([left], [right]) => left - right)
    .map(([pageNumber, chunks]) => ({
      pageNumber,
      contentName: `עמוד ${pageNumber}`,
      contentHtml: chunks.join("\n").trim(),
    }));
}

function countModuleQuestions(moduleXml) {
  return (String(moduleXml ?? "").match(/<question type="(?!category)[^"]+">/gu) ?? []).length;
}

function assertCorrectionCoverage(number, lesson, render, contentPages) {
  const allText = lesson.pages.flatMap((page) => [
    ...page.contentBlocks.map((block) => block.text),
    ...page.questions.map((question) => question.questionText),
  ]).join("\n");
  if (/\[תמונה\]\s*:\s*קישור/u.test(allText)) throw new Error(`Lesson ${number}: image placeholder remained.`);
  if (/\[\s*שאל(?:ה|ת)\s+(?:פתוחה|בגרות)\s*\]/u.test(render.moduleXml)) {
    throw new Error(`Lesson ${number}: a question-type marker leaked into rendered HTML.`);
  }
  if (lesson.pages.length !== ({ 1: 9, 2: 5, 3: 6 })[number]) {
    throw new Error(`Lesson ${number}: unexpected page count ${lesson.pages.length}.`);
  }
  const expectedSplitContentCount = lesson.pages.filter(
    (page) =>
      page.questions.length > 0 &&
      !page.contentBlocks.some((block) => block.presentation === "practiceExam"),
  ).length;
  if (contentPages.length !== expectedSplitContentCount) {
    throw new Error(`Lesson ${number}: content/question page coverage mismatch.`);
  }
  const examPage = lesson.pages.find((page) =>
    page.contentBlocks.some((block) => block.presentation === "practiceExam"),
  );
  if (examPage && contentPages.some((page) => page.pageNumber === examPage.pageNumber)) {
    throw new Error(`Lesson ${number}: practice exam must not use split-screen content.`);
  }
  if (number === 1) {
    if (!allText.includes("בסרטון הוצגו 2 עמדות")) throw new Error("Lesson 1 survey wording was not applied.");
    if (!render.moduleXml.includes("בסרטון הוצגו 2 עמדות")) throw new Error("Lesson 1 survey HTML was not applied.");
    if (!render.moduleXml.includes("התבוננו בתרשים שבצד ימין")) throw new Error("Lesson 1 diagram instruction HTML was not applied.");
    if (!lesson.pages[7].questions.length) throw new Error("Lesson 1 gather question is missing.");
    if (!allText.includes("בשיעור זה פתחנו את לימוד המשניות")) throw new Error("Lesson 1 final summary is missing.");
  }
  if (number === 2) {
    if (!allText.includes("https://youtu.be/i14Y7AQE790")) throw new Error("Lesson 2 video URL is missing.");
    if (!render.moduleXml.includes("כאמד״ט (כותרת, אומר, מקרה, דין, טעם)")) throw new Error("Lesson 2 QAMDT heading is missing from HTML.");
    if (!render.moduleXml.includes("נסו שוב")) throw new Error("Lesson 2 retry feedback is missing.");
  }
  if (number === 3) {
    if (lesson.pages.some((page) => page.contentBlocks.some((block) => block.presentation === "video"))) {
      throw new Error("Lesson 3 obsolete video remained.");
    }
    if (lesson.pages[3]?.pageTitle !== "הלכה") throw new Error("Lesson 3 Halacha page is missing.");
    if (!render.moduleXml.includes("כאמד״ט (כותרת, אומר, מקרה, דין, טעם)")) throw new Error("Lesson 3 QAMDT heading is missing from HTML.");
    const trueFalse = lesson.pages.flatMap((page) => page.questions).find((question) => /נכון/u.test(question.questionType ?? ""));
    if (trueFalse?.parsed.pairs?.length !== 8) throw new Error("Lesson 3 must contain eight true/false statements.");
  }
  if (countModuleQuestions(render.moduleXml) === 0) throw new Error(`Lesson ${number}: no rendered questions.`);
}

function examinerInstructions(lesson, definition) {
  return {
    cluster: lesson.meta.cluster,
    description: definition.examinerDescription,
    lessonType: lesson.meta.lessonType,
    mishnaReference: lesson.meta.mishnaReference,
    numbering: String(definition.number),
    pair: lesson.meta.pair,
    unitName: lesson.meta.unitName,
    workTitle: "ברכות",
  };
}

async function main() {
  ensureDir(OUTPUT_DIR);
  const report = { applyLive: APPLY_LIVE, startedAt: new Date().toISOString(), results: [] };

  for (const definition of LESSONS) {
    const sourcePath = path.join(SOURCE_DIR, `lesson-${definition.number}.docx`);
    const parsed = await parseLessonDocx(fs.readFileSync(sourcePath));
    const corrected = applyCorrections(definition.number, parsed);
    writeJson(path.join(OUTPUT_DIR, `corrected-lesson-${definition.number}.json`), corrected);

    const render = await apiPost(
      "/render/parsed-lesson",
      {
        category: `ברכות/שיעור ${definition.number}`,
        designProfile: "toshba",
        parsedLesson: corrected,
        resolveRemoteUrls: false,
        splitOptions: { includeAreaOne: true, pageStartIndex: 1 },
      },
      `render lesson ${definition.number}`,
    );
    const contentPages = buildContentPages(render.splitXml, render.moduleXml);
    writeJson(path.join(OUTPUT_DIR, `render-lesson-${definition.number}.json`), render);
    writeJson(path.join(OUTPUT_DIR, `content-pages-lesson-${definition.number}.json`), contentPages);
    assertCorrectionCoverage(definition.number, corrected, render, contentPages);

    const worksheetUrl = `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${definition.cmid}`;
    const result = {
      lessonNumber: definition.number,
      cmid: definition.cmid,
      parsedPageCount: corrected.pages.length,
      renderedQuestionCount: countModuleQuestions(render.moduleXml),
      renderedContentCount: contentPages.length,
      status: "dry-run-verified",
    };

    if (APPLY_LIVE) {
      const [questionsBefore, contentBefore] = await Promise.all([
        apiPost("/render/moodle-worksheet-questions", { worksheetUrl }, `backup questions ${definition.number}`),
        apiPost("/render/moodle-worksheet-content-pages", { worksheetUrl }, `backup content ${definition.number}`),
      ]);
      writeJson(path.join(OUTPUT_DIR, `live-before-questions-${definition.number}.json`), questionsBefore);
      writeJson(path.join(OUTPUT_DIR, `live-before-content-${definition.number}.json`), contentBefore);

      const sync = await apiPost(
        "/render/moodle-worksheet/full-sync",
        {
          worksheetUrl,
          moduleXml: render.moduleXml,
          contentPages,
          normalizePageNumbers: true,
          respectPageNumbers: true,
          templateProfile: "toshba",
          worksheetExaminerInstructions: examinerInstructions(corrected, definition),
        },
        `sync live lesson ${definition.number}`,
      );
      writeJson(path.join(OUTPUT_DIR, `live-sync-${definition.number}.json`), sync);

      const [questionsAfter, contentAfter] = await Promise.all([
        apiPost("/render/moodle-worksheet-questions", { worksheetUrl }, `verify questions ${definition.number}`),
        apiPost("/render/moodle-worksheet-content-pages", { worksheetUrl }, `verify content ${definition.number}`),
      ]);
      writeJson(path.join(OUTPUT_DIR, `live-after-questions-${definition.number}.json`), questionsAfter);
      writeJson(path.join(OUTPUT_DIR, `live-after-content-${definition.number}.json`), contentAfter);
      if (questionsAfter.questionCount !== result.renderedQuestionCount) {
        throw new Error(`Lesson ${definition.number}: live question count mismatch.`);
      }
      if (contentAfter.contentCount !== result.renderedContentCount) {
        throw new Error(`Lesson ${definition.number}: live content count mismatch.`);
      }
      result.status = "live-verified";
      result.liveQuestionCount = questionsAfter.questionCount;
      result.liveContentCount = contentAfter.contentCount;
    }

    report.results.push(result);
    writeJson(path.join(OUTPUT_DIR, "report.json"), report);
  }

  report.finishedAt = new Date().toISOString();
  writeJson(path.join(OUTPUT_DIR, "report.json"), report);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
