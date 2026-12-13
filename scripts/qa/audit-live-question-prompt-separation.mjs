import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const origin = "https://artzi.lms.education.gov.il";
const storageStatePath = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const outputPath = path.resolve(
  process.env.WORD_LIVE_PROMPT_AUDIT_OUTPUT
    ?? "output/qa/live/live-question-prompt-separation.json",
);
const items = String(process.env.WORD_LIVE_PROMPT_AUDIT_ITEMS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean)
  .map((value) => {
    const [cmid, questionId] = value.split(":").map((part) => Number.parseInt(part, 10));
    if (!Number.isInteger(cmid) || !Number.isInteger(questionId)) {
      throw new Error(`Invalid audit item: ${value}`);
    }
    return { cmid, questionId };
  });

if (items.length === 0) {
  throw new Error("WORD_LIVE_PROMPT_AUDIT_ITEMS is required (cmid:questionId,...).");
}
if (!fs.existsSync(storageStatePath)) {
  throw new Error(`Missing Moodle storage state: ${storageStatePath}`);
}

function normalize(value) {
  return String(value ?? "")
    .replace(/[\p{P}\p{S}\s]+/gu, " ")
    .trim();
}

function htmlText(value) {
  return new JSDOM(`<body>${String(value ?? "")}</body>`).window.document.body.textContent ?? "";
}

function fieldValue(field) {
  if (!field) return "";
  if (field.tagName === "SELECT") {
    return field.value || field.querySelector("option[selected]")?.getAttribute("value") || "";
  }
  return field.value ?? field.getAttribute("value") ?? "";
}

async function loadQuestion(context, item) {
  const url = `${origin}/question/bank/editquestion/question.php?cmid=${item.cmid}&id=${item.questionId}&returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${item.cmid}`)}`;
  const response = await context.get(url, { failOnStatusCode: false });
  const body = await response.text();
  const finalUrl = response.url();
  if (!response.ok() || new URL(finalUrl).hostname !== new URL(origin).hostname) {
    throw new Error(`Question ${item.questionId} failed (${response.status()}) at ${finalUrl}`);
  }

  const documentValue = new JSDOM(body).window.document;
  const promptHtml = fieldValue(documentValue.querySelector("textarea[name='questiontext[text]']"));
  const promptText = htmlText(promptHtml);
  const answers = Array.from(
    documentValue.querySelectorAll(
      "textarea[name^='answer'][name$='[text]'], input[name^='answer'][name$='[text]']",
    ),
  )
    .map((field) => htmlText(fieldValue(field)).trim())
    .filter(Boolean);
  const fractions = Array.from(documentValue.querySelectorAll("select[name^='fraction']"))
    .map((field) => Number.parseFloat(fieldValue(field)))
    .filter(Number.isFinite);
  const normalizedPrompt = normalize(promptText);
  const leakedAnswers = answers.filter((answer) => {
    const normalizedAnswer = normalize(answer);
    return normalizedAnswer.length >= 4 && normalizedPrompt.includes(normalizedAnswer);
  });
  const leakedLabels = promptText
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^(?:אפשרויות|האפשרויות|תשובות|התשובות)\s*[:：]?$/u.test(line));

  return {
    ...item,
    answerCount: answers.length,
    positiveFractionCount: fractions.filter((fraction) => fraction > 0).length,
    promptText,
    leakedAnswers,
    leakedLabels,
    ok: leakedAnswers.length === 0 && leakedLabels.length === 0,
  };
}

const context = await request.newContext({ storageState: storageStatePath });
let results;
try {
  results = await Promise.all(items.map((item) => loadQuestion(context, item)));
} finally {
  await context.dispose();
}

const report = {
  generatedAt: new Date().toISOString(),
  itemCount: results.length,
  passedCount: results.filter((result) => result.ok).length,
  failedCount: results.filter((result) => !result.ok).length,
  results,
};
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report, null, 2));
console.log(`Report written to ${outputPath}`);

if (report.failedCount > 0) {
  process.exitCode = 1;
}
