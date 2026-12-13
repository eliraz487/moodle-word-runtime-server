import fs from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const APPLY = String(process.env.HEMED_STRUCTURE_APPLY ?? "false").toLowerCase() === "true";
const CMID_FILTERS = new Set(
  String(process.env.HEMED_STRUCTURE_CMID ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.HEMED_STRUCTURE_CONCURRENCY ?? "2", 10) || 2,
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const MANIFEST_PATH = path.resolve(
  process.env.HEMED_CORRECTIONS_MANIFEST
    ?? "output/qa/live/hemed-course-corrections-manifest.json",
);
const AUDIT_ROOT = path.resolve(
  process.env.HEMED_CORRECTIONS_AUDIT_ROOT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19",
);
const REFERENCE_XML_PATH = path.resolve(
  process.env.HEMED_REFERENCE_XML
    ?? path.join(AUDIT_ROOT, "reference", "1831440-questions.xml"),
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_STRUCTURE_OUTPUT
    ?? path.join(AUDIT_ROOT, "reflection-structure-fix"),
);

const SOURCE_RESTORES = new Map([
  ["1831768", "1831797"],
  ["1831444", "1831342"],
]);

const CUSTOM_RUBRIC_CMIDS = new Set(["1831044", "1831801", "1831691"]);
const GENERIC_RUBRIC_CMIDS = new Set(["1832200", "1832201", "1832202", "1832241"]);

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

function sanitizeError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .split(/\r?\n/u)[0]
    .replace(
      /(MoodleSession|MDL_SSP_AuthToken|MDL_SSP_SessID|TS01ce75c0)=[^;\s]+/giu,
      "$1=[redacted]",
    );
}

function writeJson(fileName, payload) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUTPUT_DIR, fileName),
    `${JSON.stringify(payload, null, 2)}\n`,
    "utf8",
  );
}

function safeFileName(value) {
  return String(value).replace(/[^a-zA-Z0-9._-]+/gu, "-");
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
        results[index] = { error: sanitizeError(error), ok: false };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
}

function findFiles(directory, fileName) {
  if (!fs.existsSync(directory)) return [];
  const matches = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) matches.push(...findFiles(fullPath, fileName));
    else if (entry.name === fileName) matches.push(fullPath);
  }
  return matches;
}

function loadStructureIssues() {
  const reports = findFiles(AUDIT_ROOT, "dry-run.json")
    .filter((filePath) => /structure-category-/u.test(filePath));
  const byKey = new Map();
  for (const reportPath of reports) {
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    for (const issue of report.structureIssues ?? []) {
      if (!issue?.cmid || !issue?.issue) continue;
      byKey.set(`${issue.cmid}|${issue.issue}`, {
        cmid: String(issue.cmid),
        issue: String(issue.issue),
        name: String(issue.name ?? ""),
        unit: String(issue.unit ?? ""),
      });
    }
  }
  return [...byKey.values()];
}

function buildProtectionIndex() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const allowed = new Map();
  const protectedCmids = new Map();
  for (const unit of manifest.units ?? []) {
    for (const worksheet of unit.worksheets ?? []) {
      const cmid = String(worksheet.cmid ?? "");
      if (!cmid) continue;
      const metadata = {
        activityName: worksheet.activityName ?? "",
        category: unit.categoryName ?? "",
        unit: unit.title ?? "",
      };
      if (unit.protectedReason) {
        protectedCmids.set(cmid, { ...metadata, reason: unit.protectedReason });
      } else if (!allowed.has(cmid)) {
        allowed.set(cmid, metadata);
      }
    }
  }
  return { allowed, protectedCmids };
}

function assertTargetAllowed(cmid, protection) {
  if (protection.protectedCmids.has(cmid)) {
    const target = protection.protectedCmids.get(cmid);
    throw new Error(`Protected worksheet ${cmid}: ${target.unit} (${target.reason})`);
  }
  if (!protection.allowed.has(cmid)) {
    throw new Error(`Worksheet ${cmid} is not in the approved Hemed target manifest`);
  }
}

function worksheetUrl(cmid) {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`;
}

async function apiPost(pathname, payload, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`${API_BASE}${pathname}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(900_000),
      });
      const body = await response.text();
      if (response.ok) return body.trim() ? JSON.parse(body) : null;
      lastError = new Error(`${label} failed (${response.status}): ${body}`);
      if (![429, 502, 503, 504].includes(response.status)) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
  }
  throw lastError ?? new Error(`${label} failed`);
}

async function listQuestions(cmid) {
  return apiPost(
    "/render/moodle-worksheet-questions",
    { worksheetUrl: worksheetUrl(cmid) },
    `List questions ${cmid}`,
  );
}

