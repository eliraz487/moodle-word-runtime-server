import fs from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { request } from "playwright";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const ORIGIN = "https://artzi.lms.education.gov.il";
const CMID = Number.parseInt(process.env.LEGACY_XML_REPLACEMENT_CMID ?? "", 10);
const QUESTION_NAME = process.env.LEGACY_XML_REPLACEMENT_NAME ?? "";
const SOURCE_QUESTION_NAME = process.env.LEGACY_XML_SOURCE_QUESTION_NAME ?? "";
const EXPECTED_QUESTION_TYPE = process.env.LEGACY_XML_REPLACEMENT_TYPE ?? "qtype_wordselect";
const DEFAULT_GRADE_OVERRIDE = process.env.LEGACY_XML_REPLACEMENT_DEFAULT_GRADE?.trim() ?? "";
const SOURCE_RENDER_PATH = path.resolve(process.env.LEGACY_XML_SOURCE_RENDER ?? "");
const PLANNED_UPDATE_PATH = path.resolve(process.env.LEGACY_XML_REPLACEMENT_PLAN ?? "");
const OUTPUT_DIR = path.resolve(
  process.env.LEGACY_XML_REPLACEMENT_OUTPUT
    ?? "output/qa/live/legacy-question-source-xml-replacement",
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);

function writeJson(fileName, payload) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function normalizeText(value) {
  return String(value ?? "").replace(/\u00a0/gu, " ").replace(/\s+/gu, " ").trim();
}

function comparablePromptText(value) {
  const document = new JSDOM(`<body>${String(value ?? "")}</body>`).window.document;
  for (const decoration of document.querySelectorAll("[data-word-bible-decoration]")) {
    decoration.remove();
  }
  return normalizeText(document.body.textContent).replace(/^(\d+\.)\s*/u, "$1 ");
}

function xmlText(value) {
  return String(value ?? "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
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
  if (!response.ok) throw new Error(`${label} failed (${response.status}): ${body}`);
  return body.trim() ? JSON.parse(body) : null;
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

function buildSelectionXml(questions) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<quiz>",
    ...questions.map((question) =>
      `<question type="description"><name><text>${xmlText(question.questionName)}</text></name></question>`
    ),
    "</quiz>",
  ].join("\n");
}

function buildReplacementXml(sourceModuleXml, plannedHtml) {
  const sourceDom = new JSDOM(sourceModuleXml, { contentType: "text/xml" });
  const sourceDocument = sourceDom.window.document;
  const sourceQuestion = Array.from(sourceDocument.querySelectorAll("quiz > question")).find(
    (question) =>
      normalizeText(question.querySelector("name > text")?.textContent) === SOURCE_QUESTION_NAME,
  );
  if (!sourceQuestion) {
    throw new Error(`Source XML question not found: ${SOURCE_QUESTION_NAME}`);
  }
  const sourceType = sourceQuestion.getAttribute("type") ?? "";
  if (`qtype_${sourceType}` !== EXPECTED_QUESTION_TYPE) {
    throw new Error(`Unexpected source question type: ${sourceType}`);
  }
  const correctAnswers = Array.from(sourceQuestion.querySelectorAll("answer[fraction='100'] > text"))
    .map((node) => normalizeText(node.textContent))
    .filter(Boolean);
  if (EXPECTED_QUESTION_TYPE === "qtype_wordselect" && correctAnswers.length === 0) {
    throw new Error("Source word-select question has no correct answer definition");
  }

  const replacement = sourceQuestion.cloneNode(true);
  replacement.querySelector(":scope > category")?.remove();
  const nameNode = replacement.querySelector("name > text");
  const questionTextNode = replacement.querySelector("questiontext > text");
  const idNumberNode = replacement.querySelector(":scope > idnumber");
  const defaultGradeNode = replacement.querySelector(":scope > defaultgrade");
  if (!nameNode || !questionTextNode) {
    throw new Error("Source XML question is missing name or question text");
  }
  nameNode.textContent = QUESTION_NAME;
  questionTextNode.replaceChildren(
    replacement.ownerDocument.createCDATASection(plannedHtml),
  );
  if (idNumberNode) {
    idNumberNode.textContent = `legacy_xml_replacement_${CMID}_${Date.now()}`;
  }
  if (DEFAULT_GRADE_OVERRIDE) {
    if (!defaultGradeNode) throw new Error("Source XML question has no default grade field");
    defaultGradeNode.textContent = DEFAULT_GRADE_OVERRIDE;
  }
  const serializedQuestion = new sourceDom.window.XMLSerializer().serializeToString(replacement);
  return {
    correctAnswers,
    moduleXml: `<?xml version="1.0" encoding="UTF-8"?>\n<quiz>\n${serializedQuestion}\n</quiz>`,
  };
}

