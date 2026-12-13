import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const COURSE_ID = "16829";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const APPLY = String(process.env.HEMED_CORRECTIONS_APPLY ?? "false").toLowerCase() === "true";
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.HEMED_CORRECTIONS_CONCURRENCY ?? "8", 10) || 8,
);
const CATEGORY_FILTER = normalizeText(process.env.HEMED_CORRECTIONS_CATEGORY ?? "");
const UNIT_FILTER = normalizeText(process.env.HEMED_CORRECTIONS_UNIT ?? "");
const CMID_FILTER = normalizeText(process.env.HEMED_CORRECTIONS_CMID ?? "");
const STRUCTURE_ONLY = String(
  process.env.HEMED_CORRECTIONS_STRUCTURE_ONLY ?? "false",
).toLowerCase() === "true";
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_CORRECTIONS_OUTPUT
    ?? `output/qa/live/hemed-course-corrections-${new Date().toISOString().slice(0, 10)}`,
);
const MANIFEST_PATH = path.resolve(
  process.env.HEMED_CORRECTIONS_MANIFEST
    ?? "output/qa/live/hemed-course-corrections-manifest.json",
);

const CATEGORY_SECTIONS = [
  { name: "מדרש", sectionId: "215331" },
  { name: "סיפור קצר", sectionId: "215332" },
  { name: "שירה מודרנית", sectionId: "215333" },
  { name: "שירת ימי הביניים", sectionId: "215334" },
  { name: "ביאליק", sectionId: "215335" },
  { name: "עגנון", sectionId: "215336" },
  { name: "מחזה", sectionId: "215337" },
  { name: "ספר קריאה", sectionId: "215338" },
];

const PROTECTED_TITLES = [
  "הלל על גג בית המדרש",
  "רבי שמעון והמכוער",
  "בתו של ר' עקיבא",
  "בתו של רבי עקיבא",
  "חיזו בטטה",
  "המפתח",
  "גאווה",
  "אחדים אוהבים שירה",
  "אחותי",
  "תהילה",
];

const REFERENCE_CMIDS = {
  introAnalysis: "1830912",
  reflectionOrSummary: "1830955",
  reflectionWithAi: "1830950",
  reflectionWithoutAi: "1831440",
  video: "1831404",
};

const REVIEW_OPTION_NAMES = [
  "attemptduring",
  "correctnessduring",
  "maxmarksduring",
  "marksduring",
  "specificfeedbackduring",
  "generalfeedbackduring",
  "rightanswerduring",
  "overallfeedbackduring",
  "attemptimmediately",
  "correctnessimmediately",
  "maxmarksimmediately",
  "marksimmediately",
  "specificfeedbackimmediately",
  "generalfeedbackimmediately",
  "rightanswerimmediately",
  "overallfeedbackimmediately",
  "attemptopen",
  "correctnessopen",
  "maxmarksopen",
  "marksopen",
  "specificfeedbackopen",
  "generalfeedbackopen",
  "rightansweropen",
  "overallfeedbackopen",
  "attemptclosed",
  "correctnessclosed",
  "maxmarksclosed",
  "marksclosed",
  "specificfeedbackclosed",
  "generalfeedbackclosed",
  "rightanswerclosed",
  "overallfeedbackclosed",
];

if (!fs.existsSync(STORAGE_STATE_PATH)) {
  throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
}

function normalizeText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function htmlText(value) {
  const dom = new JSDOM(`<body>${String(value ?? "")}</body>`);
  try {
    return normalizeText(dom.window.document.body.textContent);
  } finally {
    dom.window.close();
  }
}

function assertAuthenticated(responseUrl, body) {
  const hostname = new URL(responseUrl).hostname;
  if (
    hostname !== new URL(ORIGIN).hostname
    || /lgn\.edu\.gov\.il|id=["']userName["']|name=["']SAMLRequest["']/iu.test(body)
  ) {
    throw new Error(`Moodle session is not authenticated: ${responseUrl}`);
  }
}

async function fetchDocument(context, url) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await context.get(url, {
        failOnStatusCode: false,
        timeout: 120_000,
      });
      const body = await response.text();
      assertAuthenticated(response.url(), body);
      if (response.ok()) {
        const dom = new JSDOM(body, { url: response.url() });
        return {
          body,
          document: dom.window.document,
          dom,
          url: response.url(),
        };
      }
      lastError = new Error(`HTTP ${response.status()} ${url}`);
      if (![502, 503, 504].includes(response.status())) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 750));
    }
  }
  throw lastError ?? new Error(`Could not load ${url}`);
}

