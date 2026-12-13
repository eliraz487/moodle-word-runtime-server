import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const CMIDS = String(
  process.env.EZRA_BIBLE_LIVE_CMIDS
    ?? "1838712,1838713,1838714,1838715,1838716,1838719,1838720,1838721",
)
  .split(",")
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isInteger(value) && value > 0);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.EZRA_BIBLE_LIVE_OUTPUT
    ?? "output/qa/live/ezra-bible-design-and-answer-fix-course-16742-20260715",
);
const APPLY = String(process.env.EZRA_BIBLE_LIVE_APPLY ?? "false").toLowerCase() === "true";
const CONCURRENCY = Math.max(
  1,
  Math.min(6, Number.parseInt(process.env.EZRA_BIBLE_LIVE_CONCURRENCY ?? "4", 10) || 4),
);

const BIBLE_TEXT_STYLE =
  "font-family:Tahoma,Arial,sans-serif;font-size:18px;line-height:1.7;color:#2D3436;font-weight:400;";
const INLINE_TEACHER_ANSWER_PATTERN =
  /\(\s*(?:תשובה(?:\s+לדוגמה|\s+למורה)?|פתרון)\s*[:：-]\s*([^()]{1,600}?)\s*\)\s*[.]?/gu;
const STANDALONE_TEACHER_ANSWER_PATTERN =
  /^(?:תשובה(?:\s+לדוגמה|\s+למורה)?|פתרון|מחוון(?:\s+למורה)?)\s*[:：-]\s*(.+)$/u;
