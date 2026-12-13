import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const MANIFEST_PATH = path.resolve(
  process.env.HEMED_CORRECTIONS_MANIFEST
    ?? "output/qa/live/hemed-course-corrections-manifest.json",
);
const INPUT_PATH = path.resolve(
  process.env.HEMED_CLASSE_PROMPT_AUDIT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-classe-source-audit-all/results.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_PROMPT_FIX_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-prompt-fix",
);
const APPLY = String(process.env.HEMED_PROMPT_FIX_APPLY ?? "false").toLowerCase() === "true";

for (const requiredPath of [STORAGE_STATE_PATH, MANIFEST_PATH, INPUT_PATH]) {
  if (!fs.existsSync(requiredPath)) throw new Error(`Missing required file: ${requiredPath}`);
}
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function cleanText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/[\u200e\u200f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function htmlText(value) {
  const dom = new JSDOM(`<body>${String(value ?? "")}</body>`);
  try {
    for (const node of dom.window.document.querySelectorAll("style, script")) node.remove();
    for (const br of dom.window.document.querySelectorAll("br")) br.replaceWith(" ");
    return cleanText(dom.window.document.body.textContent);
  } finally {
    dom.window.close();
  }
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function compactComparableText(value) {
  return cleanText(value).replace(/[\s\p{P}\p{S}]+/gu, "");
}

function authenticated(responseUrl, body) {
  return new URL(responseUrl).hostname === new URL(ORIGIN).hostname
    && !/lgn\.edu\.gov\.il|name=["']SAMLRequest["']|id=["']userName["']/iu.test(body);
}

async function fetchPage(context, url) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await context.get(url, {
        failOnStatusCode: false,
        timeout: 120_000,
      });
      const body = await response.text();
      if (response.ok() && authenticated(response.url(), body)) {
        const dom = new JSDOM(body, { url: response.url() });
        return { body, document: dom.window.document, dom, url: response.url() };
      }
      lastError = new Error(`HTTP ${response.status()} ${url}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, attempt * 750));
  }
  throw lastError ?? new Error(`Could not load ${url}`);
}

function numericParam(value, name) {
  try {
    const result = Number.parseInt(new URL(value).searchParams.get(name) ?? "", 10);
    return Number.isInteger(result) ? result : null;
  } catch {
    return null;
  }
}

function questionLinks(documentValue, cmid) {
  return Array.from(documentValue.querySelectorAll("li.activity[class*='qtype_']"))
    .map((item, index) => {
      const link = item.querySelector("a[href*='/question/bank/editquestion/question.php']");
      return {
        cmid: String(cmid),
        editUrl: link?.href ?? "",
        name: cleanText(item.querySelector(".questionname")?.textContent),
        order: index + 1,
        qid: link ? numericParam(link.href, "id") : null,
        qtype: Array.from(item.classList).find((value) => value.startsWith("qtype_")) ?? "",
      };
    })
    .filter((entry) => entry.editUrl && entry.qid);
}

function serializeForm(form) {
  const params = new URLSearchParams();
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    if (control.disabled || !control.name) continue;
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

function protectedFormSnapshot(form) {
  const excluded = new Set(["questiontext[text]"]);
  const values = [];
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    const name = control.name;
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (
      !name
      || control.disabled
      || excluded.has(name)
      || ["hidden", "submit", "button", "file", "reset"].includes(type)
    ) continue;
    if (type === "checkbox" || type === "radio") {
      values.push([name, control.value ?? "", control.checked ? "checked" : "unchecked"]);
    } else if (control.tagName === "SELECT" && control.multiple) {
      values.push([name, Array.from(control.selectedOptions).map((option) => option.value)]);
    } else {
      values.push([name, control.value ?? ""]);
    }
  }
  return values;
}

function flattenTables(documentValue) {
  for (const table of documentValue.querySelectorAll("table")) {
    const replacement = documentValue.createElement("div");
    for (const row of table.querySelectorAll("tr")) {
      const rowBlock = documentValue.createElement("div");
      for (const cell of row.querySelectorAll(":scope > th, :scope > td")) {
        const cellBlock = documentValue.createElement("div");
        while (cell.firstChild) cellBlock.append(cell.firstChild);
        if (cleanText(cellBlock.textContent) || cellBlock.querySelector("img, iframe, video")) {
          rowBlock.append(cellBlock);
        }
      }
      if (rowBlock.childNodes.length > 0) replacement.append(rowBlock);
    }
    table.replaceWith(replacement);
  }
}

function sanitizeSourceHtml(sourceHtml) {
  const dom = new JSDOM(`<body>${String(sourceHtml ?? "")}</body>`);
  const documentValue = dom.window.document;
  try {
    for (const node of documentValue.querySelectorAll("script, style, form, input, textarea, button")) {
      node.remove();
    }
    flattenTables(documentValue);
    for (const font of documentValue.querySelectorAll("font")) {
      const span = documentValue.createElement("span");
      while (font.firstChild) span.append(font.firstChild);
      font.replaceWith(span);
    }
    for (const element of documentValue.body.querySelectorAll("*")) {
      const tagName = element.tagName.toLowerCase();
      const keep = new Map();
      if (tagName === "a" && element.getAttribute("href")) {
        keep.set("href", element.getAttribute("href"));
        keep.set("target", "_blank");
        keep.set("rel", "noopener noreferrer");
      }
      if (tagName === "img" && element.getAttribute("src")) {
        keep.set("src", element.getAttribute("src"));
        keep.set("alt", element.getAttribute("alt") ?? "");
        keep.set("style", "max-width:100%;height:auto;display:block;margin:0.8rem auto;");
      }
      if (["iframe", "video"].includes(tagName) && element.getAttribute("src")) {
        keep.set("src", element.getAttribute("src"));
        keep.set("style", "width:100%;max-width:720px;aspect-ratio:16/9;border:0;display:block;margin:0.8rem auto;");
        if (tagName === "iframe") keep.set("allowfullscreen", "");
      }
      for (const attribute of [...element.attributes]) element.removeAttribute(attribute.name);
      for (const [name, value] of keep) element.setAttribute(name, value);
    }
    for (const paragraph of documentValue.querySelectorAll("p")) {
      paragraph.setAttribute(
        "style",
        "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;color:#374151;margin:0 0 0.7rem 0;",
      );
    }
    for (const list of documentValue.querySelectorAll("ul, ol")) {
      list.setAttribute("style", "margin:0.5rem 0 0.8rem 0;padding-right:1.4rem;");
    }
    for (const item of documentValue.querySelectorAll("li")) {
      item.setAttribute("style", "margin:0.25rem 0;");
    }
    for (const anchor of documentValue.querySelectorAll("a[href]")) {
      anchor.setAttribute("style", "color:#1d4ed8;text-decoration:underline;font-weight:700;");
    }
    for (const empty of [...documentValue.querySelectorAll("p, div, span")].reverse()) {
      if (!cleanText(empty.textContent) && !empty.querySelector("img, iframe, video, br")) empty.remove();
    }
    return documentValue.body.innerHTML.trim();
  } finally {
    dom.window.close();
  }
}

function replacePromptBody(currentHtml, sourceHtml) {
  const dom = new JSDOM(`<body>${String(currentHtml ?? "")}</body>`);
  const documentValue = dom.window.document;
  try {
    const host = Array.from(documentValue.querySelectorAll("div[style]"))
      .find((element) => /min-width\s*:\s*0/iu.test(element.getAttribute("style") ?? "")
        && /font-size\s*:\s*1\.125rem/iu.test(element.getAttribute("style") ?? ""));
    if (!host) throw new Error("Question prompt content host was not found");
    const sanitized = sanitizeSourceHtml(sourceHtml);
    if (!cleanText(htmlText(sanitized))) throw new Error("Source prompt is empty after sanitizing");
    host.innerHTML = sanitized;
    return documentValue.body.innerHTML.trim();
  } finally {
    dom.window.close();
  }
}

function approvedCmids() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const allowed = new Set();
  const protectedSet = new Set();
  for (const unit of manifest.units ?? []) {
    for (const worksheet of unit.worksheets ?? []) {
      const cmid = cleanText(worksheet.cmid);
      if (!cmid) continue;
      (unit.protectedReason ? protectedSet : allowed).add(cmid);
    }
  }
  return { allowed, protectedSet };
}

function selectSourceMatch(entry) {
  const matches = (entry.matches ?? [])
    .filter((match) => match.field === "text")
    .filter((match) => /question|studentopen/iu.test(match.widgetType))
    .filter((match) => cleanText(match.sourceText).length > cleanText(entry.fullQuestionText).length + 20)
    .sort((left, right) =>
      Math.max(right.nameScore ?? 0, right.currentScore ?? 0)
        - Math.max(left.nameScore ?? 0, left.currentScore ?? 0)
        || cleanText(right.sourceText).length - cleanText(left.sourceText).length);
  return matches[0] ?? null;
}

async function loadQuestionForm(context, editUrl) {
  const page = await fetchPage(context, editUrl);
  const questionTextNode = page.document.querySelector("textarea[name='questiontext[text]']");
  const form = questionTextNode?.closest("form");
  if (!questionTextNode || !form) {
    page.dom.window.close();
    throw new Error(`Question form was not found: ${editUrl}`);
  }
  return { ...page, form, questionTextNode };
}

async function currentQuestion(context, target) {
  const page = await fetchPage(
    context,
    `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${target.cmid}`,
  );
  try {
    const links = questionLinks(page.document, target.cmid);
    return links.find((entry) => entry.qid === Number(target.questionId))
      ?? links.find((entry) => entry.name === target.questionName && entry.qtype === target.questionType)
      ?? null;
  } finally {
    page.dom.window.close();
  }
}

async function updateTarget(context, target) {
  const link = await currentQuestion(context, target);
  if (!link) throw new Error(`Current question was not found: ${target.cmid}/${target.questionId}`);
  const before = await loadQuestionForm(context, link.editUrl);
  try {
    const beforeHtml = before.questionTextNode.value;
    const nextHtml = replacePromptBody(beforeHtml, target.source.html);
    const protectedBefore = protectedFormSnapshot(before.form);
    const result = {
      activityName: target.activityName,
      beforeHtml,
      beforeText: htmlText(beforeHtml),
      cmid: target.cmid,
      expectedHtml: nextHtml,
      expectedText: htmlText(nextHtml),
      questionId: link.qid,
      questionName: link.name,
      sourceTaskId: target.source.taskId,
      sourceText: target.source.sourceText,
      unit: target.unit,
    };
    if (!APPLY) return { ...result, applied: false, ok: true };
    if (beforeHtml === nextHtml) {
      return {
        ...result,
        alreadyCorrect: true,
        applied: false,
        checks: {
          protectedFieldsExact: true,
          promptExact: true,
          sourceTextPresent: true,
        },
        ok: true,
      };
    }

    before.questionTextNode.value = nextHtml;
    const response = await context.post(before.form.action, {
      data: serializeForm(before.form).toString(),
      failOnStatusCode: false,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      maxRedirects: 10,
      timeout: 120_000,
    });
    const responseBody = await response.text();
    if (!response.ok() || !authenticated(response.url(), responseBody)) {
      throw new Error(`Question update failed: ${response.status()} ${response.url()}`);
    }

    const current = await currentQuestion(context, target);
    if (!current) throw new Error(`Updated question could not be found: ${target.cmid}`);
    const after = await loadQuestionForm(context, current.editUrl);
    try {
      const afterHtml = after.questionTextNode.value;
      const checks = {
        protectedFieldsExact:
          sha256(JSON.stringify(protectedFormSnapshot(after.form)))
            === sha256(JSON.stringify(protectedBefore)),
        promptExact: afterHtml === nextHtml,
        sourceTextPresent: compactComparableText(htmlText(afterHtml)).includes(
          compactComparableText(target.source.sourceText),
        ),
      };
      if (!Object.values(checks).every(Boolean)) {
        throw new Error(`Question verification failed: ${JSON.stringify(checks)}`);
      }
      return {
        ...result,
        afterHtml,
        afterQuestionId: current.qid,
        applied: true,
        checks,
        ok: true,
      };
    } finally {
      after.dom.window.close();
    }
  } finally {
    before.dom.window.close();
  }
}

function sanitizeError(error) {
  return (error instanceof Error ? error.message : String(error)).split(/\r?\n/u)[0];
}

function writeJson(name, value) {
  fs.writeFileSync(path.join(OUTPUT_DIR, name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function main() {
  const sourceAudit = JSON.parse(fs.readFileSync(INPUT_PATH, "utf8"));
  const { allowed, protectedSet } = approvedCmids();
  const unresolved = [];
  const targets = [];
  for (const entry of sourceAudit) {
    const cmid = cleanText(entry.cmid);
    if (protectedSet.has(cmid)) throw new Error(`Protected worksheet reached prompt fixer: ${cmid}`);
    if (!allowed.has(cmid)) {
      unresolved.push({ ...entry, reason: "Worksheet is outside the approved manifest" });
      continue;
    }
    const source = entry.ok ? selectSourceMatch(entry) : null;
    if (!source) {
      unresolved.push({ ...entry, reason: entry.error ?? "No verified longer source prompt" });
      continue;
    }
    targets.push({ ...entry, source });
  }

  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  const results = [];
  try {
    for (const target of targets) {
      try {
        results.push(await updateTarget(context, target));
      } catch (error) {
        results.push({
          activityName: target.activityName,
          cmid: target.cmid,
          error: sanitizeError(error),
          ok: false,
          questionId: target.questionId,
          unit: target.unit,
        });
      }
    }
  } finally {
    await context.dispose();
  }

  const report = {
    apply: APPLY,
    counts: {
      applied: results.filter((entry) => entry.applied).length,
      failed: results.filter((entry) => !entry.ok).length,
      targets: targets.length,
      unresolved: unresolved.length,
    },
    generatedAt: new Date().toISOString(),
    results,
    unresolved,
  };
  writeJson(APPLY ? "after-apply.json" : "dry-run.json", report);
  console.log(JSON.stringify({ apply: report.apply, counts: report.counts }, null, 2));
  if (report.counts.failed > 0) process.exitCode = 2;
}

await main().catch((error) => {
  writeJson("error.json", { message: sanitizeError(error) });
  console.error(sanitizeError(error));
  process.exit(1);
});
