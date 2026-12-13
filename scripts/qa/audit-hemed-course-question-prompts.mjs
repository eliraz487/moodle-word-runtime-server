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
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_PROMPT_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-prompt-audit",
);
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.HEMED_PROMPT_CONCURRENCY ?? "6", 10) || 6,
);
const UNIT_FILTER = cleanText(process.env.HEMED_PROMPT_UNIT ?? "");
const CMID_FILTER = cleanText(process.env.HEMED_PROMPT_CMID ?? "");

const STOP_WORDS = new Set([
  "את", "של", "על", "אל", "עם", "או", "גם", "אם", "כי", "מה", "מי", "זה", "זו", "זאת",
  "הוא", "היא", "הם", "הן", "בו", "בה", "בין", "כל", "לא", "כן", "לפי", "מתוך", "כיצד",
]);

if (!fs.existsSync(STORAGE_STATE_PATH)) {
  throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
}
if (!fs.existsSync(MANIFEST_PATH)) {
  throw new Error(`Missing approved course manifest: ${MANIFEST_PATH}`);
}
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function cleanText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/[\u200e\u200f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function writeJson(name, value) {
  fs.writeFileSync(
    path.join(OUTPUT_DIR, name),
    `${JSON.stringify(value, null, 2)}\n`,
    "utf8",
  );
}

function sanitizeError(error) {
  return (error instanceof Error ? error.message : String(error)).split(/\r?\n/u)[0];
}

function assertAuthenticated(responseUrl, body) {
  if (
    new URL(responseUrl).hostname !== new URL(ORIGIN).hostname
    || /lgn\.edu\.gov\.il|name=["']SAMLRequest["']|id=["']userName["']/iu.test(body)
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
        return { document: dom.window.document, dom, url: response.url() };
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

function pageLabel(slot) {
  let sibling = slot.previousElementSibling;
  while (sibling) {
    if (sibling.classList.contains("page") || sibling.classList.contains("pagenumber")) {
      const value = cleanText(sibling.querySelector("h4, .page-title, .pagenumber")?.textContent);
      if (value) return value;
    }
    sibling = sibling.previousElementSibling;
  }
  return "";
}

function numericParam(value, name) {
  try {
    const result = Number.parseInt(new URL(value).searchParams.get(name) ?? "", 10);
    return Number.isInteger(result) ? result : null;
  } catch {
    return null;
  }
}

function extractQuestions(documentValue) {
  return Array.from(documentValue.querySelectorAll(".slot")).map((slot, index) => {
    const link = slot.querySelector(".activityinstance a[href]");
    return {
      order: index + 1,
      pageLabel: pageLabel(slot),
      questionId: link ? numericParam(link.href, "id") : null,
      questionName: cleanText(slot.querySelector(".questionname")?.textContent),
      questionText: cleanText(slot.querySelector(".questiontext")?.textContent),
      questionType: Array.from(slot.classList).find((value) => value.startsWith("qtype_")) ?? "",
    };
  });
}

function promptFromName(value) {
  return cleanText(value)
    .replace(/^Page\s+\d+\s*-\s*(?:Question\s+\d+|Description)\s*-\s*/iu, "")
    .replace(/^עמוד\s+\d+\s*-\s*שאלה\s+\d+\s*-\s*/u, "")
    .replace(/\s*\.{3,}\s*$/u, "")
    .trim();
}

function normalizeComparable(value) {
  return cleanText(value)
    .replace(/^\[(?:Question|Video) Icon\]\s*/iu, "")
    .replace(/^\d+[.)]\s*/u, "")
    .replace(/["“”׳'״.,:;!?()[\]{}\-–—]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function tokens(value) {
  return normalizeComparable(value)
    .split(/\s+/u)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function contiguousOverlap(nameTokens, textTokens, size = 4) {
  const text = ` ${textTokens.join(" ")} `;
  for (let index = 0; index <= nameTokens.length - size; index += 1) {
    const phrase = nameTokens.slice(index, index + size).join(" ");
    if (text.includes(` ${phrase} `)) return { index, phrase };
  }
  return null;
}

function analyzeQuestion(question) {
  if (question.questionType === "qtype_description") return null;
  const namePrompt = promptFromName(question.questionName);
  const visibleText = normalizeComparable(question.questionText);
  if (namePrompt.length < 28 || visibleText.length < 8) return null;

  const nameTokens = tokens(namePrompt);
  const textTokens = tokens(visibleText);
  if (nameTokens.length < 6 || textTokens.length < 2) return null;

  const prefix = nameTokens.slice(0, Math.min(5, nameTokens.length));
  const visibleHead = new Set(textTokens.slice(0, 18));
  const prefixMatchCount = prefix.filter((token) => visibleHead.has(token)).length;
  const overlap = contiguousOverlap(nameTokens, textTokens, Math.min(4, textTokens.length));
  const likelyMissingPrefix = Boolean(overlap && overlap.index >= 3 && prefixMatchCount <= 1);
  const noMeaningfulOverlap = !overlap
    && prefixMatchCount === 0
    && nameTokens.slice(0, 10).filter((token) => new Set(textTokens).has(token)).length <= 1;
  if (!likelyMissingPrefix && !noMeaningfulOverlap) return null;

  return {
    likelyMissingPrefix,
    namePrompt,
    overlap,
    prefixMatchCount,
    visibleText,
  };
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
        results[index] = { error: sanitizeError(error), ok: false, ...items[index] };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
}

function approvedWorksheets() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const byCmid = new Map();
  for (const unit of manifest.units ?? []) {
    if (unit.protectedReason) continue;
    if (UNIT_FILTER && !cleanText(unit.title).includes(UNIT_FILTER)) continue;
    for (const worksheet of unit.worksheets ?? []) {
      const cmid = cleanText(worksheet.cmid);
      if (!cmid || (CMID_FILTER && cmid !== CMID_FILTER)) continue;
      if (!byCmid.has(cmid)) {
        byCmid.set(cmid, {
          activityName: cleanText(worksheet.activityName),
          categoryName: cleanText(unit.categoryName),
          cmid,
          unit: cleanText(unit.title),
        });
      }
    }
  }
  return [...byCmid.values()];
}

async function main() {
  const worksheets = approvedWorksheets();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const results = await mapConcurrent(worksheets, CONCURRENCY, async (worksheet) => {
      const url = `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${worksheet.cmid}`;
      const page = await fetchDocument(context, url);
      try {
        const questions = extractQuestions(page.document);
        const candidates = questions
          .map((question) => ({ question, analysis: analyzeQuestion(question) }))
          .filter((entry) => entry.analysis)
          .map((entry) => ({ ...entry.question, ...entry.analysis }));
        return {
          ...worksheet,
          candidates,
          ok: true,
          questionCount: questions.length,
        };
      } finally {
        page.dom.window.close();
      }
    });

    const candidates = results.flatMap((result) =>
      (result.candidates ?? []).map((candidate) => ({
        activityName: result.activityName,
        categoryName: result.categoryName,
        cmid: result.cmid,
        unit: result.unit,
        ...candidate,
      })),
    );
    const summary = {
      candidateCount: candidates.length,
      failedWorksheetCount: results.filter((result) => !result.ok).length,
      generatedAt: new Date().toISOString(),
      questionCount: results.reduce((sum, result) => sum + (result.questionCount ?? 0), 0),
      worksheetCount: worksheets.length,
    };
    writeJson("worksheet-results.json", results);
    writeJson("candidates.json", candidates);
    writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failedWorksheetCount > 0) process.exitCode = 2;
  } finally {
    await context.dispose();
  }
}

await main().catch((error) => {
  writeJson("error.json", {
    message: sanitizeError(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  console.error(error);
  process.exit(1);
});
