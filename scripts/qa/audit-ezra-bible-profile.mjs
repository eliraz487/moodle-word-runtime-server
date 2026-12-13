import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const inputDir = path.resolve(
  process.env.EZRA_BIBLE_RENDER_DIR
    ?? "output/qa/live/ezra-bible-profile-dry-run-20260714",
);
const outputPath = path.join(inputDir, "bible-profile-audit.json");
const expectedQuestionCounts = [22, 23, 20, 12, 19, 19, 23, 19];
const expectedContentCounts = [6, 11, 8, 5, 6, 9, 10, 9];

function normalizeText(value) {
  return String(value ?? "")
    .replace(/https?:\/\/\S+/giu, " ")
    .replace(/[\u00a0\s]+/gu, " ")
    .replace(/\s+([,.;:!?])/gu, "$1")
    .trim();
}

function htmlToText(html) {
  const dom = new JSDOM(`<body>${String(html ?? "")}</body>`);
  return normalizeText(dom.window.document.body.textContent ?? "");
}

function normalizeLooseText(value) {
  return normalizeText(value)
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function hasCompleteTokenCoverage(source, rendered) {
  const sourceTokens = normalizeLooseText(source).split(/\s+/u).filter(Boolean);
  const renderedTokens = new Set(normalizeLooseText(rendered).split(/\s+/u).filter(Boolean));
  return sourceTokens.length > 0 && sourceTokens.every((token) => renderedTokens.has(token));
}

function splitXmlHtml(splitXml) {
  const document = new JSDOM(splitXml, { contentType: "text/xml" }).window.document;
  return Array.from(document.querySelectorAll("item > html"))
    .map((node) => node.textContent ?? "")
    .join("\n");
}

function moduleXmlHtml(moduleXml) {
  const document = new JSDOM(moduleXml, { contentType: "text/xml" }).window.document;
  return Array.from(document.querySelectorAll("question"))
    .filter((question) => question.getAttribute("type") !== "category")
    .map((question) => [
      question.querySelector("introduction")?.textContent ?? "",
      question.querySelector("questiontext > text")?.textContent ?? "",
    ].join("\n"))
    .join("\n");
}

function countMatches(value, pattern) {
  return Array.from(String(value ?? "").matchAll(pattern)).length;
}

const parsedFolder = JSON.parse(
  fs.readFileSync(path.join(inputDir, "parsed-folder.json"), "utf8"),
);
const progress = JSON.parse(
  fs.readFileSync(path.join(inputDir, "progress.json"), "utf8"),
);

const lessons = (parsedFolder.lessons ?? []).map((lesson, index) => {
  const render = JSON.parse(
    fs.readFileSync(path.join(inputDir, `render-${index + 1}.json`), "utf8"),
  );
  const parsedLesson = lesson.parsedLesson;
  const contentHtml = splitXmlHtml(render.splitXml);
  const contentText = htmlToText(contentHtml);
  const questionHtml = moduleXmlHtml(render.moduleXml);
  const questionText = htmlToText(questionHtml);
  const looseQuestionText = normalizeLooseText(questionText);
  const sourceContentBlocks = (parsedLesson?.pages ?? []).flatMap(
    (page) => page.contentBlocks ?? [],
  );
  const sourceQuestions = (parsedLesson?.pages ?? []).flatMap(
    (page) => page.questions ?? [],
  );
  const missingContent = sourceContentBlocks
    .map((block, blockIndex) => ({
      blockIndex,
      kind: block.kind,
      text: normalizeText(block.text),
    }))
    .filter((block) => block.text.length >= 2 && !contentText.includes(block.text));
  const missingQuestionPrompts = sourceQuestions
    .map((question, questionIndex) => ({
      questionIndex,
      questionNumber: question.questionNumber,
      text: normalizeText(question.questionText),
    }))
    .filter(
      (question) =>
        question.text.length >= 2
        && !questionText.includes(question.text)
        && !looseQuestionText.includes(normalizeLooseText(question.text))
        && !hasCompleteTokenCoverage(question.text, questionText),
    );
  const moduleQuestionCount = countMatches(render.moduleXml, /<question type="(?!category)[^"]+">/gu);
  const sourceContentPageCount = countMatches(render.splitXml, /<page\s/gu);
  const contentPageCount = Number(progress.results?.[index]?.contentCount ?? 0);
  const bibleQuestionCount = countMatches(
    render.moduleXml,
    /class="word-bible-question"/gu,
  );
  const oldQuestionShellCount = countMatches(
    render.moduleXml,
    /linear-gradient\(to left, #d1d5db/gu,
  );

  const checks = {
    contentCountExact: contentPageCount === expectedContentCounts[index],
    contentTextCovered: missingContent.length === 0,
    noAssistantOverrideInContent: !contentHtml.includes("font-family:'Assistant'"),
    noOldQuestionShell: oldQuestionShellCount === 0,
    questionCountExact: moduleQuestionCount === expectedQuestionCounts[index],
    questionPromptsCovered: missingQuestionPrompts.length === 0,
    allQuestionsUseBibleShell: bibleQuestionCount === moduleQuestionCount,
  };

  return {
    lessonIndex: index + 1,
    lessonName: lesson.name,
    counts: {
      bibleQuestionCount,
      contentPageCount,
      sourceContentPageCount,
      moduleQuestionCount,
      oldQuestionShellCount,
      sourceContentBlockCount: sourceContentBlocks.length,
      sourceQuestionCount: sourceQuestions.length,
    },
    checks,
    missingContent,
    missingQuestionPrompts,
    ok: Object.values(checks).every(Boolean),
  };
});

const totals = lessons.reduce(
  (summary, lesson) => ({
    bibleQuestions: summary.bibleQuestions + lesson.counts.bibleQuestionCount,
    contentPages: summary.contentPages + lesson.counts.contentPageCount,
    questions: summary.questions + lesson.counts.moduleQuestionCount,
  }),
  { bibleQuestions: 0, contentPages: 0, questions: 0 },
);
const result = {
  generatedAt: new Date().toISOString(),
  inputDir,
  progressSuccessCount: (progress.results ?? []).filter((item) => item.status === "dry-run").length,
  totals,
  checks: {
    allLessonsPassed: lessons.every((lesson) => lesson.ok),
    contentTotalExact: totals.contentPages === 64,
    questionTotalExact: totals.questions === 157,
    allQuestionsUseBibleShell: totals.bibleQuestions === totals.questions,
  },
  lessons,
};

fs.writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ checks: result.checks, totals: result.totals }, null, 2));
console.log(`Audit written to ${outputPath}`);

if (!Object.values(result.checks).every(Boolean)) {
  process.exitCode = 1;
}