async function listContentPages(cmid) {
  return apiPost(
    "/render/moodle-worksheet-content-pages",
    { worksheetUrl: worksheetUrl(cmid) },
    `List content pages ${cmid}`,
  );
}

function pageNumberFromLabel(value) {
  const result = Number.parseInt(String(value ?? "").match(/\d+/u)?.[0] ?? "", 10);
  if (!Number.isInteger(result) || result < 1) {
    throw new Error(`Invalid worksheet page label: ${value}`);
  }
  return result;
}

function questionStructure(questions) {
  return questions.map((question) => ({
    order: question.order,
    page: pageNumberFromLabel(question.pageLabel),
    qid: question.questionId,
    type: question.questionType,
    name: question.questionName,
  }));
}

function assertAuthenticated(responseUrl, body) {
  if (
    new URL(responseUrl).hostname !== new URL(ORIGIN).hostname
    || /lgn\.edu\.gov\.il|id=["']userName["']|name=["']SAMLRequest["']/iu.test(body)
  ) {
    throw new Error(`Moodle session is not authenticated: ${responseUrl}`);
  }
}

async function fetchDocument(context, url) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await context.get(url, { failOnStatusCode: false, timeout: 120_000 });
      const body = await response.text();
      assertAuthenticated(response.url(), body);
      if (response.ok()) {
        const dom = new JSDOM(body, { url: response.url() });
        return { body, document: dom.window.document, dom, url: response.url() };
      }
      lastError = new Error(`HTTP ${response.status()} ${url}`);
      if (![429, 502, 503, 504].includes(response.status())) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, attempt * 750));
  }
  throw lastError ?? new Error(`Could not load ${url}`);
}

function closePage(page) {
  page?.dom?.window?.close();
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

async function submitForm(context, form, label) {
  const response = await context.post(form.action, {
    data: serializeForm(form).toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    maxRedirects: 10,
    timeout: 120_000,
  });
  const body = await response.text();
  assertAuthenticated(response.url(), body);
  if (!response.ok()) throw new Error(`${label} failed: HTTP ${response.status()}`);
  return { body, url: response.url() };
}

async function readConnections(context, cmid, maxPage) {
  const connections = {};
  for (let pageNumber = 1; pageNumber <= maxPage; pageNumber += 1) {
    const page = await fetchDocument(
      context,
      `${ORIGIN}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${pageNumber}`,
    );
    try {
      const form = Array.from(page.document.querySelectorAll("form")).find((candidate) =>
        candidate.querySelector("select[name='contents']"),
      );
      const select = form?.querySelector("select[name='contents']");
      connections[String(pageNumber)] = select ? Number(select.value || 0) : 0;
    } finally {
      closePage(page);
    }
  }
  return connections;
}

async function connectContent(context, cmid, pageNumber, contentId) {
  const page = await fetchDocument(
    context,
    `${ORIGIN}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${pageNumber}`,
  );
  try {
    const form = Array.from(page.document.querySelectorAll("form")).find((candidate) =>
      candidate.querySelector("select[name='contents']"),
    );
    const select = form?.querySelector("select[name='contents']");
    if (!form || !select) throw new Error(`Content connection form was not found for ${cmid}/${pageNumber}`);
    select.value = String(contentId);
    for (const option of select.options) option.selected = option.value === String(contentId);
    await submitForm(context, form, `Connect content ${contentId} to ${cmid}/${pageNumber}`);
  } finally {
    closePage(page);
  }
}

async function addExactQuestion(context, cmid, questionId, pageNumber) {
  const editPage = await fetchDocument(context, worksheetUrl(cmid));
  try {
    const sesskey = editPage.document.querySelector("input[name='sesskey']")?.value ?? "";
    if (!sesskey) throw new Error(`Missing sesskey while adding question ${questionId} to ${cmid}`);
    const response = await context.post(`${worksheetUrl(cmid)}&addonpage=${pageNumber}`, {
      failOnStatusCode: false,
      form: {
        sesskey,
        cmid,
        add: "1",
        [`q${questionId}`]: "1",
      },
      timeout: 120_000,
    });
    const body = await response.text();
    assertAuthenticated(response.url(), body);
    if (!response.ok()) {
      throw new Error(`Adding question ${questionId} to ${cmid}/${pageNumber} failed: HTTP ${response.status()}`);
    }
  } finally {
    closePage(editPage);
  }
}

async function restoreExactQuestionOrder(context, cmid, desired) {
  await apiPost(
    "/render/moodle-worksheet-questions/delete",
    { deleteAll: true, worksheetUrl: worksheetUrl(cmid) },
    `Clear worksheet questions ${cmid}`,
  );
  for (const question of desired) {
    await addExactQuestion(context, cmid, question.qid, question.page);
  }
}

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function createSelectionXml(names) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<quiz>",
    ...names.map((name) =>
      `<question type="description"><name><text>${xmlEscape(name)}</text></name></question>`,
    ),
    "</quiz>",
  ].join("\n");
}