function closePage(page) {
  page?.dom?.window?.close();
}

async function mapConcurrent(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function runWorker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        results[index] = {
          error: sanitizeError(error),
          ok: false,
        };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
}

function sanitizeError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .split(/\r?\n/u)[0]
    .replace(/(MoodleSession|MDL_SSP_AuthToken|MDL_SSP_SessID|TS01ce75c0)=[^;\s]+/giu, "$1=[redacted]");
}

function isProtectedUnit(categoryName, title) {
  if (categoryName === "מדרש") return "כל יחידות המדרש מוגנות";
  if (/לא\s+להעברה/u.test(title)) return "שם היחידה מסומן 'לא להעברה'";
  const protectedTitle = PROTECTED_TITLES.find((value) => title.includes(value));
  return protectedTitle ? `היחידה מוגנת לפי המסמך: ${protectedTitle}` : null;
}

function extractUnits(documentValue, categoryName) {
  const units = [];
  for (const heading of documentValue.querySelectorAll("h3.sectionname")) {
    const title = normalizeText(heading.textContent);
    const section = heading.closest("li.course-section, section.course-section");
    if (!section || title === categoryName) continue;

    const worksheets = [];
    const seen = new Set();
    for (const anchor of section.querySelectorAll("a[href*='/mod/moeworksheets/view.php?id=']")) {
      const cmid = new URL(anchor.href).searchParams.get("id")?.trim() ?? "";
      if (!cmid || seen.has(cmid)) continue;
      seen.add(cmid);
      worksheets.push({
        cmid,
        activityName: normalizeText(anchor.textContent).replace(/\s+דפי עבודה$/u, ""),
      });
    }

    const books = Array.from(section.querySelectorAll("a[href*='/mod/book/view.php?id=']"))
      .map((anchor) => ({
        cmid: new URL(anchor.href).searchParams.get("id")?.trim() ?? "",
        activityName: normalizeText(anchor.textContent),
      }))
      .filter((item) => item.cmid);

    units.push({
      books,
      categoryName,
      protectedReason: isProtectedUnit(categoryName, title),
      title,
      worksheets,
    });
  }
  return units;
}

function fieldValue(documentValue, name) {
  const field = documentValue.querySelector(`[name='${name}']`);
  return field?.value ?? field?.getAttribute("value") ?? "";
}

function fieldState(documentValue, name) {
  const controls = Array.from(documentValue.querySelectorAll(`[name='${name}']`));
  const select = controls.find((control) => control.tagName === "SELECT");
  if (select) return { kind: "value", value: select.value };
  const radios = controls.filter((control) => control.getAttribute("type") === "radio");
  if (radios.length > 0) {
    return { kind: "value", value: radios.find((control) => control.checked)?.value ?? "" };
  }
  const checkbox = controls.find((control) => control.getAttribute("type") === "checkbox");
  if (checkbox) return { kind: "checked", value: Boolean(checkbox.checked) };
  const input = controls.find((control) => control.getAttribute("type") !== "hidden")
    ?? controls[0];
  return input ? { kind: "value", value: input.value ?? "" } : null;
}

function classifyWorksheet(name, introHtml) {
  const text = normalizeText(`${name} ${htmlText(introHtml)}`);
  let lessonType = "unknown";
  if (/הגרלת\s+שאלה\s+מסכמת/u.test(text)) lessonType = "random-summary";
  else if (/שאל(?:ה|ת)\s+(?:מסכמת|בגרות)/u.test(text)) lessonType = "summary";
  else if (/הדהוד/u.test(text)) lessonType = "reflection";
  else if (/עיון\s+וניתוח/u.test(text)) lessonType = "analysis";
  else if (/הקדמה\s+ומבוא/u.test(text)) lessonType = "intro";

  const withAi = /שני\s+מסלולי\s+בחירה|באמצעות\s+כלי\s+בינה|(?:עם|בעזרת)\s+(?:AI|בינה\s+מלאכותית)/iu.test(text);
  const withoutAi = !withAi && /ללא\s+(?:AI|בינה\s+מלאכותית)/iu.test(text);
  return { lessonType, text, withAi, withoutAi };
}

