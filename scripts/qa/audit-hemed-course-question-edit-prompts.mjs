import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const INPUT_PATH = path.resolve(
  process.env.HEMED_QUESTION_EDIT_INPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-context-audit-all/likely-lost.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_QUESTION_EDIT_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-edit-prompt-audit",
);
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.HEMED_QUESTION_EDIT_CONCURRENCY ?? "4", 10) || 4,
);

const STOP_WORDS = new Set([
  "את", "של", "על", "אל", "עם", "או", "גם", "אם", "כי", "מה", "מי", "זה", "זו", "זאת",
  "הוא", "היא", "הם", "הן", "בו", "בה", "בין", "כל", "לא", "כן", "לפי", "מתוך", "כיצד",
]);

if (!fs.existsSync(STORAGE_STATE_PATH)) {
  throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
}
if (!fs.existsSync(INPUT_PATH)) {
  throw new Error(`Missing question audit input: ${INPUT_PATH}`);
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

function comparable(value) {
  return cleanText(value)
    .replace(/^\[(?:Question|Video) Icon\]\s*/iu, "")
    .replace(/^\d+[.)]\s*/u, "")
    .replace(/["“”׳'״.,:;!?()[\]{}\-–—*]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function tokens(value) {
  return comparable(value)
    .split(/\s+/u)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function coverage(namePrompt, combinedText) {
  const sourceTokens = [...new Set(tokens(namePrompt).slice(0, 32))];
  const combinedTokens = new Set(tokens(combinedText));
  const matchedTokens = sourceTokens.filter((token) => combinedTokens.has(token));
  const missingTokens = sourceTokens.filter((token) => !combinedTokens.has(token));
  return {
    coverage: sourceTokens.length > 0 ? matchedTokens.length / sourceTokens.length : 1,
    matchedTokens,
    missingTokens,
    sourceTokenCount: sourceTokens.length,
  };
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
        results[index] = { ...items[index], error: sanitizeError(error), ok: false };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
}

function questionEditUrl(item) {
  const returnUrl = encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${item.cmid}`);
  return `${ORIGIN}/question/bank/editquestion/question.php?cmid=${item.cmid}&id=${item.questionId}&returnurl=${returnUrl}`;
}

async function main() {
  const candidates = JSON.parse(fs.readFileSync(INPUT_PATH, "utf8"));
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const results = await mapConcurrent(candidates, CONCURRENCY, async (candidate) => {
      const page = await fetchDocument(context, questionEditUrl(candidate));
      try {
        const questionHtml = page.document
          .querySelector("textarea[name='questiontext[text]']")?.value ?? "";
        const fullQuestionText = htmlText(questionHtml);
        const combinedText = cleanText(`${candidate.connectedText ?? ""} ${fullQuestionText}`);
        const result = coverage(candidate.namePrompt, combinedText);
        const likelyLostContent = result.sourceTokenCount >= 6
          && result.coverage < 0.55
          && result.missingTokens.length >= 5;
        return {
          ...candidate,
          fullQuestionHtml: questionHtml,
          fullQuestionText,
          fullQuestionCoverage: result.coverage,
          likelyLostContent,
          matchedTokens: result.matchedTokens,
          missingTokens: result.missingTokens,
          ok: true,
        };
      } finally {
        page.dom.window.close();
      }
    });
    const successful = results.filter((entry) => entry.ok);
    const likelyLost = successful.filter((entry) => entry.likelyLostContent);
    const summary = {
      assessedCount: successful.length,
      failedCount: results.filter((entry) => !entry.ok).length,
      generatedAt: new Date().toISOString(),
      inputCount: candidates.length,
      likelyLostCount: likelyLost.length,
    };
    writeJson("results.json", results);
    writeJson("likely-lost.json", likelyLost);
    writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failedCount > 0) process.exitCode = 2;
  } finally {
    await context.dispose();
  }
}

await main().catch((error) => {
  writeJson("error.json", {
    message: sanitizeError(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  console.error(sanitizeError(error));
  process.exit(1);
});
