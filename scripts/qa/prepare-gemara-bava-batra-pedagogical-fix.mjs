import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { normalizeCompanionLessonContent } from "../../src/word-lesson/companionSource.ts";

const ROOT = path.resolve("output/qa/live/gemara-bava-batra");

const PAGE_TITLES = {
  2: [
    "מקטע 1: פתיחה ומושגי יסוד",
    "מקטע 2: מהי מחיצה ומהו היזק ראייה",
    "אסיף",
  ],
  3: [
    "מקטע 1: חזרה על פירוש גודא",
    "מקטע 2: פירוש פלוגתא והשלכותיו",
    "חלק ג: הקשיים הלשוניים",
    "אסיף וסיכום הסוגיה",
  ],
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function contentText(lesson) {
  return lesson.pages.flatMap((page) => page.contentBlocks.map((block) => block.text)).join("\n");
}

const report = { generatedAt: new Date().toISOString(), lessons: [] };

for (const lessonNumber of [2, 3]) {
  const draftPath = path.join(ROOT, `lesson-${lessonNumber}.draft.json`);
  const backupPath = path.join(ROOT, `lesson-${lessonNumber}.draft.before-pedagogical-fix.json`);
  const parsedPath = path.join(ROOT, `lesson-${lessonNumber}.parsed-pedagogical.json`);
  const sourcePath = path.join(ROOT, `lesson-${lessonNumber}.docx`);
  const draft = readJson(draftPath);
  if (!fs.existsSync(backupPath)) {
    writeJson(backupPath, draft);
  }

  const parsed = await parseLessonDocx(sourcePath);
  const sourceQuestionCount = parsed.pages.reduce(
    (total, page) => total + page.questions.length,
    0,
  );
  parsed.meta = { ...parsed.meta, ...draft.parsedLesson.meta };
  parsed.pages = parsed.pages.map((page, index) => ({
    ...page,
    pageNumber: index + 1,
    pageTitle: PAGE_TITLES[lessonNumber][index] ?? page.pageTitle ?? `עמוד ${index + 1}`,
  }));

  const normalized = normalizeCompanionLessonContent(parsed, draft.companionSource);
  const questionCount = normalized.pages.reduce(
    (total, page) => total + page.questions.length,
    0,
  );
  const expectedQuestionDelta = 0;
  assert.equal(
    questionCount,
    sourceQuestionCount + expectedQuestionDelta,
    `Lesson ${lessonNumber}: unexpected question count after pedagogical recovery`,
  );
  assert.equal(normalized.pages.length, PAGE_TITLES[lessonNumber].length);
  assert.doesNotMatch(
    contentText(normalized),
    /(?:שם\s+היחידה|תקציר\s+השיעור|מיומנויות\s+מרכזיות|דגשים\s+למורה)/u,
    `Lesson ${lessonNumber}: teacher metadata leaked into student content`,
  );

  const nextDraft = {
    ...draft,
    revision: Number(draft.revision ?? 0) + 1,
    parsedLesson: normalized,
    savedAt: new Date().toISOString(),
  };
  writeJson(parsedPath, normalized);
  writeJson(draftPath, nextDraft);

  report.lessons.push({
    lessonNumber,
    pageCount: normalized.pages.length,
    questionCount,
    pages: normalized.pages.map((page) => ({
      pageNumber: page.pageNumber,
      pageTitle: page.pageTitle,
      contentBlocks: page.contentBlocks.length,
      questions: page.questions.length,
      questionTypes: page.questions.map((question) => question.questionType),
    })),
  });
}

writeJson(path.join(ROOT, "pedagogical-fix-report.json"), report);
console.log(JSON.stringify(report, null, 2));
