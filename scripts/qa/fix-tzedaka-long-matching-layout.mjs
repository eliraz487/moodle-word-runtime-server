import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import {
  contextForMoodle,
  editQuestionUrl,
  fields,
  post,
  readForm,
  serialize,
  worksheetUrl,
} from "./audit-berakhot-review.mjs";

const cmid = Number.parseInt(process.env.MATCHING_LAYOUT_CMID ?? "1847736", 10);
const questionName = process.env.MATCHING_LAYOUT_QUESTION_NAME
  ?? "עמוד 10 | שאלה 28 (התאמה)";
const renderPath = path.resolve(
  process.env.MATCHING_LAYOUT_RENDER
    ?? "output/qa/live/tzedaka-rebuild-2026-09-22/prepared/lesson-4.render.json",
);
const outputDir = path.resolve(
  process.env.MATCHING_LAYOUT_OUTPUT
    ?? "output/qa/live/tzedaka-rebuild-2026-09-22/live/layout-fix-lesson-4-question-28",
);
const questionsSnapshotPath = path.resolve(
  process.env.MATCHING_LAYOUT_QUESTIONS_SNAPSHOT
    ?? "output/qa/live/tzedaka-rebuild-2026-09-22/live/lesson-4.questions.json",
);
const apply = process.argv.includes("--apply");

