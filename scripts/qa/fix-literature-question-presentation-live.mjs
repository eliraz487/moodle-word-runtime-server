import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const AUDIT_PATH = path.resolve(
  process.env.LITERATURE_PRESENTATION_AUDIT_OUTPUT
    ?? "output/qa/live/literature-question-presentation-audit.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.LITERATURE_PRESENTATION_FIX_OUTPUT
    ?? "output/qa/live/literature-question-presentation-fix",
);
const APPLY = String(
  process.env.LITERATURE_PRESENTATION_FIX_APPLY ?? "false",
).toLowerCase() === "true";
const QUESTIONMARK_ICON =
  "https://lomdot.education.gov.il/sulamot/tenlamilim/questionmark.png";

if (!fs.existsSync(STORAGE_STATE_PATH)) {
  throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
}
if (!fs.existsSync(AUDIT_PATH)) {
  throw new Error(`Missing presentation audit: ${AUDIT_PATH}`);
}

function worksheetUrl(cmid) {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`;
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function fieldValue(field) {
  if (!field) return "";
  if (field.tagName === "SELECT") {
    return field.value || field.querySelector("option[selected]")?.value || "";
  }
  return field.value ?? field.getAttribute("value") ?? "";
}

function parseQuestionLinks(html, pageUrl, cmid) {
  const documentValue = new JSDOM(html, { url: pageUrl }).window.document;
  return Array.from(documentValue.querySelectorAll("li.activity[class*='qtype_']"))
    .map((item, order) => {
      const link = item.querySelector("a[href*='/question/bank/editquestion/question.php']");
      const editUrl = link?.href ?? "";
      const questionId = Number.parseInt(
        editUrl ? new URL(editUrl).searchParams.get("id") ?? "" : "",
        10,
      );
      const qtype = Array.from(item.classList).find((value) => value.startsWith("qtype_")) ?? "";
      return {
        cmid,
        editUrl,
        order: order + 1,
        qtype,
        questionId,
        questionName: String(item.querySelector(".questionname")?.textContent ?? "")
          .replace(/\s+/gu, " ")
          .trim(),
      };
    })
    .filter((question) => question.editUrl && Number.isInteger(question.questionId));
}

function protectedFormSnapshot(form, excludedNames) {
  const values = [];
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    const name = control.name;
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (
      !name
      || control.disabled
      || excludedNames.has(name)
      || type === "hidden"
      || type === "submit"
      || type === "button"
      || type === "file"
      || type === "reset"
    ) {
      continue;
    }

    if (type === "checkbox" || type === "radio") {
      values.push([name, control.value ?? "", control.checked ? "checked" : "unchecked"]);
      continue;
    }
    if (control.tagName === "SELECT" && control.multiple) {
      values.push([name, Array.from(control.selectedOptions).map((option) => option.value)]);
      continue;
    }
    values.push([name, fieldValue(control)]);
  }
  return values;
}

function parseQuestionForm(html, pageUrl, question, includeDom = false) {
  const documentValue = new JSDOM(html, { url: pageUrl }).window.document;
  const questionTextNode = documentValue.querySelector("textarea[name='questiontext[text]']");
  const form = questionTextNode?.closest("form") ?? null;
  if (!questionTextNode || !form) {
    throw new Error(`Could not parse form for question ${question.questionId}`);
  }
  const responseFormatNode = documentValue.querySelector("[name='responseformat']");
  const parsed = {
    ...question,
    formAction: form.action,
    questionTextHtml: questionTextNode.value,
    responseformat: fieldValue(responseFormatNode),
  };
  return includeDom
    ? { ...parsed, documentValue, form, questionTextNode, responseFormatNode }
    : parsed;
}

function serializeForm(form) {
  const params = new URLSearchParams();
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    if (control.disabled || !control.name) continue;
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (type === "file" || type === "button" || type === "reset") continue;
    if ((type === "checkbox" || type === "radio") && !control.checked) continue;
    if (type === "submit" && control.name !== "submitbutton") continue;
    if (control.tagName === "SELECT" && control.multiple) {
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

async function fetchForm(context, question, includeDom = false) {
  const response = await context.get(question.editUrl, {
    failOnStatusCode: false,
    timeout: 120_000,
  });
  const html = await response.text();
  if (!response.ok() || new URL(response.url()).hostname !== new URL(ORIGIN).hostname) {
    throw new Error(`Could not load question ${question.questionId}: ${response.status()} ${response.url()}`);
  }
  return parseQuestionForm(html, response.url(), question, includeDom);
}

async function findCurrentQuestion(context, target) {
  const response = await context.get(worksheetUrl(target.cmid), {
    failOnStatusCode: false,
    timeout: 120_000,
  });
  const html = await response.text();
  if (!response.ok() || new URL(response.url()).hostname !== new URL(ORIGIN).hostname) {
    throw new Error(`Could not reload worksheet ${target.cmid}`);
  }
  const questions = parseQuestionLinks(html, response.url(), target.cmid);
  const matches = questions.filter(
    (question) =>
      question.questionName === target.questionName
      && question.qtype === target.qtype,
  );
  if (matches.length !== 1) {
    throw new Error(
      `Expected one current question for ${target.cmid}/${target.questionName}, found ${matches.length}`,
    );
  }
  return matches[0];
}

function buildExpectedTarget(question, issue) {
  if (issue === "multichoice-icon") {
    const oldIcons = Array.from(
      new JSDOM(`<body>${question.questionTextHtml}</body>`).window.document.querySelectorAll("img[src]"),
    )
      .map((image) => image.getAttribute("src") ?? "")
      .filter((url) => /lomdot\.education\.gov\.il\/sulamot\/tenlamilim\//iu.test(url));
    if (oldIcons.length === 0) {
      throw new Error(`Question ${question.questionId} has no design icon`);
    }
    const nextHtml = oldIcons.reduce(
      (html, iconUrl) => html.split(iconUrl).join(QUESTIONMARK_ICON),
      question.questionTextHtml,
    );
    if (nextHtml === question.questionTextHtml) {
      throw new Error(`Question ${question.questionId} icon did not change`);
    }
    return { questionTextHtml: nextHtml, responseformat: question.responseformat };
  }

  if (issue === "essay-responseformat") {
    return { questionTextHtml: question.questionTextHtml, responseformat: "plain" };
  }

  throw new Error(`Unsupported issue: ${issue}`);
}

async function applyTarget(context, target) {
  const editable = await fetchForm(context, target, true);
  const excludedNames = new Set(
    target.issue === "multichoice-icon"
      ? ["questiontext[text]"]
      : ["responseformat"],
  );
  const protectedBefore = protectedFormSnapshot(editable.form, excludedNames);
  const expected = buildExpectedTarget(editable, target.issue);
  const beforeSummary = {
    protectedHash: sha256(JSON.stringify(protectedBefore)),
    questionId: editable.questionId,
    questionTextHash: sha256(editable.questionTextHtml),
    responseformat: editable.responseformat,
  };

  if (!APPLY) {
    return {
      ...target,
      applied: false,
      before: beforeSummary,
      expected: {
        questionTextHash: sha256(expected.questionTextHtml),
        responseformat: expected.responseformat,
      },
      ok: true,
    };
  }

  editable.questionTextNode.value = expected.questionTextHtml;
  if (target.issue === "essay-responseformat") {
    if (!editable.responseFormatNode) {
      throw new Error(`Question ${editable.questionId} has no responseformat field`);
    }
    editable.responseFormatNode.value = "plain";
    for (const option of editable.responseFormatNode.querySelectorAll("option")) {
      option.selected = option.value === "plain";
    }
  }

  const response = await context.post(editable.formAction, {
    data: serializeForm(editable.form).toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    maxRedirects: 10,
    timeout: 120_000,
  });
  const responseBody = await response.text();
  if (
    !response.ok()
    || new URL(response.url()).hostname !== new URL(ORIGIN).hostname
    || /lgn\.edu\.gov\.il|id=["']userName["']/iu.test(responseBody)
  ) {
    throw new Error(`Question ${editable.questionId} update failed: ${response.status()} ${response.url()}`);
  }

  let current = null;
  let checks = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const currentLink = await findCurrentQuestion(context, target);
    current = await fetchForm(context, currentLink, true);
    const protectedAfter = protectedFormSnapshot(current.form, excludedNames);
    checks = {
      protectedFieldsExact: JSON.stringify(protectedAfter) === JSON.stringify(protectedBefore),
      questionTextExact: current.questionTextHtml === expected.questionTextHtml,
      responseformatExact: current.responseformat === expected.responseformat,
    };
    if (Object.values(checks).every(Boolean)) break;
    await new Promise((resolve) => setTimeout(resolve, attempt * 750));
  }

  const ok = checks && Object.values(checks).every(Boolean);
  if (!ok) {
    throw new Error(
      `Question ${editable.questionId} verification failed: ${JSON.stringify(checks)}`,
    );
  }

  return {
    ...target,
    after: {
      protectedHash: sha256(JSON.stringify(protectedFormSnapshot(current.form, excludedNames))),
      questionId: current.questionId,
      questionTextHash: sha256(current.questionTextHtml),
      responseformat: current.responseformat,
    },
    applied: true,
    before: beforeSummary,
    checks,
    ok: true,
  };
}

const audit = JSON.parse(fs.readFileSync(AUDIT_PATH, "utf8"));
const questionByKey = new Map(
  (audit.questions ?? []).map((question) => [`${question.cmid}:${question.questionId}`, question]),
);
const targets = (audit.issues ?? [])
  .filter((issue) => ["multichoice-icon", "essay-responseformat"].includes(issue.issue))
  .map((issue) => {
    const question = questionByKey.get(`${issue.cmid}:${issue.questionId}`);
    if (!question) {
      throw new Error(`Missing audited question ${issue.cmid}:${issue.questionId}`);
    }
    return { ...question, issue: issue.issue };
  });

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
const results = [];
try {
  for (const target of targets) {
    results.push(await applyTarget(context, target));
  }
} finally {
  await context.dispose();
}

const report = {
  apply: APPLY,
  counts: {
    applied: results.filter((result) => result.applied).length,
    failed: results.filter((result) => !result.ok).length,
    targets: targets.length,
  },
  generatedAt: new Date().toISOString(),
  results,
};
const reportPath = path.join(OUTPUT_DIR, APPLY ? "after-apply.json" : "dry-run.json");
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report, null, 2));
console.log(`Report written to ${reportPath}`);
