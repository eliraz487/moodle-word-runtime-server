import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { request } from "playwright";
import { JSDOM } from "jsdom";

const ORIGIN = "https://artzi.lms.education.gov.il";
const CMIDS = String(
  process.env.EZRA_TEACHER_ANSWER_CMIDS
    ?? "1838712,1838713,1838714,1838715,1838716,1838719,1838720,1838721",
)
  .split(",")
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isInteger(value) && value > 0);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const SOURCE_PARSED_PATH = path.resolve(
  process.env.EZRA_TEACHER_ANSWER_SOURCE
    ?? "output/qa/live/ezra-teacher-answer-fix-dry-20260715/parsed-folder.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.EZRA_TEACHER_ANSWER_OUTPUT
    ?? "output/qa/live/ezra-teacher-answer-targeted-fix-20260715",
);
const APPLY = String(process.env.EZRA_TEACHER_ANSWER_APPLY ?? "false").toLowerCase() === "true";
const ACCEPT_AUDITED_NONEMPTY =
  String(process.env.EZRA_TEACHER_ANSWER_ACCEPT_AUDITED_NONEMPTY ?? "false").toLowerCase() === "true";
const CONCURRENCY = Math.max(
  1,
  Math.min(10, Number.parseInt(process.env.EZRA_TEACHER_ANSWER_CONCURRENCY ?? "6", 10) || 6),
);