function getReferenceTemplates() {
  const xml = fs.readFileSync(REFERENCE_XML_PATH, "utf8");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const questions = Array.from(dom.window.document.querySelectorAll("quiz > question"));
    const reliability = questions.find((question) =>
      question.getAttribute("type") === "gapselect"
      && normalizeText(question.querySelector("name > text")?.textContent) === "אמינות",
    );
    const rubric = questions.find((question) => {
      if (question.getAttribute("type") !== "description") return false;
      const html = question.querySelector("questiontext > text")?.textContent ?? "";
      return /רמה\s+גבוהה/u.test(htmlText(html)) && /#fff1f1|#ffcccc/iu.test(html);
    });
    if (!reliability || !rubric) throw new Error("Reference reliability or rubric question is missing");
    return {
      reliabilityHtml: reliability.querySelector("questiontext > text")?.textContent ?? "",
      rubricHtml: rubric.querySelector("questiontext > text")?.textContent ?? "",
    };
  } finally {
    dom.window.close();
  }
}

async function createReliabilityQuestion(cmid, html) {
  const result = await apiPost(
    "/render/moodle-worksheet-questions/create",
    {
      addonPage: 1,
      defaultMark: 1,
      fieldValues: {
        "questiontext[format]": "1",
        shuffleanswers: false,
        "choices[0][answer]": "מסכים/ה",
        "choices[0][choicegroup]": "1",
        "choices[1][answer]": "לא מסכים/ה",
        "choices[1][choicegroup]": "1",
        "correctfeedback[text]": '<p dir="rtl">תשובתך נכונה.</p>',
        "correctfeedback[format]": "1",
        "partiallycorrectfeedback[text]": '<p dir="rtl">תשובתך נכונה חלקית.</p>',
        "partiallycorrectfeedback[format]": "1",
        "incorrectfeedback[text]": '<p dir="rtl">תשובתך אינה נכונה.</p>',
        "incorrectfeedback[format]": "1",
      },
      questionName: "אמינות",
      questionText: html,
      questionType: "gapselect",
      worksheetUrl: worksheetUrl(cmid),
    },
    `Create reliability question ${cmid}`,
  );
  const created = result.createdQuestions?.find((question) =>
    question.questionType === "qtype_gapselect" && /אמינות/u.test(question.questionName),
  );
  if (!created?.questionId) throw new Error(`Reliability question was not created for ${cmid}`);
  return created;
}

