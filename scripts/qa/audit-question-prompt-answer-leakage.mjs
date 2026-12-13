import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const inputDir = path.resolve(
  process.env.WORD_PROMPT_LEAK_AUDIT_DIR
    ?? "output/qa/live/baleilot-hastav-video-content-fix-preflight-20260714",
);
const outputPath = path.resolve(
  process.env.WORD_PROMPT_LEAK_AUDIT_OUTPUT
    ?? path.join(inputDir, "question-prompt-answer-leakage.json"),
);
const lessonLimit = Number.parseInt(process.env.WORD_PROMPT_LEAK_LESSON_LIMIT ?? "0", 10);

function normalize(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/gu, " ")
    .replace(/&nbsp;|&#160;/giu, " ")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/[\p{P}\p{S}\s]+/gu, " ")
    .trim();
}

function plainHtml(value) {
  return new JSDOM(`<body>${String(value ?? "")}</body>`).window.document.body.textContent ?? "";
}

function candidateValues(question) {
  const values = [];
  const questionType = String(question.questionType ?? "");
  const isSurvey = /סקר/u.test(questionType);
  if (!isSurvey) {
    for (const value of question.parsed?.options ?? []) {
      values.push({ role: "option", value });
    }
  }
  for (const pair of question.parsed?.pairs ?? []) {
    values.push({ role: "pair-right", value: pair.right });
  }
  for (const value of question.parsed?.matchingDistractors ?? []) {
    values.push({ role: "matching-distractor", value });
  }
  for (const value of question.parsed?.items ?? []) {
    values.push({ role: "ordering-item", value });
  }
  return values
    .map((entry) => ({ ...entry, normalized: normalize(entry.value) }))
    .filter((entry) => entry.normalized.length >= 4);
}

function leakedCandidates(text, candidates) {
  const normalizedText = normalize(text);
  const matches = candidates.filter((candidate) => normalizedText.includes(candidate.normalized));
  if (matches.length >= 2) {
    return matches;
  }
  return matches.filter((candidate) => candidate.normalized.length >= 18);
}

function markerLines(text, questionType) {
  const choiceLike = /(?:חד\s*ברירה|רב\s*ברירה|אמריק|סקר)/u.test(String(questionType ?? ""));
  return String(text ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) =>
      /^(?:אפשרויות|האפשרויות|תשובות|התשובות|פתרונות|הפתרונות)\s*[:：]?$/u.test(line)
      || (choiceLike && /^(?:א|ב|ג|ד|ה|ו|ז|ח|ט|י)[.)]\s+\S/u.test(line))
    );
}

function choiceGradingIssues(question) {
  const type = String(question.questionType ?? "");
  const options = question.parsed?.options ?? [];
  const correct = question.parsed?.correctOptionIndexes ?? [];
  if (options.length < 2) {
    return [];
  }
  if (/(?:חד\s*ברירה|אמריק)/u.test(type) && correct.length !== 1) {
    return [{
      code: "single-choice-correct-answer-count",
      expected: 1,
      actual: correct.length,
      correctOptionIndexes: correct,
    }];
  }
  if (/סקר/u.test(type) && correct.length !== 0) {
    return [{
      code: "survey-must-not-have-correct-answers",
      expected: 0,
      actual: correct.length,
      correctOptionIndexes: correct,
    }];
  }
  return [];
}

function moduleQuestionPromptHtml(moduleXml) {
  if (!String(moduleXml ?? "").trim()) {
    return [];
  }
  const documentValue = new JSDOM(String(moduleXml ?? ""), { contentType: "text/xml" }).window.document;
  return Array.from(documentValue.querySelectorAll("question"))
    .filter((question) => !new Set(["category", "description"]).has(question.getAttribute("type") ?? ""))
    .map((question) => question.querySelector("questiontext > text")?.textContent ?? "");
}

const parsedFolder = JSON.parse(fs.readFileSync(path.join(inputDir, "parsed-folder.json"), "utf8"));
const sourceLessons = parsedFolder.lessons ?? [];
const lessons = lessonLimit > 0 ? sourceLessons.slice(0, lessonLimit) : sourceLessons;
const issues = [];
let questionCount = 0;

for (let lessonIndex = 0; lessonIndex < lessons.length; lessonIndex += 1) {
  const lesson = lessons[lessonIndex];
  const renderPath = path.join(inputDir, `render-${lessonIndex + 1}.json`);
  const render = fs.existsSync(renderPath)
    ? JSON.parse(fs.readFileSync(renderPath, "utf8"))
    : null;
  const modulePrompts = moduleQuestionPromptHtml(render?.moduleXml);
  let moduleQuestionIndex = 0;

  for (const page of lesson.parsedLesson?.pages ?? []) {
    for (const question of page.questions ?? []) {
      questionCount += 1;
      const candidates = candidateValues(question);
      const fields = {
        questionText: question.questionText ?? "",
        promptHtml: plainHtml(question.raw?.promptHtml ?? ""),
        moduleQuestionText: plainHtml(modulePrompts[moduleQuestionIndex] ?? ""),
      };
      moduleQuestionIndex += 1;
      const fieldIssues = Object.entries(fields)
        .map(([field, text]) => ({
          field,
          leakedCandidates: leakedCandidates(text, candidates),
          markerLines: markerLines(text, question.questionType),
        }))
        .filter((entry) => entry.leakedCandidates.length > 0 || entry.markerLines.length > 0);
      const gradingIssues = choiceGradingIssues(question);

      if (fieldIssues.length > 0 || gradingIssues.length > 0) {
        issues.push({
          lessonIndex: lessonIndex + 1,
          lessonName: lesson.name,
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          questionType: question.questionType,
          questionText: question.questionText,
          fields: fieldIssues,
          gradingIssues,
        });
      }
    }
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  inputDir,
  lessonCount: lessons.length,
  questionCount,
  issueCount: issues.length,
  issues,
};
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify({
  lessonCount: report.lessonCount,
  questionCount: report.questionCount,
  issueCount: report.issueCount,
  issues: issues.map((issue) => ({
    lessonIndex: issue.lessonIndex,
    pageNumber: issue.pageNumber,
    questionNumber: issue.questionNumber,
    questionType: issue.questionType,
    fields: issue.fields.map((field) => ({
      field: field.field,
      leakedValues: field.leakedCandidates.map((candidate) => candidate.value),
      markerLines: field.markerLines,
    })),
    gradingIssues: issue.gradingIssues,
  })),
}, null, 2));
console.log(`Report written to ${outputPath}`);

if (issues.length > 0) {
  process.exitCode = 1;
}
