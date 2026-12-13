import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { buildNewTemplateDocx } from "../../src/word-lesson/newTemplateDocx.ts";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const APPLY_LIVE = String(process.env.BERAKHOT_45_APPLY_LIVE ?? "false").toLowerCase() === "true";
const ROOT = path.resolve(
  process.env.BERAKHOT_45_OUTPUT_DIR
    ?? "output/qa/live/berakhot-lessons-4-5-corrections-2026-09-02",
);
const SOURCE_DIR = path.resolve(
  process.env.BERAKHOT_45_SOURCE_DIR
    ?? "output/qa/live/berakhot-source-template-audit-2026-09-02/source-docx",
);
const OUTPUT_DIR = path.join(ROOT, APPLY_LIVE ? "live-apply" : "dry-run");
const NORMALIZED_DIR = path.join(ROOT, "corrected-source-docx");
const ORIGIN = "https://artzi.lms.education.gov.il";

const LESSONS = [
  {
    number: 4,
    cmid: 1843921,
    worksheetName: "4. פת טפלה למאכל אחר",
    expectedPages: 6,
    expectedQuestions: 26,
    expectedContentPages: 5,
    examinerDescription: "בשיעור שעבר למדנו על ברכת 'שהכול נהיה בדברו'. בשיעור היום נלמד שתי משניות: האחת עוסקת באכילת פירות משבעת המינים לעומת פירות שחביבים יותר על האדם, ובמשנה השנייה נלמד על ברכה של פת הנאכלת עם משהו מלוח.",
  },
  {
    number: 5,
    cmid: 1843922,
    worksheetName: "5. ברכה אחרונה",
    expectedPages: 8,
    expectedQuestions: 26,
    expectedContentPages: 7,
    examinerDescription: "בשיעור הקודם למדנו שתי משניות על סדר אכילה וברכות בארוחה. בשיעור זה נעסוק בברכות אחרונות, ובסייפא של המשנה נלמד על הברכה שמברכים לפני שתיית מים.",
  },
];
const ONLY_LESSON = Number(process.env.BERAKHOT_45_ONLY ?? 0);
const selectedLessons = ONLY_LESSON
  ? LESSONS.filter((lesson) => lesson.number === ONLY_LESSON)
  : LESSONS;

if (ONLY_LESSON && selectedLessons.length === 0) {
  throw new Error(`Unsupported BERAKHOT_45_ONLY value: ${ONLY_LESSON}.`);
}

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

function paragraphHtml(text, bold = false) {
  const body = escapeHtml(text);
  return `<p>${bold ? `<strong>${body}</strong>` : body}</p>`;
}

function setBlockText(block, text, { bold = false } = {}) {
  block.text = text;
  block.formattedHtml = paragraphHtml(text, bold);
}

function pageByNumber(lesson, pageNumber) {
  const page = lesson.pages.find((candidate) => candidate.pageNumber === pageNumber);
  if (!page) throw new Error(`Missing page ${pageNumber}.`);
  return page;
}

function questionBy(page, predicate, label) {
  const question = page.questions.find(predicate);
  if (!question) throw new Error(`Missing question: ${label}.`);
  return question;
}

function isQamdtMarker(question) {
  return question?.questionType === "MOE Marker"
    || question?.questionType === "סימון מילים";
}

function prependQuestionInstruction(question, instruction) {
  if (!clean(question.questionText).startsWith(clean(instruction))) {
    question.questionText = `${instruction}\n${question.questionText ?? ""}`.trim();
  }
  const paragraphs = question.raw?.paragraphs ?? [];
  if (clean(paragraphs[0]?.text) !== clean(instruction)) {
    question.raw.paragraphs = [rawParagraph(instruction, { bold: true }), ...paragraphs];
  }
  const existingPrompt = String(question.raw?.promptHtml ?? "").trim();
  if (!clean(existingPrompt.replace(/<[^>]+>/gu, " ")).startsWith(clean(instruction))) {
    question.raw.promptHtml = `${paragraphHtml(instruction, true)}\n${existingPrompt}`.trim();
  }
}