async function addReliability(context, cmid, referenceHtml) {
  const before = await listQuestions(cmid);
  const existingReliability = before.questions.find((question) =>
    question.questionType === "qtype_gapselect" && /אמינות/u.test(question.questionName),
  ) ?? null;
  const reliabilityAlreadyNormalized = Boolean(
    existingReliability
    && before.questions[0]?.questionId === existingReliability.questionId
    && pageNumberFromLabel(existingReliability.pageLabel) === 1
    && before.questions
      .filter((question) => question.questionId !== existingReliability.questionId)
      .every((question) => pageNumberFromLabel(question.pageLabel) >= 2),
  );
  if (reliabilityAlreadyNormalized) {
    return { action: "reliability", cmid, ok: true, skipped: "already-present" };
  }
  if (before.questionCount === 0) {
    throw new Error(`Cannot add reliability to empty worksheet ${cmid} before source restoration`);
  }
  const contentPages = await listContentPages(cmid);
  const maxBeforePage = Math.max(1, ...before.questions.map((question) => pageNumberFromLabel(question.pageLabel)));
  const connectionReadLimit = Math.max(maxBeforePage, contentPages.contentCount) + 1;
  const beforeConnections = await readConnections(
    context,
    cmid,
    connectionReadLimit,
  );
  const backup = {
    cmid,
    connections: beforeConnections,
    contentPages: contentPages.contentPages,
    questions: before.questions,
  };
  writeJson(`${safeFileName(cmid)}-reliability-before.json`, backup);
  if (!APPLY) {
    return {
      action: "reliability",
      cmid,
      ok: true,
      plannedQuestionCount: before.questionCount + (existingReliability ? 0 : 1),
      resumeExistingQuestionId: existingReliability?.questionId ?? null,
      shiftedContentConnections: beforeConnections,
    };
  }

  let created = null;
  let createdByThisRun = false;
  try {
    if (existingReliability) {
      created = existingReliability;
    } else {
      created = await createReliabilityQuestion(cmid, referenceHtml);
      createdByThisRun = true;
    }
    const questionsToShift = before.questions.filter(
      (question) => question.questionId !== created.questionId,
    );
    const desired = [
      { name: created.questionName, page: 1, qid: created.questionId, type: created.questionType },
      ...questionsToShift.map((question) => ({
        name: question.questionName,
        page: pageNumberFromLabel(question.pageLabel) + 1,
        qid: question.questionId,
        type: question.questionType,
      })),
    ];
    await restoreExactQuestionOrder(context, cmid, desired);

    const connectedBefore = Object.entries(beforeConnections)
      .filter(([, contentId]) => Number(contentId) > 0);
    for (const [page] of connectedBefore) {
      await connectContent(context, cmid, Number(page), 0);
    }
    for (const [page, contentId] of connectedBefore
      .sort((left, right) => Number(right[0]) - Number(left[0]))) {
      await connectContent(context, cmid, Number(page) + 1, Number(contentId));
    }

    const after = await listQuestions(cmid);
    const afterStructure = questionStructure(after.questions);
    const expectedStructure = desired.map((question, index) => ({
      order: index + 1,
      page: question.page,
      qid: question.qid,
      type: question.type,
      name: question.name,
    }));
    const structureOk = JSON.stringify(afterStructure) === JSON.stringify(expectedStructure);
    const afterConnections = await readConnections(context, cmid, connectionReadLimit + 1);
    const connectionsOk = Object.entries(beforeConnections)
      .filter(([, contentId]) => Number(contentId) > 0)
      .every(([page, contentId]) => Number(afterConnections[String(Number(page) + 1)]) === Number(contentId));
    if (!structureOk || !connectionsOk) {
      writeJson(`${safeFileName(cmid)}-reliability-verification-failure.json`, {
        afterConnections,
        afterStructure,
        beforeConnections,
        expectedStructure,
        connectionsOk,
        structureOk,
      });
      throw new Error(`Reliability verification failed for ${cmid}`);
    }
    return {
      action: "reliability",
      afterConnections,
      cmid,
      createdQuestionId: created.questionId,
      resumedExistingQuestion: Boolean(existingReliability),
      ok: true,
      questionCount: after.questionCount,
      structureOk,
      connectionsOk,
    };
  } catch (error) {
    if (created?.questionId) {
      try {
        await restoreExactQuestionOrder(
          context,
          cmid,
          before.questions.map((question) => ({
            name: question.questionName,
            page: pageNumberFromLabel(question.pageLabel),
            qid: question.questionId,
            type: question.questionType,
          })),
        );
        const rollbackConnections = await readConnections(context, cmid, connectionReadLimit + 1);
        for (const [page, contentId] of Object.entries(rollbackConnections)) {
          if (Number(contentId) > 0) await connectContent(context, cmid, Number(page), 0);
        }
        for (const [page, contentId] of Object.entries(beforeConnections)
          .filter(([, contentId]) => Number(contentId) > 0)) {
          await connectContent(context, cmid, Number(page), Number(contentId));
        }
        if (createdByThisRun) {
          await apiPost(
            "/render/moodle-question-bank-questions/delete",
            { qids: [created.questionId], worksheetUrl: worksheetUrl(cmid) },
            `Remove failed reliability question ${cmid}`,
          );
        }
      } catch (rollbackError) {
        throw new Error(
          `${sanitizeError(error)}; rollback failed: ${sanitizeError(rollbackError)}`,
        );
      }
    }
    throw error;
  }
}