function serializeForm(form) {
  const params = new URLSearchParams();
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    if (!control.name || control.disabled) continue;
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (["file", "button", "reset"].includes(type)) continue;
    if ((type === "checkbox" || type === "radio") && !control.checked) continue;
    if (type === "submit" && control.name !== "submitbutton") continue;
    if (control.tagName === "SELECT" && control.multiple) {
      for (const option of control.selectedOptions) params.append(control.name, option.value);
      continue;
    }
    params.append(control.name, control.value ?? "");
  }
  if (!params.has("submitbutton")) params.set("submitbutton", "שמירת שינויים");
  return params;
}

function setControlState(documentValue, name, state) {
  if (!state) return false;
  const controls = Array.from(documentValue.querySelectorAll(`[name='${name}']`));
  if (controls.length === 0) return false;
  if (state.kind === "checked") {
    const checkbox = controls.find((control) => control.getAttribute("type") === "checkbox");
    if (!checkbox) return false;
    checkbox.checked = Boolean(state.value);
    checkbox.removeAttribute("disabled");
    return true;
  }
  const select = controls.find((control) => control.tagName === "SELECT");
  if (select) {
    select.value = String(state.value);
    select.removeAttribute("disabled");
    for (const option of select.querySelectorAll("option")) {
      option.selected = option.value === String(state.value);
    }
    return true;
  }
  const radios = controls.filter((control) => control.getAttribute("type") === "radio");
  if (radios.length > 0) {
    for (const radio of radios) {
      radio.checked = radio.value === String(state.value);
      radio.removeAttribute("disabled");
    }
    return true;
  }
  const input = controls.find((control) => control.getAttribute("type") !== "hidden")
    ?? controls[0];
  input.value = String(state.value);
  input.setAttribute("value", String(state.value));
  input.removeAttribute("disabled");
  return true;
}

function replaceSummaryBadge(introHtml) {
  return String(introHtml ?? "")
    .replace(/שאלת\s+בגרות/gu, "שאלה מסכמת")
    .replace(/שאלת\s+מסכמת/gu, "שאלה מסכמת");
}

function parseModuleForm(page, worksheet) {
  const form = page.document.querySelector("form.mform[action='modedit.php']");
  if (!form) throw new Error(`Module form was not found for ${worksheet.cmid}`);
  const name = normalizeText(fieldValue(page.document, "name")) || worksheet.activityName;
  const introHtml = fieldValue(page.document, "introeditor[text]");
  const classification = classifyWorksheet(name, introHtml);
  return { classification, form, introHtml, name, page, worksheet };
}

function desiredModuleChanges(parsed, references) {
  const { lessonType, withAi } = parsed.classification;
  const desired = new Map();
  const sourceNames = [];
  if (["intro", "analysis"].includes(lessonType)) {
    sourceNames.push("attempts", "preferredbehaviour");
    for (const name of sourceNames) {
      desired.set(name, fieldState(references.introAnalysis.document, name));
    }
  }
  if (["reflection", "summary", "random-summary"].includes(lessonType)) {
    sourceNames.push(
      "attempts",
      "preferredbehaviour",
      "completion",
      "completionattemptsexhausted",
      "completionminattempts",
      ...REVIEW_OPTION_NAMES,
    );
    for (const name of sourceNames) {
      desired.set(name, fieldState(references.reflectionOrSummary.document, name));
    }
  }
  if (withAi) {
    desired.set("browsersecurity", fieldState(references.reflectionWithAi.document, "browsersecurity"));
  }
  const introHtml = ["summary", "random-summary"].includes(lessonType)
    ? replaceSummaryBadge(parsed.introHtml)
    : parsed.introHtml;
  return { desired, introHtml };
}

function moduleSnapshot(parsed, names) {
  return Object.fromEntries(names.map((name) => [name, fieldState(parsed.page.document, name)]));
}

async function postForm(context, form) {
  const response = await context.post(form.action, {
    data: serializeForm(form).toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    maxRedirects: 10,
    timeout: 120_000,
  });
  const body = await response.text();
  assertAuthenticated(response.url(), body);
  if (!response.ok()) throw new Error(`Form update failed: HTTP ${response.status()} ${response.url()}`);
}