function setQuestionPrompt(question, lines) {
  const values = lines.map(clean).filter(Boolean);
  question.questionText = values.join("\n");
  question.raw.paragraphs = values.map((text) => rawParagraph(text));
  question.raw.promptHtml = values.map((text) => paragraphHtml(text)).join("\n");
}

function answerTemplate(labels) {
  return labels.map((label) => [
    `<p><strong>${escapeHtml(label)}</strong></p>`,
    '<p style="min-height:52px;border-bottom:1px solid #94a3b8;margin:8px 0 20px 0;">&nbsp;</p>',
  ].join("\n")).join("\n");
}

function resequence(lesson) {
  lesson.pages.forEach((page, pageIndex) => {
    page.pageNumber = pageIndex + 1;
    page.questions.forEach((question, questionIndex) => {
      question.questionNumber = questionIndex + 1;
    });
  });
}

function applyLesson4Corrections(input) {
  const lesson = structuredClone(input);
  lesson.meta.lessonName = "שבעת המינים או מה שחביב? + פת טפלה למאכל אחר";
  lesson.meta.mishnaReference = "משנה ברכות פרק ו', משנה ד'; משנה ברכות פרק ו', משנה ז'";

  const page1 = pageByNumber(lesson, 1);
  const page1Summary = questionBy(
    { questions: page1.contentBlocks },
    (block) => /נעבור\s+ללמוד\s+את\s+המשנה/u.test(block.text),
    "lesson 4 page 1 summary",
  );
  page1Summary.presentation = "pageSummary";

  const page2 = pageByNumber(lesson, 2);
  const page2WordSelect = questionBy(
    page2,
    isQamdtMarker,
    "lesson 4 page 2 QAMDT marker",
  );
  prependQuestionInstruction(page2WordSelect, "סימון קמד״ט");
  const page2Matching = questionBy(
    page2,
    (question) => question.questionType === "התאמה",
    "lesson 4 page 2 matching",
  );
  if ((page2Matching.parsed.pairs ?? []).length !== 5) {
    throw new Error("Lesson 4 page 2 matching must contain five pairs.");
  }
  const firstChoice = questionBy(
    page2,
    (question) => /לפי\s+שיטת\s+רבי\s+יהודה/u.test(question.questionText ?? ""),
    "lesson 4 first closed question",
  );
  firstChoice.questionType = "חד ברירה";
  firstChoice.parsed.correctOptionIndexes = [1];

  const page3 = pageByNumber(lesson, 3);
  page3.pageTitle = "פת טפלה למאכל אחר";
  const page3Title = page3.contentBlocks.find((block) => block.presentation === "segmentTitle");
  if (page3Title) setBlockText(page3Title, page3.pageTitle, { bold: true });
  const page3Survey = questionBy(
    page3,
    (question) => question.questionType === "סקר",
    "lesson 4 page 3 survey",
  );
  setQuestionPrompt(page3Survey, ["אוהבים קרמבו? מה לדעתכם הדרך הנכונה לאכול קרמבו?"]);
  page3Survey.parsed.options = [
    "קודם את השוקולד, אחר כך את הקצפת ובסוף את העוגייה.",
    "קודם את העוגייה ואחר כך את הקצפת והשוקולד.",
    "עם כפית - קודם את הקצפת ואחר כך את השאר.",
    "הכול ביחד בערבוב.",
    "בדרך אחרת.",
  ];
  page3Survey.parsed.correctOptionIndexes = [];
  const page3Summary = page3.contentBlocks.find((block) => /הברכה\s+על\s+הקרמבו/u.test(block.text));
  if (!page3Summary) throw new Error("Lesson 4 page 3 summary is missing.");
  page3Summary.presentation = "pageSummary";

  const page4 = pageByNumber(lesson, 4);
  const page4WordSelect = questionBy(
    page4,
    isQamdtMarker,
    "lesson 4 page 4 QAMDT marker",
  );
  prependQuestionInstruction(page4WordSelect, "סימון קמד״ט");
  const twoPartQuestion = questionBy(
    page4,
    (question) => /^א\.\s*כתבו\s+דוגמה/u.test(clean(question.questionText)),
    "lesson 4 page 4 two-part open question",
  );
  setQuestionPrompt(twoPartQuestion, [
    "א. כתבו דוגמה נוספת מחיי היום-יום שלכם לארוחה שיש בה עיקר וטפל.",
    "ב. בדוגמה שכתבתם ציינו על מה בארוחה תברכו, לפי הכלל ההלכתי המובא במשנה.",
  ]);
  twoPartQuestion.raw.responseTemplateHtml = answerTemplate(["א. תשובה", "ב. תשובה"]);

  const page5 = pageByNumber(lesson, 5);
  page5.pageTitle = "אסיף";
  const kremboChoice = questionBy(
    page5,
    (question) => question.questionType === "חד ברירה"
      && /על\s+פי\s+הכלל[\s\S]*מה\s+מברכים\s+על\s+קרמבו/u.test(question.questionText ?? ""),
    "lesson 4 Krembo choice",
  );
  const shehakolIndex = (kremboChoice.parsed.options ?? []).findIndex((option) =>
    /שהכול\s+נהיה\s+בדברו/u.test(option),
  );
  if (shehakolIndex < 0) throw new Error("Lesson 4 Krembo answer is missing.");
  kremboChoice.parsed.correctOptionIndexes = [shehakolIndex];

  const page6 = pageByNumber(lesson, 6);
  page6.pageTitle = "שאלת בגרות לתרגול";
  for (const block of page6.contentBlocks) {
    if (/שתי2/u.test(block.text)) {
      setBlockText(block, block.text.replace(/שתי2/gu, "שתי"));
    }
  }

  resequence(lesson);
  return lesson;
}