const clean = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();
const htmlText = (value) => {
  const documentValue = new JSDOM(`<body>${String(value ?? "")}</body>`).window.document;
  documentValue.querySelectorAll("style,script,[data-word-constrained-matching]").forEach((node) => node.remove());
  return clean(documentValue.body.textContent);
};
const save = (name, value) => {
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
};
const fieldValue = (entries, name) => entries.find((field) => field.name === name)?.value ?? "";
const structure = (questions) => questions.map(({ questionId, questionText, ...question }) => question);
const protectedFields = (entries) => entries
  .filter((field) => !/^subquestions\[|^subanswers\[|^questiontext\[text\]$/u.test(field.name))
  .map((field) => ({
    name: field.name,
    value: field.value.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu, "$1{draft}/"),
    ...(typeof field.checked === "boolean" ? { checked: field.checked } : {}),
  }));

assert.ok(apply, "Run with --apply after reviewing the generated pair orientation");
assert.ok(Number.isInteger(cmid) && cmid > 0, "MATCHING_LAYOUT_CMID must be a positive integer");
assert.ok(fs.existsSync(renderPath), `Missing render file: ${renderPath}`);

const render = JSON.parse(fs.readFileSync(renderPath, "utf8"));
const sourceDocument = new JSDOM(render.moduleXml, { contentType: "text/xml" }).window.document;
const sourceQuestion = Array.from(sourceDocument.querySelectorAll("quiz > question")).find(
  (question) => clean(question.querySelector("name > text")?.textContent) === questionName,
);
assert.ok(sourceQuestion, `Generated question not found: ${questionName}`);
assert.equal(sourceQuestion.getAttribute("type"), "matching");
const expectedPairs = Array.from(sourceQuestion.querySelectorAll(":scope > subquestion")).map(
  (subquestion) => ({
    promptHtml: subquestion.querySelector(":scope > text")?.textContent ?? "",
    answer: clean(subquestion.querySelector(":scope > answer > text")?.textContent),
  }),
);
const expectedQuestionHtml = sourceQuestion.querySelector(":scope > questiontext > text")?.textContent ?? "";
assert.ok(expectedPairs.length >= 2);
assert.ok(expectedPairs.every((pair) => htmlText(pair.promptHtml) && pair.answer));
assert.ok(expectedQuestionHtml);
save("expected-pairs.json", { expectedPairs, expectedQuestionHtml });

const beforeQuestions = await post("moodle-worksheet-questions", {
  worksheetUrl: worksheetUrl(cmid),
});
const target = beforeQuestions.questions.find((question) => question.questionName === questionName);
assert.ok(target, `Live question not found: ${questionName}`);
assert.equal(target.questionType, "qtype_match");
const beforeContent = await post("moodle-worksheet-content-pages", {
  worksheetUrl: worksheetUrl(cmid),
});

const context = await contextForMoodle();
try {
  const form = await readForm(context, editQuestionUrl(cmid, target.questionId));
  const beforeFields = fields(form);
  const beforePairs = expectedPairs.map((_, index) => ({
    promptHtml: fieldValue(beforeFields, `subquestions[${index}][text]`),
    answer: fieldValue(beforeFields, `subanswers[${index}]`),
  }));
  save("before.json", {
    content: beforeContent,
    pairs: beforePairs,
    protectedFields: protectedFields(beforeFields),
    questions: beforeQuestions,
  });

  const params = serialize(form);
  assert.equal(htmlText(fieldValue(beforeFields, "questiontext[text]")), htmlText(expectedQuestionHtml));
  params.set("questiontext[text]", expectedQuestionHtml);
  expectedPairs.forEach((pair, index) => {
    params.set(`subquestions[${index}][text]`, pair.promptHtml);
    params.set(`subanswers[${index}]`, pair.answer);
  });
  const response = await context.post(form.action, {
    data: params.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 120_000,
  });
  assert.ok(response.ok(), `Question save failed: HTTP ${response.status()}`);
  const responseDocument = new JSDOM(await response.text(), { url: response.url() }).window.document;
  const errors = Array.from(responseDocument.querySelectorAll(".invalid-feedback,.error,.alert-danger"))
    .map((node) => clean(node.textContent))
    .filter(Boolean);
  assert.deepEqual(errors, [], "Moodle rejected the matching layout update");
  assert.ok(!responseDocument.querySelector("textarea[name='questiontext[text]']"));

  const afterQuestions = await post("moodle-worksheet-questions", {
    worksheetUrl: worksheetUrl(cmid),
  });
  assert.equal(afterQuestions.questionCount, beforeQuestions.questionCount);
  assert.deepEqual(structure(afterQuestions.questions), structure(beforeQuestions.questions));
  const current = afterQuestions.questions.find((question) => question.questionName === questionName);
  assert.ok(current);
  const afterForm = await readForm(context, editQuestionUrl(cmid, current.questionId));
  const afterFields = fields(afterForm);
  const afterPairs = expectedPairs.map((_, index) => ({
    promptHtml: fieldValue(afterFields, `subquestions[${index}][text]`),
    answer: fieldValue(afterFields, `subanswers[${index}]`),
  }));
  assert.deepEqual(
    afterPairs.map((pair) => ({ prompt: htmlText(pair.promptHtml), answer: clean(pair.answer) })),
    expectedPairs.map((pair) => ({ prompt: htmlText(pair.promptHtml), answer: clean(pair.answer) })),
  );
  assert.deepEqual(protectedFields(afterFields), protectedFields(beforeFields));
  assert.equal(htmlText(fieldValue(afterFields, "questiontext[text]")), htmlText(expectedQuestionHtml));
  assert.equal(
    fieldValue(afterFields, "questiontext[text]").includes("data-word-constrained-matching"),
    expectedQuestionHtml.includes("data-word-constrained-matching"),
  );
  const afterContent = await post("moodle-worksheet-content-pages", {
    worksheetUrl: worksheetUrl(cmid),
  });
  assert.deepEqual(afterContent.contentPages, beforeContent.contentPages);

  const report = {
    allPassed: true,
    cmid,
    contentPreserved: true,
    newQuestionId: current.questionId,
    oldQuestionId: target.questionId,
    pairs: afterPairs.map((pair) => ({ prompt: htmlText(pair.promptHtml), answer: clean(pair.answer) })),
    questionCount: afterQuestions.questionCount,
    questionName,
    structurePreserved: true,
  };
  save("report.json", report);
  fs.writeFileSync(
    questionsSnapshotPath,
    `${JSON.stringify(afterQuestions, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await context.dispose();
}