async function auditOrFixModule(context, item, references) {
  const editUrl = `${ORIGIN}/course/modedit.php?update=${item.worksheet.cmid}&return=1`;
  const beforePage = await fetchDocument(context, editUrl);
  const beforeParsed = parseModuleForm(beforePage, item.worksheet);
  const target = desiredModuleChanges(beforeParsed, references);
  const names = [...target.desired.keys()];
  const before = moduleSnapshot(beforeParsed, names);
  const changes = [];
  for (const [name, desiredState] of target.desired) {
    const currentState = fieldState(beforeParsed.page.document, name);
    if (JSON.stringify(currentState) !== JSON.stringify(desiredState)) {
      changes.push({ after: desiredState, before: currentState, field: name });
    }
  }
  if (target.introHtml !== beforeParsed.introHtml) {
    changes.push({ field: "introeditor[text]", issue: "summary-badge" });
  }

  if (APPLY && changes.length > 0) {
    for (const [name, state] of target.desired) setControlState(beforeParsed.page.document, name, state);
    const introNode = beforeParsed.page.document.querySelector("textarea[name='introeditor[text]']");
    if (introNode) introNode.value = target.introHtml;
    await postForm(context, beforeParsed.form);
  }

  const afterPage = APPLY && changes.length > 0
    ? await fetchDocument(context, editUrl)
    : beforePage;
  const afterParsed = afterPage === beforePage
    ? beforeParsed
    : parseModuleForm(afterPage, item.worksheet);
  const after = moduleSnapshot(afterParsed, names);
  const badgeOk = !["summary", "random-summary"].includes(beforeParsed.classification.lessonType)
    || !/שאלת\s+(?:בגרות|מסכמת)/u.test(htmlText(afterParsed.introHtml));
  const settingsOk = [...target.desired].every(
    ([name, state]) => JSON.stringify(after[name]) === JSON.stringify(state),
  );
  const result = {
    after,
    applied: APPLY && changes.length > 0,
    before,
    changes,
    classification: beforeParsed.classification,
    cmid: item.worksheet.cmid,
    name: beforeParsed.name,
    ok: !APPLY || (badgeOk && settingsOk),
    unit: item.unit.title,
  };
  if (afterPage !== beforePage) closePage(afterPage);
  closePage(beforePage);
  return result;
}

function parseQuestionLinks(page, cmid) {
  return Array.from(page.document.querySelectorAll("li.activity[class*='qtype_']"))
    .map((item, index) => {
      const link = item.querySelector("a[href*='/question/bank/editquestion/question.php']");
      const editUrl = link?.href ?? "";
      return {
        cmid,
        editUrl,
        name: normalizeText(item.querySelector(".questionname")?.textContent),
        order: index + 1,
        qtype: Array.from(item.classList).find((value) => value.startsWith("qtype_")) ?? "",
      };
    })
    .filter((question) => question.editUrl);
}

function parseQuestionForm(page, question) {
  const questionTextNode = page.document.querySelector("textarea[name='questiontext[text]']");
  const form = questionTextNode?.closest("form");
  if (!form || !questionTextNode) throw new Error(`Question form was not found: ${question.editUrl}`);
  return { form, page, question, questionTextNode };
}

function meaningfulQuestionText(value) {
  return htmlText(value)
    .replace(/^\d+[.)]?\s*/u, "")
    .replace(/^[א-ת][.)]\s*/u, "")
    .trim();
}