function applyLesson5Corrections(input) {
  const lesson = structuredClone(input);
  lesson.meta.lessonName = "ברכה אחרונה";
  lesson.meta.mishnaReference = "משנה ברכות, פרק ו', משנה ח'";

  const page2 = pageByNumber(lesson, 2);
  const page2Summary = page2.contentBlocks.find((block) => /אחרי\s+שאנו\s+יודעים/u.test(block.text));
  if (!page2Summary) throw new Error("Lesson 5 page 2 summary is missing.");
  page2Summary.presentation = "pageSummary";

  const page3 = pageByNumber(lesson, 3);
  page3.pageTitle = "משנה ברכות, פרק ו', משנה ח'";
  const page3Title = page3.contentBlocks.find((block) => block.presentation === "segmentTitle");
  if (page3Title) setBlockText(page3Title, page3.pageTitle, { bold: true });
  const page3WordSelect = questionBy(
    page3,
    isQamdtMarker,
    "lesson 5 page 3 QAMDT marker",
  );
  prependQuestionInstruction(page3WordSelect, "סימון קמד״ט");
  const recording = questionBy(
    page3,
    (question) => question.questionType === "הקלטה",
    "lesson 5 recording",
  );
  recording.raw.responseTemplateHtml = null;
  const page3Table = questionBy(
    page3,
    (question) => question.questionType === "טבלה פתוחה",
    "lesson 5 page 3 table",
  );
  if (!/<table\b/iu.test(page3Table.raw.responseTemplateHtml ?? "")) {
    throw new Error("Lesson 5 page 3 open table is missing.");
  }

  const page4 = pageByNumber(lesson, 4);
  const hotWordBlock = page4.contentBlocks.find((block) => /הרב\s+פנחס\s+קהתי/u.test(block.text));
  if (!hotWordBlock) throw new Error("Lesson 5 Rabbi Kehati content is missing.");
  hotWordBlock.tooltips = [{
    text: "הרב פנחס קהתי",
    tooltip: "הרב פנחס קהתי, נפטר בשנת תשל״ז, נולד בפולין, היה פעיל במזרחי ועלה לארץ. כתב פירוש למשנה המאופיין בבהירות הלשון ובסיכום תמציתי וברור, ומשמש כיום פירוש מרכזי למשנה.",
  }];
  const halachaChoice = questionBy(
    page4,
    (question) => /נקודת\s+המחלוקת\s+בין\s+רבן\s+גמליאל/u.test(question.questionText ?? ""),
    "lesson 5 page 4 first choice",
  );
  halachaChoice.questionType = "חד ברירה";
  halachaChoice.parsed.correctOptionIndexes = [2];
  const trueFalse = questionBy(
    page4,
    (question) => /נכון/u.test(question.questionType ?? ""),
    "lesson 5 page 4 true/false",
  );
  trueFalse.parsed.pairs = (trueFalse.parsed.pairs ?? []).filter(
    (pair) => !/^נכון\s*\/?$/u.test(clean(pair.right)),
  );

  const page5 = pageByNumber(lesson, 5);
  const gapfill = questionBy(
    page5,
    (question) => /השלמ/u.test(question.questionType ?? ""),
    "lesson 5 page 5 gapfill",
  );
  setQuestionPrompt(gapfill, [
    "השלימו את הפסקה הבאה באמצעות המילים שבתרמילון:",
    "כיצד נוהגים הלכה למעשה לגבי שתיית מים?",
    "אם שותה מים לצמאו, מברך ברכה ראשונה שהכול נהיה בדברו.",
    "אם שותה מים לצמאו בכמות רביעית, מברך ברכה אחרונה בורא נפשות רבות.",
    "שותה מים כדי לקחת תרופה - לא מברך.",
  ]);
  gapfill.parsed.missingWords = [
    "שהכול נהיה בדברו",
    "בורא נפשות רבות",
    "לא מברך",
  ];
  delete gapfill.parsed.missingWordDistractors;

  const page6 = pageByNumber(lesson, 6);
  page6.pageTitle = "שני פירושים על ברכת מעין שלוש";
  const page6Title = page6.contentBlocks.find((block) => block.presentation === "segmentTitle");
  if (page6Title) setBlockText(page6Title, page6.pageTitle, { bold: true });
  page6.contentBlocks = page6.contentBlocks.filter((block) => !/^\s*\[[^\]]+\]\s*$/u.test(block.text));

  const page7 = pageByNumber(lesson, 7);
  page7.pageTitle = "אסיף";
  const page7Open = questionBy(
    page7,
    (question) => question.questionType === "שאלה פתוחה",
    "lesson 5 page 7 reflection",
  );
  setQuestionPrompt(page7Open, [
    "א. מה הייתה תשובתכם לשאלה בפתיחה: על איזו משלוש הארוחות הייתם מודים הכי הרבה?",
    "ב. על פי המשנה, מה צריך לברך בתום הארוחה הזאת?",
    "ג. על פי שיטת רבי עקיבא, האם הברכה נקבעת על פי סוג האוכל או על פי מה שהזין אותנו בפועל?",
  ]);
  page7Open.raw.responseTemplateHtml = answerTemplate([
    "א. תשובה קצרה",
    "ב. תשובה קצרה",
    "ג. תשובה קצרה",
  ]);

  const page8 = pageByNumber(lesson, 8);
  page8.pageTitle = "שאלת בגרות לתרגול";
  if (!page8.contentBlocks.some((block) => block.presentation === "practiceExam")) {
    page8.contentBlocks.unshift({
      kind: "instructions",
      presentation: "practiceExam",
      text: "",
      renderWhenEmpty: true,
    });
  }
  const page8Questions = page8.questions.filter((question) => question.questionType === "שאלה פתוחה");
  if (page8Questions.length !== 3) {
    throw new Error(`Lesson 5 page 8 must contain three exam questions, found ${page8Questions.length}.`);
  }
  page8Questions[0].raw.responseTemplateHtml = answerTemplate([
    "לפי רבן גמליאל",
    "לפי חכמים",
  ]);
  page8Questions[1].raw.responseTemplateHtml = answerTemplate(["תשובה"]);
  page8Questions[2].raw.responseTemplateHtml = answerTemplate(["תשובה"]);

  resequence(lesson);
  return lesson;
}