function questionFormUrl(cmid, questionId) {
  return `${ORIGIN}/question/bank/editquestion/question.php?returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${cmid}`)}&cmid=${cmid}&id=${questionId}`;
}

function htmlToLines(html) {
  const dom = new JSDOM(`<body>${String(html ?? "")}</body>`);
  try {
    for (const br of dom.window.document.querySelectorAll("br")) br.replaceWith("\n");
    for (const block of dom.window.document.querySelectorAll("div, p, li, tr")) block.append("\n");
    return dom.window.document.body.textContent
      .split(/\n+/u)
      .map(normalizeText)
      .filter(Boolean);
  } finally {
    dom.window.close();
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

function splitCriterionScore(line) {
  const match = line.match(/^(.*?)(\d+)\s*נקודות(.*)$/u);
  if (!match) return { criterion: line, score: "" };
  const criterion = normalizeText(`${match[1]} ${match[3]}`);
  return { criterion, score: `${match[2]} נקודות` };
}

function extractCustomRubricData(originalHtml) {
  const lines = htmlToLines(originalHtml);
  const title = lines.find((line) => /מחוון/u.test(line)) ?? "מחוון לבדיקת ההדהוד";
  const titleIndex = lines.indexOf(title);
  const uniqueLines = [];
  for (const line of lines.slice(titleIndex + 1)) {
    if (!uniqueLines.includes(line)) uniqueLines.push(line);
  }
  const criteria = uniqueLines.map(splitCriterionScore).filter((row) => row.criterion || row.score);
  if (criteria.length === 0) throw new Error("Could not extract rubric criteria from existing HTML");
  return { criteria, title };
}

function customRubricDataPreserved(html, data) {
  const text = htmlText(html);
  return text.includes(data.title)
    && data.criteria.every((row) =>
      (!row.criterion || text.includes(row.criterion))
      && (!row.score || text.includes(row.score)),
    );
}

function buildCustomRubricHtml(originalHtml) {
  const { criteria, title } = extractCustomRubricData(originalHtml);
  const rows = criteria.map((row) => `
      <tr>
        <td style="padding: 14px 16px; border: 1px solid #ffcccc; background: #fffafa; color: #334155; line-height: 1.7; vertical-align: top;">${escapeHtml(row.criterion)}</td>
        <td style="padding: 14px 16px; border: 1px solid #ffcccc; background: #fff1f1; color: #9d174d; font-weight: 800; line-height: 1.7; white-space: nowrap; vertical-align: top;">${escapeHtml(row.score)}</td>
      </tr>`).join("");
  return `<link href="https://fonts.googleapis.com/css2?family=Assistant:wght@400;700;800&display=swap" rel="stylesheet">
<div dir="rtl" data-hemed-rubric-design="1" style="font-family: 'Assistant', 'Segoe UI', Arial, sans-serif; width: 100%; max-width: 900px; margin: 24px auto; direction: rtl; text-align: right; box-sizing: border-box; font-size: 1.125rem; line-height: 1.7; color: #1e293b;">
  <div style="background: #fff1f1; border: 1px solid #ffcccc; border-radius: 18px; padding: 26px; box-shadow: 0 6px 18px rgba(157, 23, 77, 0.05); box-sizing: border-box;">
    <h3 style="margin: 0 0 18px; color: #9d174d; font-size: 1.35rem; font-weight: 800;">${escapeHtml(title)}</h3>
    <div style="overflow-x: auto; width: 100%;">
      <table style="width: 100%; border-collapse: collapse; background: #ffffff; border: 1px solid #ffcccc;">
        <thead>
          <tr>
            <th style="padding: 12px 16px; border: 1px solid #ffcccc; background: #9d174d; color: #ffffff; text-align: right; font-weight: 800;">רכיב להערכה</th>
            <th style="padding: 12px 16px; border: 1px solid #ffcccc; background: #9d174d; color: #ffffff; text-align: right; font-weight: 800; width: 130px;">ניקוד</th>
          </tr>
        </thead>
        <tbody>${rows}
        </tbody>
      </table>
    </div>
  </div>
