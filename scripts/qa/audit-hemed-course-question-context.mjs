import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const CANDIDATES_PATH = path.resolve(
  process.env.HEMED_PROMPT_CANDIDATES
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-prompt-audit-all/candidates.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_CONTEXT_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-context-audit",
);
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.HEMED_CONTEXT_CONCURRENCY ?? "5", 10) || 5,
);

const STOP_WORDS = new Set([
  "את", "של", "על", "אל", "עם", "או", "גם", "אם", "כי", "מה", "מי", "זה", "זו", "זאת",
  "הוא", "היא", "הם", "הן", "בו", "בה", "בין", "כל", "לא", "כן", "לפי", "מתוך", "כיצד",
]);

if (!fs.existsSync(STORAGE_STATE_PATH)) {
  throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
}
if (!fs.existsSync(CANDIDATES_PATH)) {
  throw new Error(`Missing prompt candidates: ${CANDIDATES_PATH}`);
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

function numericParam(value, name) {
  try {
    const result = Number.parseInt(new URL(value).searchParams.get(name) ?? "", 10);
    return Number.isInteger(result) ? result : null;
  } catch {
    return null;
  }
}

function extractContentSummaries(documentValue, cmid) {
  return Array.from(documentValue.querySelectorAll(".content a[href*='action=delete'][href*='id=']"))
    .map((deleteAnchor, index) => {
      const container = deleteAnchor.closest(".content");
      const editAnchor = container?.querySelector("a[href*='editcontent.php'][href*='id=']");
      const contentId = numericParam(deleteAnchor.href, "id")
        ?? (editAnchor ? numericParam(editAnchor.href, "id") : null);
      if (!contentId || !editAnchor) return null;
      return {
        cmid,
        contentId,
        contentName: cleanText(container.querySelector(".contentname")?.textContent),
        editUrl: new URL(editAnchor.href, ORIGIN).toString(),
        order: index + 1,
      };
    })
    .filter(Boolean);
}

function extractContentPage(documentValue, summary) {
  const form = documentValue.querySelector("form[action*='editcontent.php']")
    ?? Array.from(documentValue.querySelectorAll("form"))
      .find((candidate) => candidate.querySelector("input[name='additionalcontentname']"));
  return {
    ...summary,
    contentHtml: form?.querySelector("textarea[name='html_editor[text]']")?.value ?? "",
    contentName: cleanText(
      form?.querySelector("input[name='additionalcontentname']")?.value ?? summary.contentName,
    ),
  };
}

function pageNumber(value) {
  const number = Number.parseInt(String(value ?? "").match(/\d+/u)?.[0] ?? "", 10);
  return Number.isInteger(number) && number > 0 ? number : null;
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

async function main() {
  const candidates = JSON.parse(fs.readFileSync(CANDIDATES_PATH, "utf8"));
  const cmids = [...new Set(candidates.map((candidate) => String(candidate.cmid)))];
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const contentLists = await mapConcurrent(cmids, CONCURRENCY, async (cmid) => {
      const page = await fetchDocument(
        context,
        `${ORIGIN}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`,
      );
      try {
        return { cmid, ok: true, pages: extractContentSummaries(page.document, cmid) };
      } finally {
        page.dom.window.close();
      }
    });
    const contentSummaries = contentLists.flatMap((entry) => entry.pages ?? []);
    const contentPages = await mapConcurrent(contentSummaries, CONCURRENCY, async (summary) => {
      const page = await fetchDocument(context, summary.editUrl);
      try {
        return { ...extractContentPage(page.document, summary), ok: true };
      } finally {
        page.dom.window.close();
      }
    });
    const contentById = new Map(
      contentPages.filter((page) => page.ok).map((page) => [`${page.cmid}:${page.contentId}`, page]),
    );

    const connectionKeys = [...new Set(candidates.map((candidate) => {
      const number = pageNumber(candidate.pageLabel);
      return number ? `${candidate.cmid}:${number}` : "";
    }).filter(Boolean))];
    const connections = await mapConcurrent(connectionKeys, CONCURRENCY, async (key) => {
      const [cmid, pageValue] = key.split(":");
      const page = await fetchDocument(
        context,
        `${ORIGIN}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${pageValue}`,
      );
      try {
        const selected = page.document.querySelector("select[name='contents']");
        return {
          cmid,
          contentId: Number.parseInt(selected?.value ?? "0", 10) || 0,
          key,
          ok: Boolean(selected),
          page: Number(pageValue),
        };
      } finally {
        page.dom.window.close();
      }
    });
    const connectionByKey = new Map(connections.map((entry) => [entry.key, entry]));

    const assessed = candidates.map((candidate) => {
      const number = pageNumber(candidate.pageLabel);
      const connection = connectionByKey.get(`${candidate.cmid}:${number}`);
      const content = connection?.contentId
        ? contentById.get(`${candidate.cmid}:${connection.contentId}`)
        : null;
      const connectedText = content ? htmlText(content.contentHtml) : "";
      const combinedText = cleanText(`${connectedText} ${candidate.visibleText}`);
      const result = coverage(candidate.namePrompt, combinedText);
      const likelyLostContent = result.sourceTokenCount >= 6
        && result.coverage < 0.55
        && result.missingTokens.length >= 5;
      return {
        ...candidate,
        combinedCoverage: result.coverage,
        connectedContentId: connection?.contentId ?? 0,
        connectedContentName: content?.contentName ?? "",
        connectedText,
        likelyLostContent,
        matchedTokens: result.matchedTokens,
        missingTokens: result.missingTokens,
      };
    });
    const likelyLost = assessed.filter((entry) => entry.likelyLostContent);
    const summary = {
      assessedCount: assessed.length,
      candidateWorksheetCount: cmids.length,
      connectionFailureCount: connections.filter((entry) => !entry.ok).length,
      contentFailureCount: contentPages.filter((entry) => !entry.ok).length,
      generatedAt: new Date().toISOString(),
      likelyLostCount: likelyLost.length,
      listFailureCount: contentLists.filter((entry) => !entry.ok).length,
    };
    writeJson("content-lists.json", contentLists);
    writeJson("connections.json", connections);
    writeJson("assessed.json", assessed);
    writeJson("likely-lost.json", likelyLost);
    writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.connectionFailureCount + summary.contentFailureCount + summary.listFailureCount > 0) {
      process.exitCode = 2;
    }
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