function applyCorrections(lessonNumber, parsedLesson) {
  if (lessonNumber === 4) return applyLesson4Corrections(parsedLesson);
  if (lessonNumber === 5) return applyLesson5Corrections(parsedLesson);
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

function renderedSourceQuestionNumbers(moduleXml) {
  const documentValue = new JSDOM(String(moduleXml ?? ""), { contentType: "text/xml" }).window.document;
  if (documentValue.querySelector("parsererror")) throw new Error("Invalid Moodle module XML.");
  return Array.from(documentValue.querySelectorAll("question:not([type='category']) > name > text"))
    .map((node) => clean(node.textContent).match(/שאלה\s+(\d+)/u)?.[1])
    .map(Number)
    .filter((value) => Number.isInteger(value) && value >= 1);
}

function assertCoverage(definition, lesson, roundTrip, render, contentPages) {
  const questions = lesson.pages.flatMap((page) => page.questions);
  const corpus = [
    ...lesson.pages.flatMap((page) => page.contentBlocks.map((block) => block.text)),
    ...questions.flatMap((question) => [question.questionText, ...(question.parsed.options ?? [])]),
  ].join("\n");
  const moduleXml = String(render.moduleXml ?? "");

  if (lesson.pages.length !== definition.expectedPages) {
    throw new Error(`Lesson ${definition.number}: expected ${definition.expectedPages} pages, found ${lesson.pages.length}.`);
  }
  if (questions.length !== definition.expectedQuestions) {
    throw new Error(`Lesson ${definition.number}: expected ${definition.expectedQuestions} questions, found ${questions.length}.`);
  }
  if (roundTrip.pages.length !== lesson.pages.length) {
    throw new Error(`Lesson ${definition.number}: normalized DOCX changed the page count.`);
  }
  if (roundTrip.pages.flatMap((page) => page.questions).length !== questions.length) {
    throw new Error(`Lesson ${definition.number}: normalized DOCX changed the question count.`);
  }
  const renderedNumbers = renderedSourceQuestionNumbers(moduleXml);
  const expectedNumbers = Array.from({ length: questions.length }, (_, index) => index + 1);
  if (renderedNumbers.length !== questions.length
    || renderedNumbers.some((value, index) => value !== expectedNumbers[index])) {
    throw new Error(
      `Lesson ${definition.number}: rendered source-question coverage mismatch `
      + `(expected ${expectedNumbers.join(",")}; found ${renderedNumbers.join(",")}).`,
    );
  }
  if (contentPages.length !== definition.expectedContentPages) {
    throw new Error(`Lesson ${definition.number}: expected ${definition.expectedContentPages} content pages, found ${contentPages.length}.`);
  }
  if (/\[(?:תמונה|בחירה|שאלת\s+חד\s+ברירה|שאלה\s+פתוחה)\]/u.test(corpus)) {
    throw new Error(`Lesson ${definition.number}: an editorial marker remained in parsed content.`);
  }
  if (/\[(?:תמונה|בחירה|שאלת\s+חד\s+ברירה|שאלה\s+פתוחה)\]/u.test(moduleXml)) {
    throw new Error(`Lesson ${definition.number}: an editorial marker leaked into Moodle XML.`);
  }

  if (definition.number === 4) {
    const page3 = pageByNumber(lesson, 3);
    const survey = page3.questions.find((question) => question.questionType === "סקר");
    if (!survey || !/^אוהבים\s+קרמבו/u.test(survey.questionText ?? "")) {
      throw new Error("Lesson 4: the Krembo survey prompt was not retained.");
    }
    if ((survey.parsed.options ?? []).length !== 5) {
      throw new Error("Lesson 4: the Krembo survey must contain five options.");
    }
    if (!moduleXml.includes("סימון קמד״ט")) {
      throw new Error("Lesson 4: QAMDT headings are missing from rendered HTML.");
    }
    if (!moduleXml.includes("א. תשובה") || !moduleXml.includes("ב. תשובה")) {
      throw new Error("Lesson 4: both open-answer fields are missing.");
    }
    if (/שתי2/u.test(corpus)) throw new Error("Lesson 4: stray digit remained in the exam introduction.");
  }

  if (definition.number === 5) {
    const page3 = pageByNumber(lesson, 3);
    if (!page3.questions.some((question) => question.questionType === "הקלטה")) {
      throw new Error("Lesson 5: recording upload task is missing.");
    }
    if (!/<attachments>1<\/attachments>/u.test(moduleXml) || !/<responseformat>editorfilepicker<\/responseformat>/u.test(moduleXml)) {
      throw new Error("Lesson 5: recording task is not configured for a file upload.");
    }
    const trueFalse = pageByNumber(lesson, 4).questions.find((question) => /נכון/u.test(question.questionType));
    if ((trueFalse?.parsed.pairs ?? []).length !== 3) {
      throw new Error("Lesson 5: true/false question must contain three statements.");
    }
    const gapfill = pageByNumber(lesson, 5).questions.find((question) => /השלמ/u.test(question.questionType));
    if ((gapfill?.parsed.missingWords ?? []).length !== 3) {
      throw new Error("Lesson 5: water blessing gapfill must contain three blanks.");
    }
    const fullRenderedHtml = `${moduleXml}\n${String(render.splitXml ?? "")}`;
    if (!fullRenderedHtml.includes("הרב פנחס קהתי") || !fullRenderedHtml.includes("data-tooltip")) {
      throw new Error("Lesson 5: Rabbi Kehati tooltip is missing.");
    }
    if (!moduleXml.includes("א. תשובה קצרה") || !moduleXml.includes("ג. תשובה קצרה")) {
      throw new Error("Lesson 5: short response fields are missing from the reflection page.");
    }
    if (contentPages.some((page) => page.pageNumber === 8)) {
      throw new Error("Lesson 5: practice exam page must not use split-screen content.");
    }
  }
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
  ensureDir(NORMALIZED_DIR);
  const report = { applyLive: APPLY_LIVE, startedAt: new Date().toISOString(), results: [] };

  for (const definition of selectedLessons) {
    const sourcePath = path.join(SOURCE_DIR, `lesson-${definition.number}.docx`);
    const parsed = await parseLessonDocx(fs.readFileSync(sourcePath));
    const corrected = applyCorrections(definition.number, parsed);
    writeJson(path.join(OUTPUT_DIR, `corrected-lesson-${definition.number}.json`), corrected);

    const normalized = await buildNewTemplateDocx(corrected, `ברכות-שיעור-${definition.number}.docx`);
    const normalizedPath = path.join(NORMALIZED_DIR, `ברכות-שיעור-${definition.number}-מתוקן.docx`);
    fs.writeFileSync(normalizedPath, normalized.buffer);
    const roundTrip = await parseLessonDocx(normalized.buffer);
    writeJson(path.join(OUTPUT_DIR, `roundtrip-lesson-${definition.number}.json`), roundTrip);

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
    assertCoverage(definition, corrected, roundTrip, render, contentPages);

    const worksheetUrl = `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${definition.cmid}`;
    const result = {
      lessonNumber: definition.number,
      cmid: definition.cmid,
      sourcePath,
      normalizedPath,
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
          clearWorksheetQuestionBankCategory: true,
          moduleXml: render.moduleXml,
          contentPages,
          normalizePageNumbers: true,
          respectPageNumbers: true,
          templateProfile: "toshba",
          worksheetExaminerInstructions: examinerInstructions(corrected, definition),
          worksheetName: definition.worksheetName,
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