async function auditOrFixQuestion(context, target) {
  const beforePage = await fetchDocument(context, target.question.editUrl);
  const parsed = parseQuestionForm(beforePage, target.question);
  const desired = new Map([
    ["responsefieldlines", { kind: "value", value: "20" }],
    ["responseformat", { kind: "value", value: "editor" }],
  ]);
  if (target.question.qtype === "qtype_essayautograde") {
    desired.set("enableautograde", { kind: "value", value: "0" });
  }
  const before = Object.fromEntries([...desired.keys()].map((name) => [name, fieldState(beforePage.document, name)]));
  const changes = [...desired]
    .filter(([name, state]) => JSON.stringify(before[name]) !== JSON.stringify(state))
    .map(([name, state]) => ({ after: state, before: before[name], field: name }));
  if (APPLY && changes.length > 0) {
    for (const [name, state] of desired) setControlState(beforePage.document, name, state);
    await postForm(context, parsed.form);
  }
  let currentQuestion = target.question;
  if (APPLY && changes.length > 0) {
    const worksheetPage = await fetchDocument(
      context,
      `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${target.question.cmid}`,
    );
    const currentQuestions = parseQuestionLinks(worksheetPage, target.question.cmid);
    currentQuestion = currentQuestions.find((question) =>
      question.order === target.question.order
      && question.qtype === target.question.qtype,
    ) ?? currentQuestions.find((question) =>
      question.name === target.question.name
      && question.qtype === target.question.qtype,
    ) ?? target.question;
    closePage(worksheetPage);
  }
  const afterPage = APPLY && changes.length > 0
    ? await fetchDocument(context, currentQuestion.editUrl)
    : beforePage;
  const after = Object.fromEntries([...desired.keys()].map((name) => [name, fieldState(afterPage.document, name)]));
  const result = {
    after,
    applied: APPLY && changes.length > 0,
    before,
    changes,
    cmid: target.question.cmid,
    lessonType: target.module.classification.lessonType,
    name: target.question.name,
    ok: !APPLY || [...desired].every(([name, state]) => JSON.stringify(after[name]) === JSON.stringify(state)),
    order: target.question.order,
    possibleMissingPrompt: meaningfulQuestionText(fieldValue(beforePage.document, "questiontext[text]")).length < 12,
    qtype: target.question.qtype,
    unit: target.module.unit,
  };
  if (afterPage !== beforePage) closePage(afterPage);
  closePage(beforePage);
  return result;
}

async function auditWorksheetStructure(context, moduleResult) {
  const page = await fetchDocument(
    context,
    `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${moduleResult.cmid}`,
  );
  const questions = parseQuestionLinks(page, moduleResult.cmid);
  const questionNames = questions.map((question) => question.name);
  const detailTargets = questions.filter((question) =>
    question.qtype === "qtype_description"
    || question.qtype === "qtype_gapselect",
  );
  const questionDetails = await mapConcurrent(
    detailTargets,
    Math.min(3, CONCURRENCY),
    async (question) => {
      const questionPage = await fetchDocument(context, question.editUrl);
      try {
        return {
          name: question.name,
          qtype: question.qtype,
          questionText: fieldValue(questionPage.document, "questiontext[text]"),
        };
      } finally {
        closePage(questionPage);
      }
    },
  );
  const validQuestionDetails = questionDetails.filter((detail) => detail && !detail.error);
  const questionTexts = validQuestionDetails.map((detail) => htmlText(detail.questionText));
  const hasReliabilityQuestion = questionNames.some((name) => /אמינות/u.test(name))
    || validQuestionDetails.some((detail) =>
      detail.qtype === "qtype_gapselect"
      && /ללא\s+שימוש\s+בבינה\s+מלאכותית|אין\s+להשתמש\s+בכלי\s+בינה/u.test(
        htmlText(detail.questionText),
      ),
    );
  const hasRubric = questionNames.some((name) => /מחוון/u.test(name))
    || questionTexts.some((text) =>
      /מחוון\s+(?:לשאלת|למשימת)\s+הדהוד/u.test(text)
      || (/רמה\s+גבוהה/u.test(text) && /רמה\s+בינונית/u.test(text) && /רמה\s+התחלתית/u.test(text)),
    );
  const result = {
    auditErrors: questionDetails.filter((detail) => detail?.error),
    hasReliabilityQuestion,
    hasRubric,
    module: moduleResult,
    questions,
  };
  closePage(page);
  return result;
}