</div>`;
}

async function fetchQuestionForm(context, cmid, questionId) {
  const page = await fetchDocument(context, questionFormUrl(cmid, questionId));
  const form = page.document.querySelector("form[action*='question.php']");
  const questionText = form?.querySelector("textarea[name='questiontext[text]']");
  if (!form || !questionText) {
    closePage(page);
    throw new Error(`Question editor form was not found for ${cmid}/${questionId}`);
  }
  return { form, page, questionText };
}

async function restyleCustomRubric(context, cmid) {
  const before = await listQuestions(cmid);
  const rubricQuestion = before.questions.find((question) =>
    question.questionType === "qtype_description" && /מחוון/u.test(question.questionText),
  ) ?? before.questions.find((question) => question.questionType === "qtype_description");
  if (!rubricQuestion) throw new Error(`No existing rubric description was found for ${cmid}`);
  const editor = await fetchQuestionForm(context, cmid, rubricQuestion.questionId);
  let rubricData = null;
  try {
    const originalHtml = editor.questionText.value;
    if (/data-hemed-rubric-design=["']1["']/u.test(originalHtml)) {
      return { action: "custom-rubric", cmid, ok: true, skipped: "already-designed" };
    }
    rubricData = extractCustomRubricData(originalHtml);
    const redesignedHtml = buildCustomRubricHtml(originalHtml);
    if (!customRubricDataPreserved(redesignedHtml, rubricData)) {
      throw new Error(`Rubric text changed while redesigning ${cmid}`);
    }
    writeJson(`${safeFileName(cmid)}-rubric-before.json`, {
      cmid,
      html: originalHtml,
      question: rubricQuestion,
    });
    if (!APPLY) {
      return { action: "custom-rubric", cmid, ok: true, planned: true, textPreserved: true };
    }
    editor.questionText.value = redesignedHtml;
    await submitForm(context, editor.form, `Update custom rubric ${cmid}`);
  } finally {
    closePage(editor.page);
  }
  const after = await listQuestions(cmid);
  const current = after.questions.find((question) =>
    question.order === rubricQuestion.order && question.questionType === "qtype_description",
  );
  if (!current) throw new Error(`Updated rubric slot is missing for ${cmid}`);
  const verifyEditor = await fetchQuestionForm(context, cmid, current.questionId);
  try {
    const updatedHtml = verifyEditor.questionText.value;
    const ok = /data-hemed-rubric-design=["']1["']/u.test(updatedHtml)
      && rubricData
      && customRubricDataPreserved(updatedHtml, rubricData);
    if (!ok) throw new Error(`Custom rubric verification failed for ${cmid}`);
    return {
      action: "custom-rubric",
      cmid,
      newQuestionId: current.questionId,
      ok: true,
      oldQuestionId: rubricQuestion.questionId,
      textPreserved: true,
    };
  } finally {
    closePage(verifyEditor.page);
  }
}

async function addGenericRubric(cmid, rubricHtml) {
  const before = await listQuestions(cmid);
  const existingRubric = before.questions.some((question) =>
    question.questionType === "qtype_description"
    && (/מחוון/u.test(question.questionText) || /Page \d+ - Description/u.test(question.questionName)),
  );
  if (existingRubric) {
    return { action: "generic-rubric", cmid, ok: true, skipped: "already-present" };
  }
  const newPage = Math.max(0, ...before.questions.map((question) => pageNumberFromLabel(question.pageLabel))) + 1;
  writeJson(`${safeFileName(cmid)}-rubric-before.json`, { cmid, questions: before.questions });
  if (!APPLY) {
    return { action: "generic-rubric", cmid, newPage, ok: true, planned: true };
  }
  const result = await apiPost(
    "/render/moodle-worksheet-questions/create",
    {
      addonPage: newPage,
      defaultMark: 0,
      fieldValues: { "questiontext[format]": "1" },
      questionName: `Page ${newPage} - Description 1`,
      questionText: rubricHtml,
      questionType: "description",
      worksheetUrl: worksheetUrl(cmid),
    },
    `Create generic rubric ${cmid}`,
  );
  const after = await listQuestions(cmid);
  const created = result.createdQuestions?.find((question) =>
    question.questionType === "qtype_description",
  );
  const current = after.questions.find((question) => question.questionId === created?.questionId);
  if (
    after.questionCount !== before.questionCount + 1
    || !current
    || pageNumberFromLabel(current.pageLabel) !== newPage
  ) {
    throw new Error(`Generic rubric verification failed for ${cmid}`);
  }
  return {
    action: "generic-rubric",
    cmid,
    createdQuestionId: current.questionId,
    newPage,
    ok: true,
  };
}

async function exportQuestionCategoryXml(context, cmid) {
  const page = await fetchDocument(
    context,
    `${ORIGIN}/question/bank/exportquestions/export.php?cmid=${cmid}`,
  );
  try {
    const form = Array.from(page.document.querySelectorAll("form")).find((candidate) =>
      candidate.querySelector("select[name='category']")
      && candidate.querySelector("input[name='format'][value='xml']"),
    );
    if (!form) throw new Error(`Question export form was not found for ${cmid}`);
    for (const format of form.querySelectorAll("input[name='format']")) {
      format.checked = format.value === "xml";
    }
    const result = await submitForm(context, form, `Export question category ${cmid}`);
    const resultDom = new JSDOM(result.body, { url: result.url });
    try {
      const downloadUrl = Array.from(resultDom.window.document.querySelectorAll("a[href]"))
        .map((anchor) => anchor.href)
        .find((href) => /question\/export\/.+\.xml/iu.test(href));
      if (!downloadUrl) throw new Error(`Question XML download link was not found for ${cmid}`);
      const response = await context.get(downloadUrl, { failOnStatusCode: false, timeout: 120_000 });
      const xml = await response.text();
      if (!response.ok() || !/<quiz[\s>]/u.test(xml)) {
        throw new Error(`Question XML download failed for ${cmid}: HTTP ${response.status()}`);
      }
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      fs.writeFileSync(path.join(OUTPUT_DIR, `${cmid}-source-export.xml`), xml, "utf8");
      return xml;
    } finally {
      resultDom.window.close();
    }
  } finally {
    closePage(page);
  }
}

function extractActiveQuestionXml(sourceXml, sourceQuestions, targetCmid) {
  const wantedIds = new Set(sourceQuestions.map((question) => Number(question.questionId)));
  const blocks = [];
  const pattern = /<!--\s*question:\s*(\d+)\s*-->\s*(<question\b[\s\S]*?<\/question>)/gu;
  let match = pattern.exec(sourceXml);
  while (match) {
    const questionId = Number(match[1]);
    if (wantedIds.has(questionId)) blocks.push({ questionId, xml: match[2] });
    match = pattern.exec(sourceXml);
  }
  const byId = new Map(blocks.map((block) => [block.questionId, block.xml]));
  const ordered = sourceQuestions.map((question, index) => {
    const xml = byId.get(Number(question.questionId));
    if (!xml) throw new Error(`Active source question ${question.questionId} was not found in export XML`);
    const dom = new JSDOM(`<quiz>${xml}</quiz>`, { contentType: "text/xml" });
    try {
      const questionNode = dom.window.document.querySelector("quiz > question");
      if (!questionNode) throw new Error(`Could not parse source question ${question.questionId}`);
      questionNode.querySelector(":scope > category")?.remove();
      const idNumber = questionNode.querySelector(":scope > idnumber");
      if (idNumber) idNumber.textContent = `hemed_restore_${targetCmid}_${index + 1}_${Date.now()}`;
      return new dom.window.XMLSerializer().serializeToString(questionNode);
    } finally {
      dom.window.close();
    }
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<quiz>\n${ordered.join("\n")}\n</quiz>`;
}