async function getQuestionForm(context, questionId) {
  const url = `${ORIGIN}/question/bank/editquestion/question.php?returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${CMID}`)}&cmid=${CMID}&id=${questionId}`;
  const response = await context.get(url, { failOnStatusCode: false, timeout: 120_000 });
  const body = await response.text();
  if (!response.ok() || !response.url().startsWith(ORIGIN) || /id=["']userName["']/iu.test(body)) {
    throw new Error(`Question form request failed (${response.status()}) at ${response.url()}`);
  }
  const document = new JSDOM(body, { url: response.url() }).window.document;
  return {
    name: document.getElementsByName("name")[0]?.value ?? "",
    questionTextHtml: document.getElementsByName("questiontext[text]")[0]?.value ?? "",
  };
}

async function main() {
  if (!Number.isInteger(CMID) || CMID < 1 || !QUESTION_NAME || !SOURCE_QUESTION_NAME) {
    throw new Error("Missing replacement cmid, target question name, or source question name");
  }
  for (const filePath of [STORAGE_STATE_PATH, SOURCE_RENDER_PATH, PLANNED_UPDATE_PATH]) {
    if (!fs.existsSync(filePath)) throw new Error(`Missing required file: ${filePath}`);
  }

  const plannedUpdates = JSON.parse(fs.readFileSync(PLANNED_UPDATE_PATH, "utf8"));
  const planned = plannedUpdates.find(
    (candidate) => candidate.cmid === CMID && candidate.questionName === QUESTION_NAME,
  );
  if (!planned?.afterHtml || !/word-bible-question/u.test(planned.afterHtml)) {
    throw new Error(`Missing Bible design HTML for ${QUESTION_NAME}`);
  }
  const sourceRender = JSON.parse(fs.readFileSync(SOURCE_RENDER_PATH, "utf8"));
  const replacement = buildReplacementXml(sourceRender.moduleXml, planned.afterHtml);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, "replacement-question.xml"), replacement.moduleXml, "utf8");

  const before = await apiPost(
    "/render/moodle-worksheet-questions",
    { worksheetUrl: worksheetUrl() },
    "list worksheet before replacement",
  );
  const target = before.questions.find((question) => question.questionName === QUESTION_NAME);
  if (!target || target.questionType !== EXPECTED_QUESTION_TYPE) {
    throw new Error(`Target ${QUESTION_NAME} is missing or has the wrong type`);
  }
  if (before.questions.filter((question) => question.questionName === QUESTION_NAME).length !== 1) {
    throw new Error(`Target question name is not unique: ${QUESTION_NAME}`);
  }
  writeJson("preflight-backup.json", {
    cmid: CMID,
    correctAnswers: replacement.correctAnswers,
    oldQuestionId: target.questionId,
    structure: structure(before.questions),
  });

  const pageNumber = pageNumberFromLabel(target.pageLabel);
  const imported = await apiPost(
    "/render/moodle-sync-questions",
    {
      clearExisting: false,
      editUrl: worksheetUrl(),
      moduleXml: replacement.moduleXml,
      questionPageNumbers: { [QUESTION_NAME]: pageNumber },
      relaxedMatching: false,
      respectPageNumbers: true,
    },
    "import replacement question",
  );
  const importedQuestion = imported.selectedQuestionIds.find(
    (question) => question.moduleName === QUESTION_NAME,
  );
  if (!importedQuestion || importedQuestion.qid === target.questionId) {
    throw new Error("Moodle did not create a distinct replacement question");
  }
  writeJson("import-result.json", imported);

  const pageNumbers = Object.fromEntries(
    before.questions.map((question) => [question.questionName, pageNumberFromLabel(question.pageLabel)]),
  );
  const rewired = await apiPost(
    "/render/moodle-sync-questions",
    {
      clearExisting: true,
      editUrl: worksheetUrl(),
      moduleXml: buildSelectionXml(before.questions),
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
  if (
    !structureExact
    || after.questionCount !== before.questionCount
    || currentTarget?.questionId !== importedQuestion.qid
    || currentTarget.questionType !== EXPECTED_QUESTION_TYPE
  ) {
    throw new Error("Worksheet structure changed while replacing the legacy question");
  }

  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const currentForm = await getQuestionForm(context, currentTarget.questionId);
    const designApplied = /word-bible-question/u.test(currentForm.questionTextHtml)
      && !/Assistant|linear-gradient\s*\(\s*to left\s*,\s*#d1d5db/iu.test(currentForm.questionTextHtml);
    const textExact =
      comparablePromptText(currentForm.questionTextHtml) === comparablePromptText(planned.afterHtml);
    if (!designApplied || !textExact || currentForm.name !== QUESTION_NAME) {
      throw new Error("Replacement question failed content or design verification");
    }

    const cleanup = await apiPost(
      "/render/moodle-question-bank-questions/delete",
      {
        categoryValue: imported.importedCategory,
        qids: [target.questionId],
        worksheetUrl: worksheetUrl(),
      },
      "delete superseded question",
    );
    const final = await apiPost(
      "/render/moodle-worksheet-questions",
      { worksheetUrl: worksheetUrl() },
      "final worksheet verification",
    );
    const report = {
      allPassed:
        final.questionCount === before.questionCount
        && JSON.stringify(structure(final.questions)) === JSON.stringify(structure(before.questions)),
      cleanup,
      cmid: CMID,
      correctAnswers: replacement.correctAnswers,
      defaultGradeOverride: DEFAULT_GRADE_OVERRIDE || null,
      designApplied,
      newQuestionId: importedQuestion.qid,
      oldQuestionId: target.questionId,
      questionCount: final.questionCount,
      structureExact,
      textExact,
    };
    writeJson("final-report.json", report);
    console.log(JSON.stringify(report, null, 2));
    if (!report.allPassed) process.exitCode = 1;
  } finally {
    await context.dispose();
  }
}

await main();