const COMMENTARY_PATTERN =
  /(?:פירוש|פרשנות|ביאור|מצודת|רש["״']?י|רד["״']?ק|רמב["״']?ן|מלבי["״']?ם|שטיינזלץ|אברבנאל|דעת\s+מקרא|תרגום\s+הרב)/u;
const SUMMARY_PATTERN = /^(?:מה\s+למדנו|נסכם|סיכום(?:\s+ביניים)?|חתימה)(?:\s|:|$)/u;
const THOUGHT_PATTERN = /^(?:\(?שאלת\s+חשיבה\)?|שאלה\s+למחשבה|למחשבה|חשבו)(?:\s|:|$)/u;
const INSTRUCTION_PATTERN =
  /^(?:קראו|צפו|האזינו|הקשיבו|התבוננו|השלימו|סמנו|גררו|התאימו|ענו|פתחו|חזרו\s+לציר|נחזור\s+לציר)(?:\s|:|$)/u;
const REFERENCE_HEADING_PATTERN =
  /^(?:עזרא|נחמיה|חגי|זכריה|מלאכי|ישעיהו|ירמיהו|תהילים|תהלים|דברים)(?:\s+[א-ת\d]|\s*$)/u;
const HEADING_PATTERN =
  /^(?:שיעור|פתיחה|איפה\s+אנחנו|מיהו|מיהי|הנביאים|בית\s+המקדש|תוכחת|הסיבה|שלושה|מהי|מהו|הרחבה|הצהרת|גליל|ההחמצה|התגובה|הסמכות|התגייסות|ההתנגדות|הסירוב|המשאבים|המטרה|ההתיישבות|פסוקים|בין\s+|רד["״']?ק|מלבי["״']?ם|ביאור)(?:\s|:|$)/u;

function ensureOutputDir() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function writeJson(fileName, payload) {
  ensureOutputDir();
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function normalizeText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function htmlText(value, removeDecorations = false) {
  const dom = new JSDOM(`<body>${String(value ?? "")}</body>`);
  try {
    const { document } = dom.window;
    if (removeDecorations) {
      for (const node of document.querySelectorAll("[data-word-bible-decoration]")) {
        node.remove();
      }
    }
    return normalizeText(document.body.textContent);
  } finally {
    dom.window.close();
  }
}

function normalizeAnswer(value) {
  return normalizeText(value)
    .replace(/^(?:תשובה(?:\s+לדוגמה|\s+למורה)?|פתרון|מחוון(?:\s+למורה)?)\s*[:：-]?\s*/u, "")
    .replace(/[\s.:：;,!?؟\-–—"'״”“‘’()[\]{}]+/gu, " ")
    .trim();
}

function isMeaningfulTeacherAnswer(value) {
  const normalized = normalizeAnswer(value);
  return normalized.length > 0 && !/^[_.־\-\s]+$/u.test(normalized);
}

function removeInlineTeacherAnswersFromText(value) {
  INLINE_TEACHER_ANSWER_PATTERN.lastIndex = 0;
  const output = normalizeText(value)
    .replace(INLINE_TEACHER_ANSWER_PATTERN, (fullMatch, answer) =>
      isMeaningfulTeacherAnswer(answer) ? "" : fullMatch
    )
    .replace(/([?؟!])\s*\.\s*$/u, "$1");
  INLINE_TEACHER_ANSWER_PATTERN.lastIndex = 0;
  return normalizeText(output);
}

function worksheetUrl(cmid) {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`;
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

async function mapConcurrent(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () => worker()),
  );
  return results;
}

function parseQuestionLinks(html, pageUrl, cmid) {
  const dom = new JSDOM(html, { url: pageUrl });
  try {
    const { document } = dom.window;
    return Array.from(document.querySelectorAll("li.activity"))
      .map((item) => {
        const link = item.querySelector("a[href*='/question/bank/editquestion/question.php']");
        if (!link?.href) return null;
        const questionId = Number.parseInt(new URL(link.href).searchParams.get("id") ?? "", 10);
        const typeClass = Array.from(item.classList).find((className) => className.startsWith("qtype_"));
        const questionName = normalizeText(item.querySelector(".questionname")?.textContent);
        return Number.isInteger(questionId) && questionName
          ? {
              cmid,
              editUrl: link.href,
              questionId,
              questionName,
              questionType: typeClass ?? "",
            }
          : null;
      })
      .filter(Boolean);
  } finally {
    dom.window.close();
  }
}

function fieldValue(field) {
  if (!field) return "";
  if (field.tagName === "SELECT") {
    return field.value || field.querySelector("option[selected]")?.getAttribute("value") || "";
  }
  return field.value ?? field.getAttribute("value") ?? "";
}

function extractQuestionFormHtml(html, questionId) {
  const source = String(html ?? "");
  const marker = source.search(/name=["']questiontext\[text\]["']/iu);
  if (marker < 0) {
    throw new Error(`Could not find question text field ${questionId}`);
  }
  const start = source.lastIndexOf("<form", marker);
  const endStart = source.indexOf("</form>", marker);
  if (start < 0 || endStart < 0) {
    throw new Error(`Could not isolate question form ${questionId}`);
  }
  return source.slice(start, endStart + "</form>".length);
}

function parseQuestionForm(html, pageUrl, question, includeDom = false) {
  const formHtml = extractQuestionFormHtml(html, question.questionId);
  const dom = new JSDOM(formHtml, { url: pageUrl });
  try {
    const { document } = dom.window;
    const questionTextNode = document.querySelector("textarea[name='questiontext[text]']");
    const nameNode = document.querySelector("input[name='name']");
    const form = questionTextNode?.closest("form") ?? null;
    if (!questionTextNode || !nameNode || !form) {
      throw new Error(`Could not parse question form ${question.questionId}`);
    }
    const graderInfoNode = document.querySelector("textarea[name='graderinfo[text]']");
    const auxiliaryHtmlFields = Array.from(form.querySelectorAll("textarea[name]"))
      .filter((field) => !["questiontext[text]", "graderinfo[text]"].includes(field.name))
      .map((field) => ({ name: field.name, value: fieldValue(field) }));
    const parsed = {
      auxiliaryHtmlFields,
      defaultMark: fieldValue(document.querySelector("input[name='defaultmark']")),
      formAction: form.action,
      graderInfoHtml: fieldValue(graderInfoNode),
      name: fieldValue(nameNode),
      questionTextHtml: fieldValue(questionTextNode),
    };
    if (includeDom) {
      return { ...parsed, dom, document, form, graderInfoNode, questionTextNode };
    }
    dom.window.close();
    return parsed;
  } catch (error) {
    dom.window.close();
    throw error;
  }
}

function normalizeBibleAuxiliaryHtml(value) {
  const dom = new JSDOM(`<body>${String(value ?? "")}</body>`);
  try {
    const { document } = dom.window;
    for (const element of document.body.querySelectorAll("[style]")) {
      const family = element.style.getPropertyValue("font-family");
      const hasLegacyFont = /Assistant|Segoe UI/iu.test(family);
      if (hasLegacyFont) {
        element.style.setProperty("font-family", "Tahoma, Arial, sans-serif");
      }
      const color = element.style.getPropertyValue("color").trim();
      if (hasLegacyFont && /^(?:#374151|rgb\(55,\s*65,\s*81\))$/iu.test(color)) {
        element.style.setProperty("color", "#2D3436");
      }
    }
    return document.body.innerHTML;
  } finally {
    dom.window.close();
  }
}

function serializeForm(form) {
  const params = new URLSearchParams();
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    if (control.disabled || !control.name) continue;
    const tag = control.tagName.toLowerCase();
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (type === "file" || type === "button" || type === "reset") continue;
    if ((type === "checkbox" || type === "radio") && !control.checked) continue;
    if (type === "submit" && control.name !== "submitbutton") continue;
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

async function getAuthenticatedPage(context, url, label) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await context.get(url, { failOnStatusCode: false, timeout: 120_000 });
    const body = await response.text();
    const finalUrl = response.url();
    const authenticated =
      finalUrl.startsWith(ORIGIN)
      && !/lgn\.edu\.gov\.il|my\.edu\.gov\.il/iu.test(finalUrl)
      && !/id=["']userName["']/iu.test(body);
    if (response.ok() && authenticated) {
      return { body, url: finalUrl };
    }
    lastError = new Error(`${label} failed (${response.status()}) at ${finalUrl}`);
    const retryable = authenticated && [429, 502, 503, 504].includes(response.status());
    if (!retryable || attempt === 4) throw lastError;
    await new Promise((resolve) => setTimeout(resolve, attempt * 1_500));
  }
  throw lastError;
}

async function fetchQuestionForm(context, question, includeDom = false) {
  const page = await getAuthenticatedPage(context, question.editUrl, `question ${question.questionId}`);
  return {
    ...question,
    ...parseQuestionForm(page.body, page.url, question, includeDom),
    formUrl: page.url,
  };
}

function cleanDefaultTypography(root) {
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (!element.style) continue;
    const family = element.style.getPropertyValue("font-family");
    if (/Assistant|Segoe UI/iu.test(family)) {
      element.style.removeProperty("font-family");
    }
    const defaults = [
      ["font-size", /^(?:18px|1\.125rem)$/u],
      ["line-height", /^1\.7$/u],
      ["color", /^(?:#374151|rgb\(55,\s*65,\s*81\))$/iu],
      ["font-weight", /^400$/u],
    ];
    for (const [property, pattern] of defaults) {
      if (pattern.test(element.style.getPropertyValue(property).trim())) {
        element.style.removeProperty(property);
      }
    }
    if (!element.getAttribute("style")?.trim()) {
      element.removeAttribute("style");
    }
  }
}

function extractTeacherAnswersFromDom(document) {
  const answers = [];
  const candidates = Array.from(document.querySelectorAll("p, li"));
  if (candidates.length === 0) candidates.push(document.body);
  for (const element of candidates) {
    const sourceText = normalizeText(element.textContent);
    if (!sourceText) continue;
    let changed = false;
    const cleanedText = sourceText.replace(
      INLINE_TEACHER_ANSWER_PATTERN,
      (fullMatch, answer) => {
        if (!isMeaningfulTeacherAnswer(answer)) return fullMatch;
        answers.push(normalizeText(answer));
        changed = true;
        return "";
      },
    );
    const standalone = sourceText.match(STANDALONE_TEACHER_ANSWER_PATTERN);
    if (!changed && standalone?.[1] && isMeaningfulTeacherAnswer(standalone[1])) {
      answers.push(normalizeText(standalone[1]));
      element.remove();
      continue;
    }
    if (changed) {
      element.textContent = normalizeText(cleanedText).replace(/([?؟!])\s*\.\s*$/u, "$1");
    }
  }
  return Array.from(new Set(answers.map(normalizeText).filter(Boolean)));
}

function bibleQuestionShell(innerHtml) {
  return [
    '<div class="word-bible-question" dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:800px;margin:18px 0 22px auto;box-sizing:border-box;">',
    '  <div style="display:flex;align-items:center;gap:12px;border-right:5px solid #16818D;padding:10px 15px;background-color:#FBFDFD;border-radius:10px;width:100%;box-sizing:border-box;">',
    '    <span data-word-bible-decoration="true" aria-hidden="true" style="font-size:21px;line-height:1;">📝</span>',
    '    <span data-word-bible-decoration="true" style="color:#16818D;font-size:19px;font-weight:800;font-family:Tahoma,Arial,sans-serif;line-height:1;">משימה</span>',
    "  </div>",
    `  <div style="${BIBLE_TEXT_STYLE}padding:16px 20px 4px;box-sizing:border-box;">${innerHtml}</div>`,
    "</div>",
  ].join("\n");
}

function isOldQuestionShell(element) {
  const style = element.getAttribute("style") ?? "";
  return (
    /max-width\s*:\s*800px/iu.test(style)
    && Array.from(element.querySelectorAll("div")).some((node) =>
      /linear-gradient\s*\(\s*to left\s*,\s*#d1d5db/iu.test(node.getAttribute("style") ?? ""),
    )
  );
}

function numberedQuestionCore(shell) {
  return Array.from(shell.querySelectorAll("div")).find((element) => {
    const style = element.getAttribute("style") ?? "";
    return /display\s*:\s*flex/iu.test(style)
      && /align-items\s*:\s*flex-start/iu.test(style)
      && element.querySelector("strong");
  }) ?? null;
}

function transformQuestionHtml(questionTextHtml, questionType) {
  const dom = new JSDOM(`<body>${String(questionTextHtml ?? "")}</body>`);
  try {
    const { document } = dom.window;
    const answers = extractTeacherAnswersFromDom(document);

    if (questionType === "qtype_description") {
      return {
        answers,
        html: transformContentHtml(document.body.innerHTML),
      };
    }

    if (!document.querySelector(".word-bible-question")) {
      const shells = Array.from(document.body.children).filter(isOldQuestionShell);
      if (shells.length > 0) {
        for (const shell of shells) {
          const core = numberedQuestionCore(shell);
          const holder = document.createElement("div");
          holder.innerHTML = core?.outerHTML ?? shell.innerHTML;
          cleanDefaultTypography(holder);
          const replacement = document.createElement("div");
          replacement.innerHTML = bibleQuestionShell(holder.innerHTML);
          shell.replaceWith(replacement.firstElementChild);
        }
      } else {
        const holder = document.createElement("div");
        holder.innerHTML = document.body.innerHTML;
        cleanDefaultTypography(holder);
        document.body.innerHTML = bibleQuestionShell(holder.innerHTML);
      }
    }

    cleanDefaultTypography(document.body);
    for (const element of document.querySelectorAll(".word-bible-question")) {
      element.style.fontFamily = "Tahoma, Arial, sans-serif";
    }
    for (const element of document.querySelectorAll("[class*='wordselect'], [class*='word-select']")) {
      element.style.fontFamily = "Tahoma, Arial, sans-serif";
      element.style.fontSize = "18px";
      element.style.lineHeight = "1.7";
    }
    return { answers, html: document.body.innerHTML.trim() };
  } finally {
    dom.window.close();
  }
}

function hasNiqqud(value) {
  return (String(value).match(/[\u0591-\u05C7]/gu) ?? []).length >= 4;
}

function fragmentFromTopLevel(element) {
  const clone = element.cloneNode(true);
  cleanDefaultTypography(clone);
  const style = element.getAttribute("style") ?? "";
  return element.tagName === "DIV" && /font-family\s*:\s*['"]?Assistant/iu.test(style)
    ? clone.innerHTML
    : clone.outerHTML;
}

function classifyContentItems(items) {
  let sourceMode = null;
  let foundPageTitle = false;
  return items.map((item, index) => {
    const { element, text } = item;
    const hasVideo = Boolean(element.querySelector("iframe, video"))
      || /(?:youtube\.com|youtu\.be|vimeo\.com)/iu.test(element.innerHTML);
    const hasLink = Boolean(element.querySelector("a[href]"));
    if (hasVideo) return { ...item, presentation: "video" };
    if (hasLink) return { ...item, presentation: "link" };
    if (SUMMARY_PATTERN.test(text)) {
      sourceMode = null;
      return { ...item, presentation: "summary" };
    }
    if (THOUGHT_PATTERN.test(text)) {
      sourceMode = null;
      return { ...item, presentation: "thought" };
    }
    if (INSTRUCTION_PATTERN.test(text)) {
      sourceMode = null;
      return { ...item, presentation: "instructions" };
    }
    if (COMMENTARY_PATTERN.test(text) && text.length <= 100) {
      sourceMode = "commentary";
      return { ...item, presentation: "sectionTitle" };
    }
    if (REFERENCE_HEADING_PATTERN.test(text) && text.length <= 80) {
      sourceMode = "scripture";
      return { ...item, presentation: "sectionTitle" };
    }
    if (hasNiqqud(text)) {
      return { ...item, presentation: sourceMode === "commentary" ? "commentary" : "scripture" };
    }
    const explicitHeading = HEADING_PATTERN.test(text)
      || (/^[^.!]{1,70}[?؟]?$/u.test(text) && index === 0);
    if (explicitHeading && !/^בס["״']ד$/u.test(text)) {
      sourceMode = null;
      const presentation = !foundPageTitle && (/^שיעור/u.test(text) || index === 0)
        ? "pageTitle"
        : "sectionTitle";
      foundPageTitle = foundPageTitle || presentation === "pageTitle";
      return { ...item, presentation };
    }
    sourceMode = null;
    return { ...item, presentation: "pageBody" };
  });
}

function groupContentItems(items) {
  const output = [];
  for (const item of items) {
    const previous = output.at(-1);
    const canMerge = previous
      && previous.presentation === item.presentation
      && !["pageTitle", "sectionTitle", "thought", "summary", "video", "link"].includes(
        item.presentation,
      );
    if (canMerge) {
      previous.fragments.push(item.fragment);
      previous.sourceTexts.push(item.text);
    } else {
      output.push({
        fragments: [item.fragment],
        presentation: item.presentation,
        sourceTexts: [item.text],
      });
    }
  }
  return output;
}

function renderBibleContentGroup(group) {
  const content = group.fragments.join("\n");
  if (group.presentation === "pageTitle") {
    return `<div class="word-bible-page-title" dir="rtl" style="direction:rtl;text-align:right;background-color:#16818D;color:#ffffff;padding:10px 15px;border-radius:8px;font-family:Tahoma,Arial,sans-serif;font-size:24px;line-height:1.45;font-weight:700;margin:20px 0;box-sizing:border-box;">${content}</div>`;
  }
  if (group.presentation === "sectionTitle") {
    return `<div class="word-bible-section-title" dir="rtl" style="direction:rtl;text-align:right;margin:20px 0 10px;color:#16818D;font-family:Tahoma,Arial,sans-serif;font-size:20px;line-height:1.5;font-weight:700;">${content}</div>`;
  }
  if (group.presentation === "instructions") {
    return [
      '<section class="word-bible-instructions" dir="rtl" style="direction:rtl;text-align:right;width:100%;margin:18px 0;box-sizing:border-box;">',
      '  <div style="display:flex;align-items:center;gap:12px;border-right:5px solid #16818D;padding:10px 15px;background-color:#FBFDFD;border-radius:10px;box-sizing:border-box;">',
      '    <span data-word-bible-decoration="true" aria-hidden="true" style="font-size:21px;line-height:1;">📝</span><strong data-word-bible-decoration="true" style="color:#16818D;font-size:19px;font-family:Tahoma,Arial,sans-serif;">משימה</strong>',
      "  </div>",
      `  <div style="${BIBLE_TEXT_STYLE}padding:14px 20px 2px;">${content}</div>`,
      "</section>",
    ].join("\n");
  }
  if (group.presentation === "thought") {
    return [
      '<section class="word-bible-thought" dir="rtl" style="direction:rtl;text-align:right;background:#ffffff;border:1.5px solid #16818D;border-radius:20px;padding:22px 24px;margin:20px 0;box-shadow:inset 0 0 0 3px #F0FBFC;box-sizing:border-box;">',
      '  <div data-word-bible-decoration="true" aria-hidden="true" style="width:46px;height:46px;margin:0 auto 10px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#DFF7F9;font-size:24px;">💡</div>',
      '  <div data-word-bible-decoration="true" style="text-align:center;color:#16818D;font-family:Tahoma,Arial,sans-serif;font-size:20px;font-weight:700;margin-bottom:10px;">שאלה למחשבה</div>',
      `  <div style="${BIBLE_TEXT_STYLE}">${content}</div>`,
      "</section>",
    ].join("\n");
  }
  if (group.presentation === "scripture") {
    return `<blockquote class="word-bible-scripture" dir="rtl" style="direction:rtl;text-align:right;position:relative;background:#DFF7F9;border:1px solid #16818D;border-radius:12px;padding:24px 32px;margin:18px 0;box-sizing:border-box;"><span data-word-bible-decoration="true" aria-hidden="true" style="position:absolute;right:10px;top:2px;color:#16818D;font-family:Georgia,serif;font-size:52px;line-height:1;opacity:.45;">״</span><div style="${BIBLE_TEXT_STYLE}color:#000000;">${content}</div></blockquote>`;
  }
  if (group.presentation === "commentary") {
    return `<blockquote class="word-bible-commentary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background:#FDF6E3;border:1px solid #B85C00;border-radius:12px;padding:24px 32px;margin:18px 0;box-sizing:border-box;"><span data-word-bible-decoration="true" aria-hidden="true" style="position:absolute;right:10px;top:2px;color:#B85C00;font-family:Georgia,serif;font-size:52px;line-height:1;opacity:.45;">״</span><div style="${BIBLE_TEXT_STYLE}">${content}</div></blockquote>`;
  }
  if (group.presentation === "summary") {
    return `<section class="word-bible-summary" dir="rtl" style="direction:rtl;text-align:right;background:#FFF6E9;border:2px dashed #B85C00;border-radius:12px;padding:20px 22px;margin:22px 0;box-sizing:border-box;"><div data-word-bible-decoration="true" style="color:#B85C00;font-family:Tahoma,Arial,sans-serif;font-size:20px;font-weight:700;margin-bottom:10px;">🏁 סיכום</div><div style="${BIBLE_TEXT_STYLE}">${content}</div></section>`;
  }
  if (group.presentation === "video") {
    return `<section class="word-bible-video" dir="rtl" style="direction:rtl;text-align:right;width:100%;margin:20px 0;box-sizing:border-box;"><div style="${BIBLE_TEXT_STYLE}background:#F0FBFC;border-right:5px solid #16818D;border-radius:10px;padding:15px 18px;">${content}</div></section>`;
  }
  if (group.presentation === "link") {
    return `<div class="word-bible-link" dir="rtl" style="${BIBLE_TEXT_STYLE}width:100%;margin:18px 0;text-align:right;">${content}</div>`;
  }
  return `<div class="word-bible-body" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;background:#ffffff;border-right:4px solid #16818D;border-radius:12px;padding:18px 20px;margin:14px 0;box-shadow:0 3px 12px rgba(22,129,141,0.08);box-sizing:border-box;">${content}</div>`;
}

function removeLegacyGradientShells(document) {
  const gradients = Array.from(document.querySelectorAll("[style]")).filter((element) =>
    /linear-gradient\s*\(\s*to left\s*,\s*#d1d5db/iu.test(element.getAttribute("style") ?? ""),
  );
  for (const gradient of gradients) {
    const inner = gradient.children.length === 1 ? gradient.firstElementChild : null;
    const source = inner ?? gradient;
    const legacyContainer = gradient.parentElement;
    const containerStyle = legacyContainer?.getAttribute("style") ?? "";
    const target =
      legacyContainer
      && /width\s*:\s*85%/iu.test(containerStyle)
      && /max-width\s*:\s*765px/iu.test(containerStyle)
        ? legacyContainer
        : gradient;
    target.replaceWith(...Array.from(source.childNodes));
  }
}

function transformContentHtml(contentHtml) {
  const dom = new JSDOM(`<body>${String(contentHtml ?? "")}</body>`);
  try {
    const { document } = dom.window;
    removeLegacyGradientShells(document);
    if (document.querySelector("[class*='word-bible-']")) {
      return document.body.innerHTML.trim();
    }
    const items = Array.from(document.body.children)
      .map((element) => ({
        element,
        fragment: fragmentFromTopLevel(element),
        text: normalizeText(element.textContent),
      }))
      .filter((item) => item.text || /<(?:img|iframe|video|table)\b/iu.test(item.fragment));
    return groupContentItems(classifyContentItems(items))
      .map(renderBibleContentGroup)
      .join("\n");
  } finally {
    dom.window.close();
  }
}

function appendTeacherAnswers(graderInfoHtml, answers) {
  let output = String(graderInfoHtml ?? "").trim();
  const existing = normalizeAnswer(output);
  for (const answer of answers) {
    const normalized = normalizeAnswer(answer);
    if (!normalized || existing.includes(normalized)) continue;
    const fragment = `<p>תשובה למורה: ${answer}</p>`;
    output = output ? `${output}\n${fragment}` : fragment;
  }
  return output;
}

async function loadWorksheetSnapshot(context, cmid) {
  const url = worksheetUrl(cmid);
  const [worksheetPage, questions, content] = await Promise.all([
    getAuthenticatedPage(context, url, `worksheet ${cmid}`),
    apiPost("/render/moodle-worksheet-questions", { worksheetUrl: url }, `questions ${cmid}`),
    apiPost("/render/moodle-worksheet-content-pages", { worksheetUrl: url }, `content ${cmid}`),
  ]);
  const links = parseQuestionLinks(worksheetPage.body, worksheetPage.url, cmid);
  if (links.length !== questions.questionCount) {
    throw new Error(`cmid=${cmid} question link count ${links.length} != API count ${questions.questionCount}`);
  }
  return { cmid, content, links, questions };
}

async function applyQuestionChange(context, candidate) {
  const current = await fetchQuestionForm(context, candidate, true);
  let requestData;
  try {
    if (sha256(current.questionTextHtml) !== candidate.beforeHash) {
      throw new Error(`Question ${candidate.questionId} changed after preflight`);
    }
    if (candidate.answers.length > 0 && !current.graderInfoNode) {
      throw new Error(`Question ${candidate.questionId} has an answer leak but no grader info field`);
    }
    current.questionTextNode.value = candidate.afterHtml;
    if (current.graderInfoNode) {
      if (sha256(current.graderInfoHtml) !== sha256(candidate.beforeGraderInfoHtml)) {
        throw new Error(`Question ${candidate.questionId} grader info changed after preflight`);
      }
      current.graderInfoNode.value = candidate.afterGraderInfoHtml;
    }
    for (const fieldChange of candidate.auxiliaryFieldChanges) {
      const field = current.document.getElementsByName(fieldChange.name)[0];
      if (!field || !("value" in field)) {
        throw new Error(
          `Question ${candidate.questionId} is missing field ${fieldChange.name}`,
        );
      }
      if (sha256(field.value) !== fieldChange.beforeHash) {
        throw new Error(
          `Question ${candidate.questionId} field ${fieldChange.name} changed after preflight`,
        );
      }
      field.value = fieldChange.afterHtml;
    }
    requestData = serializeForm(current.form).toString();
  } finally {
    current.dom.window.close();
  }
  const response = await context.post(current.formAction, {
    data: requestData,
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    maxRedirects: 10,
    timeout: 120_000,
  });
  const body = await response.text();
  ensureOutputDir();
  fs.writeFileSync(
    path.join(OUTPUT_DIR, `question-${candidate.questionId}-post-response.html`),
    body,
    "utf8",
  );
  const responseDom = new JSDOM(body);
  let formErrors;
  try {
    formErrors = Array.from(
      responseDom.window.document.querySelectorAll(
        ".error, .invalid-feedback, [data-fieldtype] .form-control-feedback, .alert-danger",
      ),
    )
      .map((node) => normalizeText(node.textContent))
      .filter(Boolean);
  } finally {
    responseDom.window.close();
  }
  if (formErrors.length > 0) {
    ensureOutputDir();
    fs.writeFileSync(
      path.join(OUTPUT_DIR, `question-${candidate.questionId}-form-errors.html`),
      body,
      "utf8",
    );
    throw new Error(
      `Question ${candidate.questionId} form validation failed: ${JSON.stringify(formErrors)}`,
    );
  }
  if (
    !response.ok()
    || !response.url().startsWith(ORIGIN)
    || /lgn\.edu\.gov\.il|id=["']userName["']/iu.test(body)
  ) {
    throw new Error(`Question ${candidate.questionId} update failed (${response.status()})`);
  }
  return { questionId: candidate.questionId, ok: true };
}

async function main() {
  if (!fs.existsSync(STORAGE_STATE_PATH)) {
    throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
  }
  ensureOutputDir();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const worksheets = [];
    for (const cmid of CMIDS) {
      console.log(`snapshot cmid=${cmid}`);
      worksheets.push(await loadWorksheetSnapshot(context, cmid));
    }
    const allLinks = worksheets.flatMap((worksheet) => worksheet.links);
    const forms = await mapConcurrent(
      allLinks,
      CONCURRENCY,
      (question) => fetchQuestionForm(context, question),
    );
    const formById = new Map(forms.map((form) => [form.questionId, form]));
    const questionCandidates = allLinks.map((question) => {
      const form = formById.get(question.questionId);
      const transformed = transformQuestionHtml(form.questionTextHtml, question.questionType);
      const auxiliaryFieldChanges = form.auxiliaryHtmlFields
        .map((field) => {
          const afterHtml = normalizeBibleAuxiliaryHtml(field.value);
          return {
            afterHash: sha256(afterHtml),
            afterHtml,
            afterText: htmlText(afterHtml, true),
            beforeHash: sha256(field.value),
            beforeHtml: field.value,
            beforeText: htmlText(field.value, true),
            name: field.name,
          };
        })
        .filter((field) => field.afterHtml !== field.beforeHtml);
      const normalizedGraderInfoHtml = normalizeBibleAuxiliaryHtml(form.graderInfoHtml);
      const afterGraderInfoHtml = appendTeacherAnswers(
        normalizedGraderInfoHtml,
        transformed.answers,
      );
      const beforeText = htmlText(form.questionTextHtml, true);
      const afterText = htmlText(transformed.html, true);
      return {
        ...question,
        afterGraderInfoHtml,
        afterHash: sha256(transformed.html),
        afterHtml: transformed.html,
        answers: transformed.answers,
        auxiliaryFieldChanges,
        auxiliaryTextPreserved: auxiliaryFieldChanges.every(
          (field) => field.afterText === field.beforeText,
        ),
        beforeDefaultMark: form.defaultMark,
        beforeGraderInfoHtml: form.graderInfoHtml,
        beforeHash: sha256(form.questionTextHtml),
        beforeHtml: form.questionTextHtml,
        afterText,
        beforeText,
        changed:
          transformed.html !== form.questionTextHtml
          || afterGraderInfoHtml !== form.graderInfoHtml
          || auxiliaryFieldChanges.length > 0,
        hasGraderInfoField: question.questionType === "qtype_essayautograde",
        textPreserved: afterText === removeInlineTeacherAnswersFromText(beforeText),
      };
    });
    const contentCandidates = worksheets.flatMap((worksheet) =>
      worksheet.content.contentPages.map((page) => {
        const afterHtml = transformContentHtml(page.contentHtml);
        const beforeText = htmlText(page.contentHtml, true);
        const afterText = htmlText(afterHtml, true);
        return {
          afterHash: sha256(afterHtml),
          afterHtml,
          beforeHash: sha256(page.contentHtml),
          beforeHtml: page.contentHtml,
          afterText,
          beforeText,
          changed: afterHtml !== page.contentHtml,
          cmid: worksheet.cmid,
          contentId: page.contentId,
          contentName: page.contentName,
          contentType: page.contentType,
          textPreserved: afterText === beforeText,
        };
      }),
    );
    const unresolvedAnswerLeaks = questionCandidates.filter(
      (candidate) => candidate.answers.length > 0 && !candidate.hasGraderInfoField,
    );
    const questionTextMismatches = questionCandidates.filter((candidate) => !candidate.textPreserved);
    const auxiliaryTextMismatches = questionCandidates.filter(
      (candidate) => !candidate.auxiliaryTextPreserved,
    );
    const contentTextMismatches = contentCandidates.filter((candidate) => !candidate.textPreserved);
    const invalidQuestionDesigns = questionCandidates.filter((candidate) =>
      candidate.questionType === "qtype_description"
        ? !/word-bible-/u.test(candidate.afterHtml)
        : !/word-bible-question/u.test(candidate.afterHtml),
    );
    const invalidContentDesigns = contentCandidates.filter(
      (candidate) => !/word-bible-/u.test(candidate.afterHtml),
    );
    const snapshots = worksheets.map((worksheet) => ({
      cmid: worksheet.cmid,
      content: worksheet.content.contentPages.map((page) => ({
        contentId: page.contentId,
        contentName: page.contentName,
        contentType: page.contentType,
      })),
      questions: worksheet.questions.questions.map((question) => ({
        pageLabel: question.pageLabel,
        questionId: question.questionId,
        questionName: question.questionName,
        questionType: question.questionType,
      })),
    }));
    const report = {
      apply: APPLY,
      cmids: CMIDS,
      counts: {
        answerLeaks: questionCandidates.reduce((sum, candidate) => sum + candidate.answers.length, 0),
        auxiliaryFieldChanges: questionCandidates.reduce(
          (sum, candidate) => sum + candidate.auxiliaryFieldChanges.length,
          0,
        ),
        auxiliaryTextMismatches: auxiliaryTextMismatches.length,
        changedContentPages: contentCandidates.filter((candidate) => candidate.changed).length,
        changedQuestions: questionCandidates.filter((candidate) => candidate.changed).length,
        contentTextMismatches: contentTextMismatches.length,
        contentPages: contentCandidates.length,
        invalidContentDesigns: invalidContentDesigns.length,
        invalidQuestionDesigns: invalidQuestionDesigns.length,
        questionTextMismatches: questionTextMismatches.length,
        questions: questionCandidates.length,
        unresolvedAnswerLeaks: unresolvedAnswerLeaks.length,
        worksheets: worksheets.length,
      },
      generatedAt: new Date().toISOString(),
      leakedAnswers: questionCandidates
        .filter((candidate) => candidate.answers.length > 0)
        .map((candidate) => ({
          answers: candidate.answers,
          cmid: candidate.cmid,
          hasGraderInfoField: candidate.hasGraderInfoField,
          questionId: candidate.questionId,
          questionName: candidate.questionName,
          questionType: candidate.questionType,
        })),
      snapshots,
      textMismatches: {
        auxiliaryFields: auxiliaryTextMismatches.flatMap((candidate) =>
          candidate.auxiliaryFieldChanges
            .filter((field) => field.afterText !== field.beforeText)
            .map((field) => ({
              afterText: field.afterText,
              beforeText: field.beforeText,
              cmid: candidate.cmid,
              fieldName: field.name,
              questionId: candidate.questionId,
              questionName: candidate.questionName,
            })),
        ),
        content: contentTextMismatches.map((candidate) => ({
          afterText: candidate.afterText,
          beforeText: candidate.beforeText,
          cmid: candidate.cmid,
          contentId: candidate.contentId,
          contentName: candidate.contentName,
        })),
        questions: questionTextMismatches.map((candidate) => ({
          afterText: candidate.afterText,
          beforeText: candidate.beforeText,
          cmid: candidate.cmid,
          questionId: candidate.questionId,
          questionName: candidate.questionName,
        })),
      },
    };
    writeJson("preflight-report.json", report);
    writeJson("preflight-backup.json", {
      contentPages: contentCandidates.map(({ afterHtml, ...candidate }) => candidate),
      questions: questionCandidates.map(({ afterHtml, ...candidate }) => candidate),
    });
    writeJson("planned-question-updates.json", questionCandidates
      .filter((candidate) => candidate.changed)
      .map((candidate) => ({
        afterGraderInfoHtml: candidate.afterGraderInfoHtml,
        afterHtml: candidate.afterHtml,
        answers: candidate.answers,
        auxiliaryFieldChanges: candidate.auxiliaryFieldChanges,
        beforeHash: candidate.beforeHash,
        cmid: candidate.cmid,
        questionId: candidate.questionId,
        questionName: candidate.questionName,
        questionType: candidate.questionType,
      })));
    if (!APPLY) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (
      unresolvedAnswerLeaks.length > 0
      || questionTextMismatches.length > 0
      || auxiliaryTextMismatches.length > 0
      || contentTextMismatches.length > 0
      || invalidQuestionDesigns.length > 0
      || invalidContentDesigns.length > 0
    ) {
      throw new Error(
        "Refusing to apply because the preflight invariants did not pass: "
        + JSON.stringify(report.counts),
      );
    }

    const progress = { contentUpdates: [], questionUpdates: [] };
    for (const worksheet of worksheets) {
      const pages = contentCandidates.filter(
        (candidate) => candidate.cmid === worksheet.cmid && candidate.changed,
      );
      if (pages.length === 0) {
        progress.contentUpdates.push({ cmid: worksheet.cmid, skipped: true });
        writeJson("apply-progress.json", progress);
        continue;
      }
      console.log(`update content cmid=${worksheet.cmid}`);
      const result = await apiPost(
        "/render/moodle-worksheet-content-pages/update-batch",
        {
          worksheetUrl: worksheetUrl(worksheet.cmid),
          contentPages: pages.map((page) => ({
            contentHtml: page.afterHtml,
            contentId: page.contentId,
            contentName: page.contentName,
            contentType: page.contentType ?? undefined,
          })),
        },
        `content update ${worksheet.cmid}`,
      );
      progress.contentUpdates.push({ cmid: worksheet.cmid, result });
      writeJson("apply-progress.json", progress);
    }

    const changedQuestions = questionCandidates.filter((candidate) => candidate.changed);
    const questionUpdates = await mapConcurrent(
      changedQuestions,
      CONCURRENCY,
      async (candidate, index) => {
        console.log(`update question ${index + 1}/${changedQuestions.length}: ${candidate.questionId}`);
        let result;
        try {
          result = await applyQuestionChange(context, candidate);
        } catch (error) {
          result = {
            error: error instanceof Error ? error.message : String(error),
            ok: false,
            questionId: candidate.questionId,
          };
          console.error(`question update failed ${candidate.questionId}: ${result.error}`);
        }
        progress.questionUpdates.push({ ...result, cmid: candidate.cmid });
        if (progress.questionUpdates.length % 10 === 0) {
          writeJson("apply-progress.json", progress);
        }
        return result;
      },
    );
    writeJson("apply-progress.json", progress);

    const afterWorksheets = [];
    for (const cmid of CMIDS) {
      console.log(`verify cmid=${cmid}`);
      afterWorksheets.push(await loadWorksheetSnapshot(context, cmid));
    }
    const currentLinks = afterWorksheets.flatMap((worksheet) => worksheet.links);
    const currentForms = await mapConcurrent(
      currentLinks,
      CONCURRENCY,
      (question) => fetchQuestionForm(context, question),
    );
    const currentByName = new Map(currentForms.map((form) => [`${form.cmid}:${form.name}`, form]));
    const questionChecks = questionCandidates.map((before) => {
      const current = currentByName.get(`${before.cmid}:${before.questionName}`);
      const currentAuxiliaryByName = new Map(
        (current?.auxiliaryHtmlFields ?? []).map((field) => [field.name, field.value]),
      );
      const currentQuestionHtml = [
        current?.questionTextHtml ?? "",
        current?.graderInfoHtml ?? "",
        ...(current?.auxiliaryHtmlFields ?? []).map((field) => field.value),
      ].join("\n");
      const checks = {
        answerMovedToGrader:
          before.answers.length === 0
          || before.answers.every((answer) =>
            normalizeAnswer(current?.graderInfoHtml).includes(normalizeAnswer(answer)),
          ),
        auxiliaryFieldsExact: before.auxiliaryFieldChanges.every((fieldChange) => {
          const currentValue = currentAuxiliaryByName.get(fieldChange.name);
          if (currentValue === undefined) return false;
          const hadExplicitLegacyFont = /Assistant|Segoe UI/iu.test(fieldChange.beforeHtml);
          const hadLegacyColor = /#374151|rgb\(55,\s*65,\s*81\)/iu.test(fieldChange.beforeHtml);
          return htmlText(currentValue, true) === fieldChange.beforeText
            && !/Assistant|Segoe UI/iu.test(currentValue)
            && (!hadExplicitLegacyFont || /Tahoma/iu.test(currentValue))
            && (!hadLegacyColor || /#2D3436|rgb\(45,\s*52,\s*54\)/iu.test(currentValue));
        }),
        defaultMarkExact: current?.defaultMark === before.beforeDefaultMark,
        graderInfoExact:
          normalizeAnswer(current?.graderInfoHtml)
          === normalizeAnswer(before.afterGraderInfoHtml),
        hasBibleProfile:
          before.questionType === "qtype_description"
            ? /word-bible-/u.test(current?.questionTextHtml ?? "")
            : /word-bible-question/u.test(current?.questionTextHtml ?? ""),
        nameExact: current?.name === before.questionName,
        noAssistant: !/Assistant|Segoe UI/iu.test(currentQuestionHtml),
        noInlineAnswer: !INLINE_TEACHER_ANSWER_PATTERN.test(htmlText(current?.questionTextHtml)),
        noOldShell: !/linear-gradient\s*\(\s*to left\s*,\s*#d1d5db/iu.test(
          currentQuestionHtml,
        ),
        expectedGraderPresent:
          before.answers.length === 0
          || normalizeAnswer(current?.graderInfoHtml)
            === normalizeAnswer(before.afterGraderInfoHtml),
      };
      INLINE_TEACHER_ANSWER_PATTERN.lastIndex = 0;
      return {
        checks,
        cmid: before.cmid,
        currentQuestionId: current?.questionId ?? null,
        ok: Object.values(checks).every(Boolean),
        questionName: before.questionName,
      };
    });
    const currentContentById = new Map(
      afterWorksheets.flatMap((worksheet) =>
        worksheet.content.contentPages.map((page) => [`${worksheet.cmid}:${page.contentId}`, page]),
      ),
    );
    const contentChecks = contentCandidates.map((before) => {
      const current = currentContentById.get(`${before.cmid}:${before.contentId}`);
      const checks = {
        hasBibleProfile: /word-bible-/u.test(current?.contentHtml ?? ""),
        idExact: current?.contentId === before.contentId,
        nameExact: current?.contentName === before.contentName,
        noAssistant: !/Assistant/iu.test(current?.contentHtml ?? ""),
        noOldShell: !/linear-gradient\s*\(\s*to left\s*,\s*#d1d5db/iu.test(
          current?.contentHtml ?? "",
        ),
        textExact: htmlText(current?.contentHtml, true) === before.beforeText,
        typeExact: String(current?.contentType ?? "") === String(before.contentType ?? ""),
      };
      return {
        checks,
        cmid: before.cmid,
        contentId: before.contentId,
        contentName: before.contentName,
        ok: Object.values(checks).every(Boolean),
      };
    });
    const structureChecks = snapshots.map((before) => {
      const current = afterWorksheets.find((worksheet) => worksheet.cmid === before.cmid);
      const checks = {
        contentIdentityExact:
          JSON.stringify(current?.content.contentPages.map((page) => ({
            contentId: page.contentId,
            contentName: page.contentName,
            contentType: page.contentType,
          }))) === JSON.stringify(before.content),
        questionStructureExact:
          JSON.stringify(current?.questions.questions.map((question) => ({
            pageLabel: question.pageLabel,
            questionName: question.questionName,
            questionType: question.questionType,
          }))) === JSON.stringify(before.questions.map(({ questionId: _questionId, ...question }) => question)),
      };
      return { checks, cmid: before.cmid, ok: Object.values(checks).every(Boolean) };
    });
    const final = {
      allPassed:
        questionUpdates.every((update) => update.ok)
        && questionChecks.every((item) => item.ok)
        && contentChecks.every((item) => item.ok)
        && structureChecks.every((item) => item.ok),
      completedAt: new Date().toISOString(),
      counts: report.counts,
      contentChecks,
      questionChecks,
      structureChecks,
    };
    writeJson("final-verification.json", final);
    console.log(JSON.stringify({
      allPassed: final.allPassed,
      contentPassed: contentChecks.filter((item) => item.ok).length,
      questionsPassed: questionChecks.filter((item) => item.ok).length,
      structuresPassed: structureChecks.filter((item) => item.ok).length,
    }, null, 2));
    if (!final.allPassed) process.exitCode = 1;
  } finally {
    await context.dispose();
  }
}

await main();