async function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const references = {};
    for (const [name, cmid] of Object.entries(REFERENCE_CMIDS)) {
      references[name] = await fetchDocument(
        context,
        `${ORIGIN}/course/modedit.php?update=${cmid}&return=1`,
      );
    }

    const units = fs.existsSync(MANIFEST_PATH)
      ? JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")).units
      : [];
    if (units.length === 0) {
      for (const category of CATEGORY_SECTIONS) {
        const page = await fetchDocument(
          context,
          `${ORIGIN}/course/view.php?id=${COURSE_ID}&sectionid=${category.sectionId}`,
        );
        units.push(...extractUnits(page.document, category.name));
        closePage(page);
      }
    }

    const protectedUnits = units.filter((unit) => unit.protectedReason);
    const allowedUnits = units.filter((unit) =>
      !unit.protectedReason
      && (!CATEGORY_FILTER || unit.categoryName === CATEGORY_FILTER)
      && (!UNIT_FILTER || unit.title.includes(UNIT_FILTER)),
    );
    if (allowedUnits.length === 0) {
      throw new Error(`No allowed units matched category='${CATEGORY_FILTER}' unit='${UNIT_FILTER}'`);
    }
    const worksheetTargets = allowedUnits.flatMap((unit) =>
      unit.worksheets
        .filter((worksheet) => !CMID_FILTER || worksheet.cmid === CMID_FILTER)
        .map((worksheet) => ({ unit, worksheet })),
    );
    if (worksheetTargets.length === 0) {
      throw new Error(`No worksheets matched cmid='${CMID_FILTER}'`);
    }

    const moduleResults = await mapConcurrent(
      worksheetTargets,
      CONCURRENCY,
      async (item, index) => {
        const result = await auditOrFixModule(context, item, references);
        if ((index + 1) % 50 === 0 || index + 1 === worksheetTargets.length) {
          console.log(`[modules] ${index + 1}/${worksheetTargets.length}`);
        }
        return result;
      },
    );
    const validModuleResults = moduleResults.filter((result) => result && !result.error);
    const moduleFailures = moduleResults.filter((result) => result?.error || !result?.ok);

    const structures = await mapConcurrent(
      validModuleResults.filter((module) => ["reflection", "summary", "random-summary"].includes(module.classification.lessonType)),
      CONCURRENCY,
      (module) => auditWorksheetStructure(context, module),
    );
    const validStructures = structures.filter((result) => result && !result.error);
    const questionTargets = STRUCTURE_ONLY
      ? []
      : validStructures.flatMap((structure) =>
        structure.questions
          .filter((question) => ["qtype_essay", "qtype_essayautograde"].includes(question.qtype))
          .map((question) => ({ module: structure.module, question })),
      );
    const questionResults = await mapConcurrent(
      questionTargets,
      CONCURRENCY,
      async (target, index) => {
        const result = await auditOrFixQuestion(context, target);
        if ((index + 1) % 50 === 0 || index + 1 === questionTargets.length) {
          console.log(`[questions] ${index + 1}/${questionTargets.length}`);
        }
        return result;
      },
    );

    const structureIssues = validStructures.flatMap((structure) => {
      const issues = [];
      const type = structure.module.classification.lessonType;
      const withoutAi = structure.module.classification.withoutAi;
      if (type === "reflection" && withoutAi && !structure.hasReliabilityQuestion) {
        issues.push({ cmid: structure.module.cmid, issue: "missing-reliability-question", name: structure.module.name, unit: structure.module.unit });
      }
      if (type === "reflection" && !structure.hasRubric) {
        issues.push({ cmid: structure.module.cmid, issue: "missing-rubric", name: structure.module.name, unit: structure.module.unit });
      }
      if (structure.auditErrors.length > 0) {
        issues.push({
          cmid: structure.module.cmid,
          errors: structure.auditErrors,
          issue: "structure-audit-error",
          name: structure.module.name,
          unit: structure.module.unit,
        });
      }
      return issues;
    });

    const report = {
      apply: APPLY,
      counts: {
        allowedUnits: allowedUnits.length,
        moduleChanges: validModuleResults.reduce((sum, result) => sum + result.changes.length, 0),
        moduleFailures: moduleFailures.length,
        protectedUnits: protectedUnits.length,
        questionChanges: questionResults.filter((result) => !result.error).reduce((sum, result) => sum + result.changes.length, 0),
        questionFailures: questionResults.filter((result) => result.error || !result.ok).length,
        structureIssues: structureIssues.length,
        worksheets: worksheetTargets.length,
      },
      generatedAt: new Date().toISOString(),
      filters: {
        category: CATEGORY_FILTER,
        cmid: CMID_FILTER,
        structureOnly: STRUCTURE_ONLY,
        unit: UNIT_FILTER,
      },
      moduleResults,
      protectedUnits: protectedUnits.map((unit) => ({ category: unit.categoryName, reason: unit.protectedReason, title: unit.title, worksheets: unit.worksheets.length })),
      questionResults,
      structureIssues,
      units: allowedUnits.map((unit) => ({ books: unit.books, category: unit.categoryName, title: unit.title, worksheets: unit.worksheets.length })),
    };
    const reportPath = path.join(OUTPUT_DIR, APPLY ? "after-apply.json" : "dry-run.json");
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({ reportPath, ...report.counts }, null, 2));
    if (moduleFailures.length > 0 || report.counts.questionFailures > 0) process.exitCode = 2;
    for (const page of Object.values(references)) closePage(page);
  } finally {
    await context.dispose();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
