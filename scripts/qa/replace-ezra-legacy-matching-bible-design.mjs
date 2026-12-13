import fs from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { request } from "playwright";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const ORIGIN = "https://artzi.lms.education.gov.il";
const CMID = Number.parseInt(process.env.EZRA_LEGACY_MATCH_CMID ?? "1838716", 10);
const QUESTION_NAME = process.env.EZRA_LEGACY_MATCH_NAME ?? "עמוד 1 | שאלה 4 (התאמה)";
const OUTPUT_DIR = path.resolve(
  process.env.EZRA_LEGACY_MATCH_OUTPUT
    ?? "output/qa/live/ezra-legacy-matching-bible-replacement-20260715",
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const PLANNED_UPDATE_PATH = path.resolve(
  process.env.EZRA_LEGACY_MATCH_PLAN
    ?? "output/qa/live/ezra-bible-design-pilot-retry3-cmid-1838716-20260715/planned-question-updates.json",
);

function ensureOutputDir() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function writeJson(fileName, payload) {
  ensureOutputDir();
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function normalizeText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function htmlText(value) {
  return normalizeText(new JSDOM(`<body>${String(value ?? "")}</body>`).window.document.body.textContent);
}

function xmlText(value) {
  return String(value ?? "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function cdata(value) {
  return `<![CDATA[${String(value ?? "").replace(/\]\]>/gu, "]]]]><![CDATA[>")}]]>`;
}

function worksheetUrl() {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${CMID}`;
}

async function apiPost(pathname, payload, label) {
  const response = await fetch(`${API_BASE}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(900_000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed (${response.status}): ${body}`);
  }
  return body.trim() ? JSON.parse(body) : null;
}

async function getAuthenticatedHtml(context, url, label) {
  const response = await context.get(url, { failOnStatusCode: false, timeout: 120_000 });
  const body = await response.text();
  const finalUrl = response.url();
  if (
    !response.ok()
    || !finalUrl.startsWith(ORIGIN)
    || /lgn\.edu\.gov\.il|my\.edu\.gov\.il|id=["']userName["']/iu.test(`${finalUrl}\n${body}`)
  ) {
    throw new Error(`${label} failed (${response.status()}) at ${finalUrl}`);
  }
  return { body, url: finalUrl };
}

function parseQuestionForm(html, pageUrl) {
  const document = new JSDOM(html, { url: pageUrl }).window.document;
  const questionText = document.querySelector("textarea[name='questiontext[text]']")?.value ?? "";
  const pairs = [];
  for (let index = 0; index < 20; index += 1) {
    const prompt = document.getElementsByName(`subquestions[${index}][text]`)[0]?.value ?? "";
    const answer = document.getElementsByName(`subanswers[${index}]`)[0]?.value ?? "";
    if (!normalizeText(prompt) && !normalizeText(answer)) continue;
    pairs.push({ answer, prompt });
  }
  const value = (name) => document.getElementsByName(name)[0]?.value ?? "";
  return {
    correctFeedback: value("correctfeedback[text]"),
    defaultMark: value("defaultmark"),
    generalFeedback: value("generalfeedback[text]"),
    idNumber: value("idnumber"),
    incorrectFeedback: value("incorrectfeedback[text]"),
    name: value("name"),
    pairs,
    partiallyCorrectFeedback: value("partiallycorrectfeedback[text]"),
    penalty: value("penalty") || "0",
    questionText,
    shuffleAnswers: value("shuffleanswers") === "1",
    showNumCorrect: value("shownumcorrect") === "1",
  };
}

function cleanPairPrompt(html) {
  const document = new JSDOM(`<body>${String(html ?? "")}</body>`).window.document;
  for (const element of [document.body, ...document.body.querySelectorAll("*")]) {
    if (!element.style) continue;
    const family = element.style.getPropertyValue("font-family");
    if (/Assistant|Segoe UI/iu.test(family)) {
      element.style.setProperty("font-family", "Tahoma, Arial, sans-serif");
    }
    if (!element.getAttribute("style")?.trim()) element.removeAttribute("style");
  }
  return document.body.innerHTML.trim();
}

function buildMatchingXml(question, questionTextHtml) {
  const uniqueIdNumber = `ezra_bible_legacy_match_${CMID}_${Date.now()}`;
  const subquestions = question.pairs.map((pair) => [
    '<subquestion format="html">',
    `<text>${cdata(cleanPairPrompt(pair.prompt))}</text>`,
    `<answer><text>${cdata(pair.answer)}</text></answer>`,
    "</subquestion>",
  ].join(""));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<quiz>",
    '<question type="matching">',
    `<idnumber>${xmlText(uniqueIdNumber)}</idnumber>`,
    `<name><text>${xmlText(question.name)}</text></name>`,
    `<questiontext format="html"><text>${cdata(questionTextHtml)}</text></questiontext>`,
    `<generalfeedback format="html"><text>${cdata(question.generalFeedback)}</text></generalfeedback>`,
    `<defaultgrade>${xmlText(question.defaultMark)}</defaultgrade>`,
    `<penalty>${xmlText(question.penalty)}</penalty>`,
    `<shuffleanswers>${question.shuffleAnswers ? 1 : 0}</shuffleanswers>`,
    `<correctfeedback format="html"><text>${cdata(question.correctFeedback)}</text></correctfeedback>`,
    `<partiallycorrectfeedback format="html"><text>${cdata(question.partiallyCorrectFeedback)}</text></partiallycorrectfeedback>`,
    `<incorrectfeedback format="html"><text>${cdata(question.incorrectFeedback)}</text></incorrectfeedback>`,
    `<shownumcorrect>${question.showNumCorrect ? 1 : 0}</shownumcorrect>`,
    "<hidden>0</hidden>",
    ...subquestions,
    "</question>",
    "</quiz>",
  ].join("\n");
}

function buildSelectionXml(questions) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<quiz>",
    ...questions.map((question) => [
      '<question type="description">',
      `<name><text>${xmlText(question.questionName)}</text></name>`,
      '<questiontext format="html"><text></text></questiontext>',
      "</question>",
    ].join("")),
    "</quiz>",
  ].join("\n");
}

function pageNumberFromLabel(value) {
  const number = Number.parseInt(String(value ?? "").match(/\d+/u)?.[0] ?? "", 10);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`Could not parse worksheet page label: ${value}`);
  }
  return number;
}

function structure(questions) {
  return questions.map((question) => ({
    pageLabel: question.pageLabel,
    questionName: question.questionName,
    questionType: question.questionType,
  }));
}

async function main() {
  if (!fs.existsSync(STORAGE_STATE_PATH)) {
    throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
  }
  if (!fs.existsSync(PLANNED_UPDATE_PATH)) {
    throw new Error(`Missing planned Bible design update: ${PLANNED_UPDATE_PATH}`);
  }
  ensureOutputDir();

  const plannedUpdates = JSON.parse(fs.readFileSync(PLANNED_UPDATE_PATH, "utf8"));
  const planned = plannedUpdates.find(
    (candidate) => candidate.cmid === CMID && candidate.questionName === QUESTION_NAME,
  );
  if (!planned?.afterHtml || !/word-bible-question/u.test(planned.afterHtml)) {
    throw new Error(`Missing Bible design HTML for ${QUESTION_NAME}`);
  }

  const before = await apiPost(
    "/render/moodle-worksheet-questions",
    { worksheetUrl: worksheetUrl() },
    "list worksheet before replacement",
  );
  const target = before.questions.find((question) => question.questionName === QUESTION_NAME);
  if (!target) throw new Error(`Question not found on worksheet: ${QUESTION_NAME}`);
  if (target.questionType !== "qtype_match") {
    throw new Error(`Expected qtype_match, got ${target.questionType}`);
  }
  const duplicateSlots = before.questions.filter((question) => question.questionName === QUESTION_NAME);
  if (duplicateSlots.length !== 1) {
    throw new Error(`Expected one worksheet slot for ${QUESTION_NAME}, got ${duplicateSlots.length}`);
  }

  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const editUrl = `${ORIGIN}/question/bank/editquestion/question.php?returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${CMID}`)}&cmid=${CMID}&id=${target.questionId}`;
    const formPage = await getAuthenticatedHtml(context, editUrl, "legacy matching question form");
    const form = parseQuestionForm(formPage.body, formPage.url);
    if (form.name !== QUESTION_NAME || form.pairs.length !== 2) {
      throw new Error(`Unexpected legacy matching structure: name=${form.name}, pairs=${form.pairs.length}`);
    }
    writeJson("preflight-backup.json", {
      cmid: CMID,
      form,
      questionId: target.questionId,
      structure: structure(before.questions),
    });

    const pageNumber = pageNumberFromLabel(target.pageLabel);
    const matchingXml = buildMatchingXml(form, planned.afterHtml);
    fs.writeFileSync(path.join(OUTPUT_DIR, "replacement-question.xml"), matchingXml, "utf8");

    const imported = await apiPost(
      "/render/moodle-sync-questions",
      {
        clearExisting: false,
        clearWorksheetQuestionBankCategory: false,
        editUrl: worksheetUrl(),
        moduleXml: matchingXml,
        questionPageNumbers: { [QUESTION_NAME]: pageNumber },
        relaxedMatching: false,
        respectPageNumbers: true,
        skipQuestionBankMove: false,
      },
      "import replacement matching question",
    );
    const importedQuestion = imported.selectedQuestionIds.find(
      (question) => question.moduleName === QUESTION_NAME,
    );
    if (!importedQuestion || importedQuestion.qid === target.questionId) {
      throw new Error("Moodle did not create a distinct replacement question");
    }
    writeJson("import-result.json", imported);

    const selectionXml = buildSelectionXml(before.questions);
    const pageNumbers = Object.fromEntries(
      before.questions.map((question) => [
        question.questionName,
        pageNumberFromLabel(question.pageLabel),
      ]),
    );
    const rewired = await apiPost(
      "/render/moodle-sync-questions",
      {
        clearExisting: true,
        clearWorksheetQuestionBankCategory: false,
        editUrl: worksheetUrl(),
        moduleXml: selectionXml,
        questionPageNumbers: pageNumbers,
        relaxedMatching: false,
        respectPageNumbers: true,
        reuseImportedCategory: imported.importedCategory,
        skipQuestionBankMove: true,
      },
      "restore exact worksheet question order",
    );
    writeJson("rewire-result.json", rewired);

    const after = await apiPost(
      "/render/moodle-worksheet-questions",
      { worksheetUrl: worksheetUrl() },
      "list worksheet after replacement",
    );
    const currentTarget = after.questions.find((question) => question.questionName === QUESTION_NAME);
    const structureExact = JSON.stringify(structure(after.questions)) === JSON.stringify(structure(before.questions));
    if (!structureExact || after.questionCount !== before.questionCount) {
      throw new Error("Worksheet structure changed while replacing the matching question");
    }
    if (currentTarget?.questionId !== importedQuestion.qid || currentTarget.questionType !== "qtype_match") {
      throw new Error("Worksheet is not linked to the imported matching replacement");
    }

    const currentEditUrl = `${ORIGIN}/question/bank/editquestion/question.php?returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${CMID}`)}&cmid=${CMID}&id=${currentTarget.questionId}`;
    const currentPage = await getAuthenticatedHtml(context, currentEditUrl, "replacement matching form");
    const currentForm = parseQuestionForm(currentPage.body, currentPage.url);
    const pairsExact = JSON.stringify(currentForm.pairs.map((pair) => ({
      answer: normalizeText(pair.answer),
      prompt: htmlText(pair.prompt),
    }))) === JSON.stringify(form.pairs.map((pair) => ({
      answer: normalizeText(pair.answer),
      prompt: htmlText(pair.prompt),
    })));
    const questionTextExact = htmlText(currentForm.questionText) === htmlText(planned.afterHtml);
    const designApplied = /word-bible-question/u.test(currentForm.questionText)
      && !/Assistant|linear-gradient\s*\(\s*to left\s*,\s*#d1d5db/iu.test(currentForm.questionText);
    const markExact = Number(currentForm.defaultMark) === Number(form.defaultMark);
    if (!pairsExact || !questionTextExact || !designApplied || !markExact) {
      throw new Error("Replacement matching question failed content or design verification");
    }

    const cleanup = await apiPost(
      "/render/moodle-question-bank-questions/delete",
      {
        categoryValue: imported.importedCategory,
        qids: [target.questionId],
        worksheetUrl: worksheetUrl(),
      },
      "delete superseded matching question",
    );
    const final = await apiPost(
      "/render/moodle-worksheet-questions",
      { worksheetUrl: worksheetUrl() },
      "final worksheet verification",
    );
    const finalTarget = final.questions.find((question) => question.questionName === QUESTION_NAME);
    const report = {
      allPassed:
        final.questionCount === before.questionCount
        && JSON.stringify(structure(final.questions)) === JSON.stringify(structure(before.questions))
        && finalTarget?.questionId === importedQuestion.qid,
      categoryValue: imported.importedCategory,
      cleanup,
      cmid: CMID,
      designApplied,
      markExact,
      newQuestionId: importedQuestion.qid,
      oldQuestionId: target.questionId,
      pairsExact,
      questionCount: final.questionCount,
      questionTextExact,
      structureExact,
    };
    writeJson("final-report.json", report);
    console.log(JSON.stringify(report, null, 2));
    if (!report.allPassed) process.exitCode = 1;
  } finally {
    await context.dispose();
  }
}

await main();