function writeJson(fileName, payload) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function htmlToText(value) {
  const document = new JSDOM(`<body>${String(value ?? "")}</body>`).window.document;
  return String(document.body.textContent ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeAnswerText(value) {
  return htmlToText(value)
    .replace(/^(?:תשובה\s+למורה|תשובת\s+מורה|תשובה|פתרון|מחוון(?:\s+למורה)?)\s*[:：-]?\s*/u, "")
    .replace(/[\s.:：;,!?؟\-–—"'״”“‘’()[\]{}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function shortText(value, maxLength = 220) {
  const text = htmlToText(value);
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function loadTeacherAnswers() {
  const parsedFolder = JSON.parse(fs.readFileSync(SOURCE_PARSED_PATH, "utf8"));
  const answers = [];
  for (const [lessonIndex, lesson] of (parsedFolder.lessons ?? []).entries()) {
    for (const page of lesson.parsedLesson?.pages ?? []) {
      for (const question of page.questions ?? []) {
        const html = String(question.raw?.teacherAnswerHtml ?? "").trim();
        const normalized = normalizeAnswerText(html);
        if (!html || !normalized) {
          continue;
        }
        answers.push({
          html,
          lessonIndex: lessonIndex + 1,
          normalized,
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          text: htmlToText(html),
        });
      }
    }
  }
  return answers;
}

function matchTeacherAnswer(responseTemplateHtml, teacherAnswers) {
  const normalized = normalizeAnswerText(responseTemplateHtml);
  if (!normalized) {
    return null;
  }

  const exactMatches = teacherAnswers.filter((answer) => answer.normalized === normalized);
  if (exactMatches.length === 1) {
    return { answer: exactMatches[0], confidence: "exact" };
  }

  if (normalized.length >= 18) {
    const containedMatches = teacherAnswers.filter((answer) =>
      answer.normalized.length >= 18
      && (answer.normalized.includes(normalized) || normalized.includes(answer.normalized)),
    );
    if (containedMatches.length === 1) {
      return { answer: containedMatches[0], confidence: "contained" };
    }
  }

  return null;
}

function worksheetEditUrl(cmid) {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`;
}

function parseEssayQuestionLinks(html, pageUrl, cmid) {
  const document = new JSDOM(html, { url: pageUrl }).window.document;
  return Array.from(document.querySelectorAll("li.activity.qtype_essayautograde"))
    .map((item) => {
      const link = item.querySelector("a[href*='/question/bank/editquestion/question.php']");
      const questionId = Number.parseInt(new URL(link?.href ?? ORIGIN).searchParams.get("id") ?? "", 10);
      return {
        cmid,
        editUrl: link?.href ?? "",
        questionId,
        questionName: String(item.querySelector(".questionname")?.textContent ?? "").replace(/\s+/gu, " ").trim(),
        questionText: String(item.querySelector(".questiontext")?.textContent ?? "").replace(/\s+/gu, " ").trim(),
      };
    })
    .filter((question) => question.editUrl && Number.isInteger(question.questionId));
}

function parseQuestionForm(html, pageUrl, question, includeDom = false) {
  const document = new JSDOM(html, { url: pageUrl }).window.document;
  const responseTemplateNode = document.querySelector("textarea[name='responsetemplate[text]']");
  const graderInfoNode = document.querySelector("textarea[name='graderinfo[text]']");
  const questionTextNode = document.querySelector("textarea[name='questiontext[text]']");
  const nameNode = document.querySelector("input[name='name']");
  const form = responseTemplateNode?.closest("form") ?? null;
  if (!responseTemplateNode || !graderInfoNode || !questionTextNode || !nameNode || !form) {
    throw new Error(`Could not parse essay form for question ${question.questionId}`);
  }

  const parsed = {
    formAction: form.action,
    graderInfoHtml: graderInfoNode.value,
    name: nameNode.value,
    questionTextHtml: questionTextNode.value,
    responseTemplateHtml: responseTemplateNode.value,
  };
  return includeDom
    ? {
        ...parsed,
        document,
        form,
        graderInfoNode,
        responseTemplateNode,
      }
    : parsed;
}

function serializeForm(form) {
  const params = new URLSearchParams();
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    if (control.disabled || !control.name) {
      continue;
    }

    const tag = control.tagName.toLowerCase();
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (type === "file" || type === "button" || type === "reset") {
      continue;
    }
    if ((type === "checkbox" || type === "radio") && !control.checked) {
      continue;
    }
    if (type === "submit" && control.name !== "submitbutton") {
      continue;
    }
    if (tag === "select" && control.multiple) {
      for (const option of control.selectedOptions) {
        params.append(control.name, option.value);
      }
      continue;
    }
    params.append(control.name, control.value ?? "");
  }
  if (!params.has("submitbutton")) {
    params.set("submitbutton", "שמירת שינויים");
  }
  return params;
}

async function mapConcurrent(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function fetchQuestionForm(context, question, includeDom = false) {
  let response = null;
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      response = await context.get(question.editUrl, {
        failOnStatusCode: false,
        timeout: 120_000,
      });
      break;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 750));
    }
  }
  if (!response) {
    throw lastError instanceof Error
      ? lastError
      : new Error(`Could not load question ${question.questionId}`);
  }
  const html = await response.text();
  if (!response.ok() || !response.url().startsWith(ORIGIN)) {
    throw new Error(`Could not load question ${question.questionId}: ${response.status()} ${response.url()}`);
  }
  const parsed = parseQuestionForm(html, response.url(), question, includeDom);
  return { ...question, ...parsed, formUrl: response.url() };
}

async function fetchCurrentQuestionVersion(context, before) {
  const worksheetResponse = await context.get(worksheetEditUrl(before.cmid), {
    failOnStatusCode: false,
    timeout: 120_000,
  });
  const worksheetHtml = await worksheetResponse.text();
  if (!worksheetResponse.ok() || !worksheetResponse.url().startsWith(ORIGIN)) {
    throw new Error(`Could not reload worksheet ${before.cmid}`);
  }
  const currentQuestion = parseEssayQuestionLinks(
    worksheetHtml,
    worksheetResponse.url(),
    before.cmid,
  ).find((question) => question.questionName === before.name);
  if (!currentQuestion) {
    throw new Error(`Could not find current version of question "${before.name}"`);
  }
  return fetchQuestionForm(context, currentQuestion);
}

async function verifyQuestion(context, before, expectedGraderInfoHtml) {
  let refreshed = null;
  let checks = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    refreshed = await fetchCurrentQuestionVersion(context, before);
    checks = {
      graderInfoExact: refreshed.graderInfoHtml === expectedGraderInfoHtml,
      nameExact: refreshed.name === before.name,
      questionTextExact: refreshed.questionTextHtml === before.questionTextHtml,
      responseTemplateCleared: !refreshed.responseTemplateHtml.trim(),
    };
    if (Object.values(checks).every(Boolean)) {
      return {
        checks,
        currentQuestionId: refreshed.questionId,
        ok: true,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 750));
  }
  return {
    checks,
    currentQuestionId: refreshed?.questionId ?? null,
    ok: false,
  };
}

async function applyQuestionFix(context, question) {
  const editableQuestion = await fetchQuestionForm(context, question, true);
  if (editableQuestion.responseTemplateHtml !== question.responseTemplateHtml) {
    throw new Error(`Question ${question.questionId} response template changed after preflight`);
  }

  const currentGrader = String(editableQuestion.graderInfoHtml ?? "").trim();
  const answerHtml = String(question.responseTemplateHtml ?? "").trim();
  const expectedGrader = currentGrader
    ? normalizeAnswerText(currentGrader).includes(normalizeAnswerText(answerHtml))
      ? currentGrader
      : `${currentGrader}\n<hr>\n${answerHtml}`
    : answerHtml;

  editableQuestion.responseTemplateNode.value = "";
  editableQuestion.graderInfoNode.value = expectedGrader;
  const payload = serializeForm(editableQuestion.form);
  const response = await context.post(editableQuestion.formAction, {
    data: payload.toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    maxRedirects: 10,
  });
  const body = await response.text();
  fs.writeFileSync(
    path.join(OUTPUT_DIR, `post-response-question-${question.questionId}.html`),
    body,
    "utf8",
  );
  if (!response.ok() || !response.url().startsWith(ORIGIN) || /lgn\.edu\.gov\.il|id=["']userName["']/iu.test(body)) {
    throw new Error(`Question ${question.questionId} update failed: ${response.status()} ${response.url()}`);
  }

  const verification = await verifyQuestion(context, editableQuestion, expectedGrader);
  if (!verification.ok) {
    const responseDocument = new JSDOM(body).window.document;
    const formErrors = Array.from(
      responseDocument.querySelectorAll(".error, .invalid-feedback, [data-fieldtype] .form-control-feedback"),
    )
      .map((node) => String(node.textContent ?? "").replace(/\s+/gu, " ").trim())
      .filter(Boolean);
    throw new Error(
      `Question ${question.questionId} verification failed: ${JSON.stringify(verification.checks)}; formErrors=${JSON.stringify(formErrors)}`,
    );
  }
  return verification;
}

async function main() {
  if (!fs.existsSync(STORAGE_STATE_PATH)) {
    throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
  }
  if (!fs.existsSync(SOURCE_PARSED_PATH)) {
    throw new Error(`Missing parsed Ezra source: ${SOURCE_PARSED_PATH}`);
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const teacherAnswers = loadTeacherAnswers();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const worksheetQuestions = [];
    for (const cmid of CMIDS) {
      const response = await context.get(worksheetEditUrl(cmid), { failOnStatusCode: false });
      const html = await response.text();
      if (!response.ok() || !response.url().startsWith(ORIGIN)) {
        throw new Error(`Could not load worksheet ${cmid}: ${response.status()} ${response.url()}`);
      }
      worksheetQuestions.push(...parseEssayQuestionLinks(html, response.url(), cmid));
    }

    const forms = await mapConcurrent(
      worksheetQuestions,
      CONCURRENCY,
      (question) => fetchQuestionForm(context, question),
    );
    const candidates = forms
      .filter((question) => question.responseTemplateHtml.trim())
      .map((question) => ({
        ...question,
        match:
          matchTeacherAnswer(question.responseTemplateHtml, teacherAnswers)
          ?? (ACCEPT_AUDITED_NONEMPTY
            ? { answer: null, confidence: "audited-nonempty" }
            : null),
      }));
    const matched = candidates.filter((candidate) => candidate.match);
    const unmatched = candidates.filter((candidate) => !candidate.match);

    const report = {
      apply: APPLY,
      cmids: CMIDS,
      counts: {
        essayQuestions: forms.length,
        matchedTeacherAnswers: matched.length,
        nonEmptyGraderInfo: forms.filter((question) => question.graderInfoHtml.trim()).length,
        nonEmptyResponseTemplates: candidates.length,
        sourceTeacherAnswers: teacherAnswers.length,
        unmatchedResponseTemplates: unmatched.length,
      },
      generatedAt: new Date().toISOString(),
      matched: matched.map((candidate) => ({
        cmid: candidate.cmid,
        confidence: candidate.match.confidence,
        graderInfoLength: candidate.graderInfoHtml.length,
        questionId: candidate.questionId,
        questionName: candidate.name,
        questionTextHash: sha256(candidate.questionTextHtml),
        responseTemplatePreview: shortText(candidate.responseTemplateHtml),
        source: candidate.match.answer
          ? {
              lessonIndex: candidate.match.answer.lessonIndex,
              pageNumber: candidate.match.answer.pageNumber,
              questionNumber: candidate.match.answer.questionNumber,
            }
          : null,
      })),
      unmatched: unmatched.map((candidate) => ({
        cmid: candidate.cmid,
        graderInfoLength: candidate.graderInfoHtml.length,
        questionId: candidate.questionId,
        questionName: candidate.name,
        responseTemplatePreview: shortText(candidate.responseTemplateHtml),
      })),
      updates: [],
    };
    writeJson(APPLY ? "pre-apply-report.json" : "audit-report.json", report);

    if (!APPLY) {
      console.log(JSON.stringify(report.counts, null, 2));
      return;
    }
    if (unmatched.length > 0) {
      throw new Error(`Refusing to apply with ${unmatched.length} unmatched response templates`);
    }

    for (const [index, candidate] of matched.entries()) {
      console.log(`update ${index + 1}/${matched.length}: question=${candidate.questionId}`);
      const verification = await applyQuestionFix(context, candidate);
      report.updates.push({
        cmid: candidate.cmid,
        questionId: candidate.questionId,
        verification,
      });
      writeJson("apply-progress.json", report);
    }

    report.completedAt = new Date().toISOString();
    report.allPassed = report.updates.length === matched.length
      && report.updates.every((update) => update.verification.ok);
    writeJson("final-verification.json", report);
    console.log(JSON.stringify({ allPassed: report.allPassed, updated: report.updates.length }, null, 2));
    if (!report.allPassed) {
      process.exitCode = 1;
    }
  } finally {
    await context.dispose();
  }
}

await main();