async function restoreEmptyWorksheet(context, targetCmid, sourceCmid) {
  const before = await listQuestions(targetCmid);
  const beforeContent = await listContentPages(targetCmid);
  const source = await listQuestions(sourceCmid);
  const sourceContent = await listContentPages(sourceCmid);
  if (source.questionCount === 0 || sourceContent.contentCount === 0) {
    throw new Error(`Restore source ${sourceCmid} is incomplete`);
  }
  const sourceShape = source.questions.map((question) => ({
    name: question.questionName,
    page: pageNumberFromLabel(question.pageLabel),
    type: question.questionType,
  }));
  if (before.questionCount > 0) {
    const targetShape = before.questions.map((question) => ({
      name: question.questionName,
      type: question.questionType,
    }));
    const sourceComparable = sourceShape.map(({ name, type }) => ({ name, type }));
    if (JSON.stringify(targetShape) !== JSON.stringify(sourceComparable)) {
      throw new Error(`Worksheet ${targetCmid} is not empty and does not match restore source ${sourceCmid}`);
    }
    if (beforeContent.contentCount !== sourceContent.contentCount) {
      throw new Error(`Worksheet ${targetCmid} has a partial content restore; manual review is required`);
    }
    const pagesAlreadyCorrect = before.questions.every((question, index) =>
      pageNumberFromLabel(question.pageLabel) === sourceShape[index].page,
    );
    if (APPLY && !pagesAlreadyCorrect) {
      await restoreExactQuestionOrder(
        context,
        targetCmid,
        before.questions.map((question, index) => ({
          name: question.questionName,
          page: sourceShape[index].page,
          qid: question.questionId,
          type: question.questionType,
        })),
      );
    }
    return {
      action: "restore-empty",
      cmid: targetCmid,
      normalizedExistingPages: !pagesAlreadyCorrect,
      ok: true,
      skipped: pagesAlreadyCorrect ? "already-restored" : undefined,
      sourceCmid,
    };
  }
  if (beforeContent.contentCount > 0) {
    throw new Error(`Empty worksheet ${targetCmid} unexpectedly has content pages; refusing automatic restore`);
  }
  const sourceConnections = await readConnections(
    context,
    sourceCmid,
    Math.max(1, ...source.questions.map((question) => pageNumberFromLabel(question.pageLabel))) + 1,
  );
  writeJson(`${targetCmid}-restore-before.json`, {
    sourceCmid,
    sourceConnections,
    sourceContentPages: sourceContent.contentPages,
    sourceQuestions: source.questions,
    targetCmid,
    targetContentPages: beforeContent.contentPages,
    targetQuestions: before.questions,
  });
  if (!APPLY) {
    return {
      action: "restore-empty",
      cmid: targetCmid,
      ok: true,
      plannedContentPages: sourceContent.contentCount,
      plannedQuestions: source.questionCount,
      sourceCmid,
    };
  }

  const sourceXml = await exportQuestionCategoryXml(context, sourceCmid);
  const moduleXml = extractActiveQuestionXml(sourceXml, source.questions, targetCmid);
  fs.writeFileSync(path.join(OUTPUT_DIR, `${targetCmid}-restore-questions.xml`), moduleXml, "utf8");
  await apiPost(
    "/render/moodle-sync-questions",
    {
      clearExisting: true,
      editUrl: worksheetUrl(targetCmid),
      moduleXml,
      normalizePageNumbers: true,
      relaxedMatching: false,
      respectPageNumbers: true,
    },
    `Restore questions ${targetCmid} from ${sourceCmid}`,
  );

  const sourceContentById = new Map(
    sourceContent.contentPages.map((contentPage) => [Number(contentPage.contentId), contentPage]),
  );
  for (const [sourcePage, contentId] of Object.entries(sourceConnections)
    .filter(([, contentId]) => Number(contentId) > 0)) {
    const contentPage = sourceContentById.get(Number(contentId));
    if (!contentPage) throw new Error(`Source content ${contentId} was not listed for ${sourceCmid}`);
    await apiPost(
      "/render/moodle-worksheet-content-pages/create",
      {
        contentHtml: contentPage.contentHtml,
        contentName: contentPage.contentName,
        contentType: contentPage.contentType,
        pageNumber: Number(sourcePage),
        worksheetUrl: worksheetUrl(targetCmid),
      },
      `Restore content page ${contentId} to ${targetCmid}`,
    );
  }

  const after = await listQuestions(targetCmid);
  const afterContent = await listContentPages(targetCmid);
  if (after.questionCount !== source.questionCount || afterContent.contentCount !== sourceContent.contentCount) {
    throw new Error(`Source restoration verification failed for ${targetCmid}`);
  }
  return {
    action: "restore-empty",
    cmid: targetCmid,
    contentCount: afterContent.contentCount,
    ok: true,
    questionCount: after.questionCount,
    sourceCmid,
  };
}

