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
  process.env.HEMED_VIDEO_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/video-content-audit",
);
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.HEMED_VIDEO_CONCURRENCY ?? "5", 10) || 5,
);
const REQUEST_TIMEOUT_MS = Math.max(
  20_000,
  Number.parseInt(process.env.HEMED_VIDEO_REQUEST_TIMEOUT_MS ?? "60000", 10) || 60_000,
);
const REQUEST_ATTEMPTS = Math.max(
  1,
  Number.parseInt(process.env.HEMED_VIDEO_REQUEST_ATTEMPTS ?? "3", 10) || 3,
);
const UNIT_FILTER = cleanText(process.env.HEMED_VIDEO_UNIT ?? "");
const CMID_FILTERS = new Set(
  String(process.env.HEMED_VIDEO_CMID ?? "")
    .split(",")
    .map(cleanText)
    .filter(Boolean),
);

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
  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
    try {
      const response = await context.get(url, {
        failOnStatusCode: false,
        timeout: REQUEST_TIMEOUT_MS,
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
    if (attempt < REQUEST_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 750));
    }
  }
  throw lastError ?? new Error(`Could not load ${url}`);
}

async function mapConcurrent(items, concurrency, worker, onProgress = null) {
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
      if (onProgress) await onProgress(results[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
}

function readProgress(name, keyFor) {
  const progressPath = path.join(OUTPUT_DIR, name);
  if (!fs.existsSync(progressPath)) return new Map();
  try {
    const rows = JSON.parse(fs.readFileSync(progressPath, "utf8"));
    return new Map(rows.filter((row) => row?.ok).map((row) => [keyFor(row), row]));
  } catch {
    return new Map();
  }
}

function checkpointWriter(name, values, total, label, keyFor) {
  let handled = values.size;
  return (row) => {
    values.set(keyFor(row), row);
    handled += 1;
    if (handled % 5 === 0 || handled >= total) {
      writeJson(name, Array.from(values.values()));
    }
    if (handled % 25 === 0 || handled >= total) {
      console.log(`${label}: ${Math.min(handled, total)}/${total}`);
    }
  };
}

function approvedWorksheets() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const byCmid = new Map();
  for (const unit of manifest.units ?? []) {
    if (unit.protectedReason) continue;
    if (UNIT_FILTER && !cleanText(unit.title).includes(UNIT_FILTER)) continue;
    for (const worksheet of unit.worksheets ?? []) {
      const cmid = cleanText(worksheet.cmid);
      if (!cmid || (CMID_FILTERS.size > 0 && !CMID_FILTERS.has(cmid))) continue;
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

function numericParam(value, name) {
  try {
    const result = Number.parseInt(new URL(value).searchParams.get(name) ?? "", 10);
    return Number.isInteger(result) ? result : null;
  } catch {
    return null;
  }
}

function extractContentSummaries(documentValue, worksheet) {
  return Array.from(documentValue.querySelectorAll(".content a[href*='action=delete'][href*='id=']"))
    .map((deleteAnchor, index) => {
      const container = deleteAnchor.closest(".content");
      const editAnchor = container?.querySelector("a[href*='editcontent.php'][href*='id=']");
      const contentId = numericParam(deleteAnchor.href, "id")
        ?? (editAnchor ? numericParam(editAnchor.href, "id") : null);
      if (!contentId || !editAnchor) return null;
      return {
        ...worksheet,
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
  const html = form?.querySelector("textarea[name='html_editor[text]']")?.value ?? "";
  const contentName = cleanText(
    form?.querySelector("input[name='additionalcontentname']")?.value ?? summary.contentName,
  );
  return { ...summary, contentHtml: html, contentName };
}

function videoEvidence(html, contentName) {
  const dom = new JSDOM(`<body>${String(html ?? "")}</body>`);
  try {
    const iframes = Array.from(dom.window.document.querySelectorAll("iframe"));
    const iframeSources = iframes.map((iframe) => iframe.getAttribute("src") ?? "");
    const hasVideoElement = Boolean(dom.window.document.querySelector("video, source[type^='video/']"));
    const hasVideoIframe = iframeSources.some((src) =>
      /(?:youtube(?:-nocookie)?\.com|youtu\.be|player\.vimeo\.com|video)/iu.test(src),
    );
    const titleSignalsVideo = /(?:וידאו|סרטון|צפו)/u.test(
      `${contentName} ${cleanText(dom.window.document.body.textContent)}`,
    );
    const hasVideo = hasVideoElement || hasVideoIframe || (iframes.length > 0 && titleSignalsVideo);
    const hasVideoIcon = /lomdot\.education\.gov\.il\/sulamot\/tenlamilim\/video\.png/iu.test(html);
    const hasGrayInstructionBox = /#f8f9fa/iu.test(html)
      && /linear-gradient\(to left,\s*#d1d5db/iu.test(html)
      && /border-radius:\s*(?:18|20)px/iu.test(html);
    return {
      hasGrayInstructionBox,
      hasVideo,
      hasVideoElement,
      hasVideoIcon,
      hasVideoIframe,
      iframeSources,
      titleSignalsVideo,
    };
  } finally {
    dom.window.close();
  }
}

async function main() {
  const worksheets = approvedWorksheets();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const worksheetKey = (worksheet) => cleanText(worksheet.cmid);
    const worksheetProgress = readProgress("worksheet-progress.json", worksheetKey);
    const pendingWorksheets = worksheets.filter(
      (worksheet) => !worksheetProgress.has(worksheetKey(worksheet)),
    );
    const recordWorksheet = checkpointWriter(
      "worksheet-progress.json",
      worksheetProgress,
      worksheets.length,
      "Worksheet lists",
      worksheetKey,
    );
    await mapConcurrent(pendingWorksheets, CONCURRENCY, async (worksheet) => {
      const url = `${ORIGIN}/mod/moeworksheets/additionalcontentlist.php?cmid=${worksheet.cmid}`;
      const page = await fetchDocument(context, url);
      try {
        return {
          ...worksheet,
          contentPages: extractContentSummaries(page.document, worksheet),
          ok: true,
        };
      } finally {
        page.dom.window.close();
      }
    }, recordWorksheet);
    const worksheetResults = worksheets.map((worksheet) =>
      worksheetProgress.get(worksheetKey(worksheet))
        ?? { ...worksheet, error: "Missing worksheet scan result", ok: false },
    );
    writeJson("worksheet-results.json", worksheetResults);
    const summaries = worksheetResults.flatMap((result) => result.contentPages ?? []);
    writeJson("content-summaries.json", summaries);
    const contentKey = (summary) => `${cleanText(summary.cmid)}:${summary.contentId}`;
    const contentProgress = readProgress("content-page-progress.json", contentKey);
    const pendingSummaries = summaries.filter(
      (summary) => !contentProgress.has(contentKey(summary)),
    );
    const recordContent = checkpointWriter(
      "content-page-progress.json",
      contentProgress,
      summaries.length,
      "Content pages",
      contentKey,
    );
    await mapConcurrent(pendingSummaries, CONCURRENCY, async (summary) => {
      const page = await fetchDocument(context, summary.editUrl);
      try {
        const content = extractContentPage(page.document, summary);
        const evidence = videoEvidence(content.contentHtml, content.contentName);
        const result = {
          ...content,
          ...evidence,
          correctVideoDesign: !evidence.hasVideo
            || (evidence.hasVideoIcon && evidence.hasGrayInstructionBox),
          ok: true,
        };
        if (!evidence.hasVideo) delete result.contentHtml;
        return result;
      } finally {
        page.dom.window.close();
      }
    }, recordContent);
    const pages = summaries.map((summary) =>
      contentProgress.get(contentKey(summary))
        ?? { ...summary, error: "Missing content page scan result", ok: false },
    );
    const videoPages = pages.filter((page) => page.hasVideo);
    const candidates = videoPages.filter((page) => !page.correctVideoDesign);
    const summary = {
      candidateCount: candidates.length,
      contentPageCount: pages.length,
      failedContentPageCount: pages.filter((page) => !page.ok).length,
      failedWorksheetCount: worksheetResults.filter((result) => !result.ok).length,
      generatedAt: new Date().toISOString(),
      videoPageCount: videoPages.length,
      worksheetCount: worksheets.length,
    };
    writeJson("content-page-results.json", pages);
    writeJson("video-pages.json", videoPages);
    writeJson("candidates.json", candidates);
    writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failedContentPageCount > 0 || summary.failedWorksheetCount > 0) {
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