function buildActions(issues) {
  const reliability = new Set(
    issues.filter((issue) => issue.issue === "missing-reliability-question").map((issue) => issue.cmid),
  );
  const rubric = new Set(
    issues.filter((issue) => issue.issue === "missing-rubric").map((issue) => issue.cmid),
  );
  const cmids = new Set([...reliability, ...rubric]);
  if (CMID_FILTERS.size > 0) {
    for (const cmid of [...cmids]) if (!CMID_FILTERS.has(cmid)) cmids.delete(cmid);
  }
  return [...cmids].sort((left, right) => Number(left) - Number(right)).map((cmid) => ({
    cmid,
    customRubric: CUSTOM_RUBRIC_CMIDS.has(cmid) && rubric.has(cmid),
    genericRubric: GENERIC_RUBRIC_CMIDS.has(cmid) && rubric.has(cmid),
    reliability: reliability.has(cmid),
    restoreSource: SOURCE_RESTORES.get(cmid) ?? null,
  }));
}

async function main() {
  for (const requiredPath of [STORAGE_STATE_PATH, MANIFEST_PATH, REFERENCE_XML_PATH]) {
    if (!fs.existsSync(requiredPath)) throw new Error(`Missing required file: ${requiredPath}`);
  }
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const issues = loadStructureIssues();
  const protection = buildProtectionIndex();
  const actions = buildActions(issues);
  for (const action of actions) assertTargetAllowed(action.cmid, protection);
  writeJson("plan.json", { actions, apply: APPLY, generatedAt: new Date().toISOString() });
  const reference = getReferenceTemplates();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const results = await mapConcurrent(actions, CONCURRENCY, async (action, index) => {
      const actionResults = [];
      if (action.restoreSource) {
        actionResults.push(await restoreEmptyWorksheet(context, action.cmid, action.restoreSource));
      }
      if (action.reliability) {
        if (!APPLY && action.restoreSource) {
          actionResults.push({
            action: "reliability",
            cmid: action.cmid,
            ok: true,
            plannedAfterSourceRestore: true,
          });
        } else {
          actionResults.push(await addReliability(context, action.cmid, reference.reliabilityHtml));
        }
      }
      if (action.customRubric) {
        actionResults.push(await restyleCustomRubric(context, action.cmid));
      } else if (action.genericRubric) {
        actionResults.push(await addGenericRubric(action.cmid, reference.rubricHtml));
      } else if (
        issues.some((issue) => issue.cmid === action.cmid && issue.issue === "missing-rubric")
        && !action.restoreSource
      ) {
        throw new Error(`No safe rubric strategy is configured for ${action.cmid}`);
      }
      console.log(`[structure] ${index + 1}/${actions.length} cmid=${action.cmid}`);
      return { cmid: action.cmid, ok: actionResults.every((result) => result.ok), results: actionResults };
    });
    const failures = results.filter((result) => result?.error || !result?.ok);
    const report = {
      allPassed: failures.length === 0,
      apply: APPLY,
      counts: {
        actions: actions.length,
        failures: failures.length,
        passed: results.length - failures.length,
      },
      generatedAt: new Date().toISOString(),
      results,
    };
    writeJson(APPLY ? "after-apply.json" : "dry-run.json", report);
    console.log(JSON.stringify(report.counts, null, 2));
    if (!report.allPassed) process.exitCode = 2;
  } finally {
    await context.dispose();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
