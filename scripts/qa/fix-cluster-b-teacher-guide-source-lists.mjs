import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";

dotenv.config({ path: path.resolve(".env") });

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
const OUTPUT_DIR = path.resolve(
  process.env.MOODLE_GUIDE_SOURCES_FIX_OUTPUT_DIR
    ?? "output/qa/live/fix-cluster-b-teacher-guide-source-lists-2026-04-28",
);
const LIVE_HTML_PATH = path.resolve(
  process.env.MOODLE_GUIDE_SOURCES_FIX_LIVE_HTML_PATH
    ?? "output/qa/live/cluster-b-live-2026-04-28.html",
);
const ROOT_FINGERPRINT_PATH = path.resolve(
  process.env.MOODLE_GUIDE_SOURCES_FIX_ROOT_FINGERPRINT_PATH
    ?? "output/qa/live/root-guide-content-fingerprint.json",
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const COURSE_URL =
  process.env.MOODLE_CLUSTER_B_URL
  ?? "https://artzi.lms.education.gov.il/course/view.php?id=16789&sectionid=214592";
const COURSE_ID = (() => {
  try {
    return new URL(COURSE_URL).searchParams.get("id")?.trim() || "16789";
  } catch {
    return "16789";
  }
})();
const DRY_RUN =
  String(process.env.MOODLE_GUIDE_SOURCES_FIX_DRY_RUN ?? "false").toLowerCase() === "true";
const LIMIT = Math.max(
  0,
  Number.parseInt(process.env.MOODLE_GUIDE_SOURCES_FIX_LIMIT ?? "0", 10) || 0,
);
const REQUEST_TIMEOUT_MS = Math.max(
  15_000,
  Number.parseInt(process.env.MOODLE_GUIDE_SOURCES_FIX_REQUEST_TIMEOUT_MS ?? "180000", 10)
    || 180_000,
);
const HTTP_LOGIN_HEADLESS =
  String(process.env.MOODLE_HTTP_LOGIN_HEADLESS ?? "true").toLowerCase() === "true";
const MOODLE_USERNAME = String(process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = String(process.env.MOODLE_PASSWORD ?? "").trim();

const REPORT_PATHS = [
  path.resolve("output/qa/live/cluster-b-create-2026-04-23/batch-report.json"),
  path.resolve("output/qa/live/cluster-b-missing-transfer-2026-04-23/batch-report.json"),
];

const TARGET_WORKS = [
  "ישנה בחיק ילדות / יהודה הלוי",
  "להשאיר / שלמה טנאי",
  "השחיינים / אגי משעול",
  "אינני יכול להביא / אורי ברנשטיין",
  "מתנה / חמוטל בר־יוסף",
  "המדינה שכחה תינוק במכונית (וזה אתה) / אודי שרבני",
  "על חופש היצירה בעידן הלאומי / סלמאן מצאלחה",
  "איתקה / קונסטנדינוס קוואפיס",
];

const BLOCK_SELECTOR = "p, div, li";

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeText(filePath, value) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, value, "utf8");
}

function writeJson(filePath, payload) {
  writeText(filePath, JSON.stringify(payload, null, 2));
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function normalizeWhitespace(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeForMatch(value) {
  return normalizeWhitespace(value)
    .replace(/[“”„‟"׳״'`´]/g, "")
    .replace(/[()]/g, " ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/[־–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeFileSegment(value) {
  const normalized = normalizeWhitespace(value)
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, "-")
    .slice(0, 80);
  return normalized || "target";
}

function canonicalWorkForValue(value) {
  const normalized = normalizeForMatch(value);
  for (const target of TARGET_WORKS) {
    if (normalized.includes(normalizeForMatch(target))) {
      return target;
    }
  }
  return null;
}

function isTeacherGuideLesson(unitName, lesson) {
  if (String(lesson?.kind ?? "") !== "page") {
    return false;
  }

  const unit = normalizeForMatch(unitName);
  const lessonName = normalizeForMatch(lesson?.lessonName ?? "");
  const createdPageName = normalizeForMatch(lesson?.createdPageName ?? "");

  if (lessonName.includes("מדריך למורה") || createdPageName.includes("מדריך למורה")) {
    return true;
  }

  return Boolean(unit) && (lessonName === unit || createdPageName === unit);
}

function loadArtifactTargets() {
  const targets = new Map();

  for (const reportPath of REPORT_PATHS) {
    if (!fs.existsSync(reportPath)) {
      throw new Error(`Missing report file: ${reportPath}`);
    }

    const report = readJson(reportPath);
    for (const unit of Array.isArray(report.units) ? report.units : []) {
      const unitName = String(unit.unitName ?? unit.name ?? "").trim();
      const workTitle = canonicalWorkForValue(unitName);
      if (!workTitle) {
        continue;
      }

      const teacherGuideLesson = (Array.isArray(unit.lessons) ? unit.lessons : []).find((lesson) =>
        isTeacherGuideLesson(unitName, lesson) && String(lesson.renderArtifactDir ?? "").trim(),
      );
      if (!teacherGuideLesson) {
        continue;
      }

      targets.set(workTitle, {
        artifactFallbackPageUrl: String(teacherGuideLesson.createdPageUrl ?? "").trim() || null,
        artifactCreatedPageName: String(teacherGuideLesson.createdPageName ?? "").trim() || null,
        artifactLessonName: String(teacherGuideLesson.lessonName ?? "").trim() || null,
        renderArtifactDir: String(teacherGuideLesson.renderArtifactDir).trim(),
        sourceReportPath: reportPath,
        unitName,
        workTitle,
      });
    }
  }

  return targets;
}

function extractSectionTitle(section) {
  const titleElement = section.querySelector("h3.sectionname div");
  if (!titleElement) {
    return "";
  }

  return normalizeWhitespace(titleElement.textContent ?? "");
}

function isTeacherGuideActivityName(activityName, workTitle) {
  const normalizedActivityName = normalizeForMatch(activityName);
  if (!normalizedActivityName) {
    return false;
  }
  if (normalizedActivityName.includes("מדריך למורה")) {
    return true;
  }
  return normalizedActivityName === normalizeForMatch(workTitle);
}

function buildPageCreateUrl(sectionNumber) {
  const normalizedSectionNumber = normalizeWhitespace(sectionNumber);
  if (!normalizedSectionNumber) {
    return null;
  }

  return `https://artzi.lms.education.gov.il/course/modedit.php?add=page&type&course=${COURSE_ID}&section=${normalizedSectionNumber}&return=0`;
}

function loadLiveSectionState() {
  const sectionState = new Map();

  if (!fs.existsSync(LIVE_HTML_PATH)) {
    return sectionState;
  }

  const dom = new JSDOM(fs.readFileSync(LIVE_HTML_PATH, "utf8"));
  const sections = Array.from(dom.window.document.querySelectorAll("li.section.course-section"));

  for (const section of sections) {
    const workTitle = canonicalWorkForValue(extractSectionTitle(section));
    if (!workTitle) {
      continue;
    }

    const pageItems = Array.from(section.querySelectorAll("li.activity-wrapper.page"));
    const teacherGuidePage = pageItems.find((item) => {
      const activityName =
        item.querySelector("[data-region='activity-card']")?.getAttribute("data-activityname")
        ?? item.textContent
        ?? "";
      return isTeacherGuideActivityName(activityName, workTitle);
    });

    const pageUrl = teacherGuidePage
      ?.querySelector("a[href*='/mod/page/view.php?id=']")
      ?.getAttribute("href")
      ?.trim();

    sectionState.set(workTitle, {
      pageUrl: pageUrl || null,
      sectionId: normalizeWhitespace(section.getAttribute("data-id") ?? ""),
      sectionNumber: normalizeWhitespace(section.getAttribute("data-number") ?? ""),
    });
  }

  return sectionState;
}

function loadRootGuideCandidates() {
  const candidates = new Map();
  if (!fs.existsSync(ROOT_FINGERPRINT_PATH)) {
    return candidates;
  }

  const rows = readJson(ROOT_FINGERPRINT_PATH);
  for (const row of Array.isArray(rows) ? rows : []) {
    const workTitle = canonicalWorkForValue(row.snippet ?? "");
    if (!workTitle) {
      continue;
    }

    const cmid = normalizeWhitespace(row.cmid ?? "");
    if (!cmid) {
      continue;
    }

    candidates.set(workTitle, `https://artzi.lms.education.gov.il/mod/page/view.php?id=${cmid}`);
  }

  return candidates;
}

function buildTargetQueue() {
  const artifactTargets = loadArtifactTargets();
  const liveSectionState = loadLiveSectionState();
  const rootGuideCandidates = loadRootGuideCandidates();
  const queue = [];

  for (const workTitle of TARGET_WORKS) {
    const artifact = artifactTargets.get(workTitle);
    if (!artifact) {
      queue.push({
        status: "missing-artifact",
        workTitle,
      });
      continue;
    }

    const pageUrlCandidates = [];
    const liveState = liveSectionState.get(workTitle) ?? null;
    const livePageUrl = liveState?.pageUrl ?? null;
    if (livePageUrl) {
      pageUrlCandidates.push(livePageUrl);
    } else {
      const rootGuideUrl = rootGuideCandidates.get(workTitle);
      if (rootGuideUrl) {
        pageUrlCandidates.push(rootGuideUrl);
      }
      if (artifact.artifactFallbackPageUrl) {
        pageUrlCandidates.push(artifact.artifactFallbackPageUrl);
      }
    }

    queue.push({
      ...artifact,
      createPageUrl: buildPageCreateUrl(liveState?.sectionNumber ?? ""),
      currentSectionId: liveState?.sectionId ?? null,
      currentSectionNumber: liveState?.sectionNumber ?? null,
      livePageUrl: livePageUrl ?? null,
      pageUrlCandidates: Array.from(new Set(pageUrlCandidates.filter(Boolean))),
      status: "ready",
    });
  }

  return LIMIT > 0 ? queue.slice(0, LIMIT) : queue;
}

function contentLooksLikeSourceList(contentHtml) {
  const normalizedText = normalizeForMatch(
    new JSDOM(`<body>${contentHtml}</body>`).window.document.body.textContent ?? "",
  );
  return normalizedText.includes("רשימת מקורות");
}

function normalizeBlockText(value) {
  return normalizeWhitespace(
    String(value ?? "")
      .replace(/\u200f/g, " ")
      .replace(/\u200e/g, " "),
  );
}

function isBlockElement(node, windowObject) {
  return node instanceof windowObject.HTMLElement
    && ["P", "DIV", "LI"].includes(node.tagName);
}

function hasNestedBlockDescendant(node) {
  return Boolean(node.querySelector(BLOCK_SELECTOR));
}

function cleanLeafBlockHtml(html) {
  return String(html ?? "")
    .replace(/^\s*<br\s*\/?>\s*/giu, "")
    .replace(/\s*<br\s*\/?>\s*$/giu, "")
    .trim();
}

function maybeStripSourceHeading(html) {
  return String(html ?? "")
    .replace(
      /^\s*(?:<(?:strong|span|u|b)[^>]*>\s*)*רשימת\s*מקורות\s*:?\s*(?:<\/(?:strong|span|u|b)>\s*)*/iu,
      "",
    )
    .trim();
}

function stripEntryTextForMeaningCheck(value) {
  return normalizeBlockText(value)
    .replace(/[!-/:-@[-`{-~]/g, "")
    .replace(/[־–—׳״"“”„‟'`´…]/g, "")
    .trim();
}

function isMeaningfulSourceEntryText(value) {
  return Boolean(stripEntryTextForMeaningCheck(value));
}

function extractSourceEntriesFromPage(contentHtml) {
  if (!contentLooksLikeSourceList(contentHtml)) {
    return [];
  }

  const dom = new JSDOM(`<body>${contentHtml}</body>`);
  const { document } = dom.window;
  const leafBlocks = Array.from(document.body.querySelectorAll(BLOCK_SELECTOR)).filter((node) =>
    isBlockElement(node, dom.window) && !hasNestedBlockDescendant(node),
  );

  const entries = [];
  let currentLines = [];

  const flushCurrentLines = () => {
    if (currentLines.length === 0) {
      return;
    }
    entries.push(currentLines.join(" "));
    currentLines = [];
  };

  for (const block of leafBlocks) {
    const rawText = normalizeBlockText(block.textContent ?? "");
    if (!rawText) {
      flushCurrentLines();
      continue;
    }

    let lineHtml = cleanLeafBlockHtml(block.innerHTML);
    lineHtml = maybeStripSourceHeading(lineHtml);
    const normalizedAfterStrip = normalizeBlockText(
      lineHtml.replace(/<[^>]+>/g, " "),
    );
    if (!isMeaningfulSourceEntryText(normalizedAfterStrip)) {
      flushCurrentLines();
      continue;
    }

    currentLines.push(lineHtml);
  }

  flushCurrentLines();

  if (entries.length > 0) {
    return entries;
  }

  const fallbackHtml = maybeStripSourceHeading(document.body.innerHTML);
  if (!isMeaningfulSourceEntryText(fallbackHtml.replace(/<[^>]+>/g, " "))) {
    return [];
  }

  return [fallbackHtml];
}

function buildSourcesAccordion(entries) {
  const renderedEntries = entries
    .map((entry, index) => {
      const isLast = index === entries.length - 1;
      const itemStyle = isLast
        ? "margin-bottom: 0; padding-bottom: 0;"
        : "margin-bottom: 12px; border-bottom: 1px solid #f0f0f0; padding-bottom: 8px;";
      return `          <li\n            style="${itemStyle}">\n            ${entry}</li>`;
    })
    .join("\n");

  return `<section class="rendered-widget">\n  <div>&nbsp;</div>\n</section>\n<section class="rendered-widget">\n  <div class="moodle-accordion-container"\n    style="direction: rtl; font-family: 'Assistant', Arial, sans-serif; font-size: 18px; max-width: 800px; margin: 20px 0;">\n    <details\n      style="border: 2px solid #007bff; border-radius: 10px; overflow: hidden; background-color: #ffffff; box-shadow: 0 2px 5px rgba(0,0,0,0.1);">\n      <summary\n        style="background-color: #007bff; color: #ffffff; padding: 15px; font-weight: bold; cursor: pointer; list-style: none; outline: none; display: flex; align-items: center; justify-content: space-between;">\n        <span style="display: flex; align-items: center;"> <span\n            style="margin-left: 10px; font-size: 22px;">📚</span> רשימת מקורות\n          (לחצו לפתיחה) </span> <span\n          style="font-size: 14px; opacity: 0.8;">▼</span></summary>\n      <div\n        style="padding: 20px; border-top: 1px solid #dee2e6; line-height: 1.8; color: #333333;">\n        <ul style="list-style-type: none; padding: 0; margin: 0;">\n${renderedEntries}\n        </ul>\n      </div>\n    </details>\n  </div>\n</section>`;
}

function buildUpdatedGuideContent(contentPages) {
  const sourcePages = [];
  const remainingPages = [];

  for (const page of contentPages) {
    const extractedEntries = extractSourceEntriesFromPage(String(page.contentHtml ?? ""));
    if (extractedEntries.length > 0) {
      sourcePages.push({
        contentName: String(page.contentName ?? ""),
        entries: extractedEntries,
        pageNumber: Number(page.pageNumber ?? 0),
      });
      continue;
    }

    remainingPages.push({
      contentHtml: String(page.contentHtml ?? ""),
      contentName: String(page.contentName ?? ""),
      pageNumber: Number(page.pageNumber ?? 0),
    });
  }

  if (sourcePages.length === 0) {
    throw new Error("Could not locate a source-list page containing 'רשימת מקורות'.");
  }

  const allEntries = sourcePages.flatMap((page) => page.entries);
  const accordionHtml = buildSourcesAccordion(allEntries);
  const finalPages = [
    ...remainingPages,
    {
      contentHtml: accordionHtml,
      contentName: "רשימת מקורות",
      pageNumber: remainingPages.length + 1,
    },
  ];

  return {
    accordionHtml,
    finalPages,
    mergedHtml: finalPages
      .map((page) => page.contentHtml.trim())
      .filter(Boolean)
      .join("\n"),
    sourceEntryCount: allEntries.length,
    sourcePageNames: sourcePages.map((page) => page.contentName),
    sourcePageNumbers: sourcePages.map((page) => page.pageNumber),
  };
}

function hasAutomatedMoodleCredentials() {
  return Boolean(MOODLE_USERNAME && MOODLE_PASSWORD);
}

async function safeGoto(page, url, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: REQUEST_TIMEOUT_MS,
      });
      return;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(900);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${label} navigation failed`);
}

async function isBrowserLoginPage(page) {
  if (page.url().includes("lgn.edu.gov.il/nidp/")) {
    return true;
  }

  const hasUsername = (await page.locator("#userName").count()) > 0;
  const hasPassword = (await page.locator("#password").count()) > 0;
  return hasUsername && hasPassword;
}

async function loginInBrowserIfNeeded(page) {
  if (!(await isBrowserLoginPage(page))) {
    return;
  }

  if (!hasAutomatedMoodleCredentials()) {
    throw new Error(
      "Moodle login required but MOODLE_USERNAME / MOODLE_PASSWORD are missing",
    );
  }

  await page.locator("#userName").fill(MOODLE_USERNAME);
  await page.evaluate(() => {
    const passwordInput = document.querySelector("#password");
    if (passwordInput instanceof HTMLInputElement) {
      passwordInput.removeAttribute("readonly");
    }
  });
  await page.locator("#password").fill(MOODLE_PASSWORD);
  await page.locator("button[type='submit']").first().click();
  await page.waitForLoadState("domcontentloaded", { timeout: REQUEST_TIMEOUT_MS });
  await page.waitForTimeout(1200);
}

async function ensureFreshStorageState() {
  const browser = await chromium.launch({ headless: HTTP_LOGIN_HEADLESS });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
    });
    try {
      const page = await context.newPage();
      await safeGoto(page, COURSE_URL, "refresh-storage-state");
      await loginInBrowserIfNeeded(page);
      await safeGoto(page, COURSE_URL, "refresh-storage-state-final");
      await loginInBrowserIfNeeded(page);
      await context.storageState({ path: STORAGE_STATE_PATH });
      writeText(
        path.join(OUTPUT_DIR, "storage-state-refresh.json"),
        JSON.stringify({ finalUrl: page.url(), storageStatePath: STORAGE_STATE_PATH }, null, 2),
      );
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function refreshLiveCourseHtmlSnapshot() {
  const browser = await chromium.launch({ headless: HTTP_LOGIN_HEADLESS });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
    });

    try {
      const page = await context.newPage();
      await safeGoto(page, COURSE_URL, "refresh-live-course-html");
      await loginInBrowserIfNeeded(page);
      await safeGoto(page, COURSE_URL, "refresh-live-course-html-final");
      await loginInBrowserIfNeeded(page);
      writeText(LIVE_HTML_PATH, await page.content());
      await context.storageState({ path: STORAGE_STATE_PATH });
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function fetchText(url, init = {}) {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${url}: ${body || response.statusText}`);
  }

  return body;
}

async function fetchJson(url, init = {}) {
  const body = await fetchText(url, init);
  return body.trim() ? JSON.parse(body) : null;
}

async function updateGuidePageContent(pageUrl, mergedHtml, pageName = null) {
  return fetchJson(`${API_BASE}/render/moodle-page-content`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      pageContentHtml: mergedHtml,
      pageName,
      pageUrl,
    }),
  });
}

async function verifyGuidePage(pageUrl, outputFilePath) {
  const browser = await chromium.launch({ headless: HTTP_LOGIN_HEADLESS });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
    });

    try {
      const page = await context.newPage();
      await safeGoto(page, pageUrl, "verify-guide-page");
      await loginInBrowserIfNeeded(page);
      await safeGoto(page, pageUrl, "verify-guide-page-final");
      await loginInBrowserIfNeeded(page);

      const html = await page.content();
      writeText(outputFilePath, html);

      const titleMatch = html.match(/<title>(.*?)<\/title>/iu);
      return {
        containsAccordion: html.includes("moodle-accordion-container"),
        containsPrompt: html.includes("רשימת מקורות") && html.includes("לחצו לפתיחה"),
        finalUrl: page.url(),
        title: titleMatch ? normalizeWhitespace(titleMatch[1]) : null,
      };
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function processTarget(target, index) {
  const itemPrefix = `${String(index + 1).padStart(2, "0")}-${sanitizeFileSegment(target.workTitle)}`;
  const itemDir = path.join(OUTPUT_DIR, itemPrefix);
  ensureDirectory(itemDir);

  if (target.status !== "ready") {
    const result = {
      itemPrefix,
      status: target.status,
      workTitle: target.workTitle,
    };
    writeJson(path.join(itemDir, "result.json"), result);
    return result;
  }

  const contentPagesPath = path.join(target.renderArtifactDir, "content-pages.json");
  if (!fs.existsSync(contentPagesPath)) {
    const result = {
      itemPrefix,
      status: "missing-content-pages",
      workTitle: target.workTitle,
      contentPagesPath,
    };
    writeJson(path.join(itemDir, "result.json"), result);
    return result;
  }

  const contentPages = readJson(contentPagesPath);
  const updatedGuide = buildUpdatedGuideContent(Array.isArray(contentPages) ? contentPages : []);
  writeJson(path.join(itemDir, "updated-content-pages.json"), updatedGuide.finalPages);
  writeText(path.join(itemDir, "updated-guide.html"), updatedGuide.mergedHtml);
  const targetPageName =
    target.artifactCreatedPageName ?? target.artifactLessonName ?? "מדריך למורה";

  let chosenPageUrl = null;
  let updateResult = null;
  let updateErrors = [];

  for (const candidatePageUrl of target.pageUrlCandidates) {
    if (!candidatePageUrl) {
      continue;
    }

    if (DRY_RUN) {
      chosenPageUrl = candidatePageUrl;
      break;
    }

    try {
      updateResult = await updateGuidePageContent(
        candidatePageUrl,
        updatedGuide.mergedHtml,
        targetPageName,
      );
      chosenPageUrl = candidatePageUrl;
      break;
    } catch (error) {
      updateErrors.push({
        candidatePageUrl,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const result = {
    artifactFallbackPageUrl: target.artifactFallbackPageUrl,
    createPageUrl: target.createPageUrl,
    currentSectionId: target.currentSectionId,
    currentSectionNumber: target.currentSectionNumber,
    itemPrefix,
    livePageUrl: target.livePageUrl,
    pageUrlCandidates: target.pageUrlCandidates,
    renderArtifactDir: target.renderArtifactDir,
    sourceEntryCount: updatedGuide.sourceEntryCount,
    sourcePageNames: updatedGuide.sourcePageNames,
    sourcePageNumbers: updatedGuide.sourcePageNumbers,
    status: "pending-verification",
    updateErrors,
    updatedPageUrl: chosenPageUrl,
    workTitle: target.workTitle,
  };

  if (!chosenPageUrl && !DRY_RUN && target.createPageUrl) {
    try {
      updateResult = await updateGuidePageContent(
        target.createPageUrl,
        updatedGuide.mergedHtml,
        targetPageName,
      );
      chosenPageUrl = updateResult?.createdPageUrl ?? target.createPageUrl;
      result.updatedPageUrl = chosenPageUrl;
    } catch (error) {
      updateErrors.push({
        candidatePageUrl: target.createPageUrl,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!chosenPageUrl) {
    result.status = "update-failed";
    writeJson(path.join(itemDir, "result.json"), result);
    return result;
  }

  if (DRY_RUN) {
    result.status = "dry-run";
    writeJson(path.join(itemDir, "result.json"), result);
    return result;
  }

  result.apiResponse = updateResult;

  try {
    const verification = await verifyGuidePage(
      chosenPageUrl,
      path.join(itemDir, "verification.html"),
    );
    result.verification = verification;
    result.status =
      verification.containsAccordion && verification.containsPrompt
        ? "verified"
        : "verification-mismatch";
  } catch (error) {
    result.status = "verification-failed";
    result.verificationError = error instanceof Error ? error.message : String(error);
  }

  writeJson(path.join(itemDir, "result.json"), result);
  return result;
}

async function main() {
  ensureDirectory(OUTPUT_DIR);
  await ensureFreshStorageState();
  await refreshLiveCourseHtmlSnapshot();

  const targets = buildTargetQueue();
  const results = [];

  for (let index = 0; index < targets.length; index += 1) {
    const result = await processTarget(targets[index], index);
    results.push(result);
  }

  const summary = {
    apiBase: API_BASE,
    courseUrl: COURSE_URL,
    dryRun: DRY_RUN,
    generatedAt: new Date().toISOString(),
    outputDir: OUTPUT_DIR,
    resultCounts: results.reduce((accumulator, item) => {
      const key = item.status ?? "unknown";
      accumulator[key] = (accumulator[key] ?? 0) + 1;
      return accumulator;
    }, {}),
    results,
    storageStatePath: STORAGE_STATE_PATH,
    targetsProcessed: results.length,
  };

  writeJson(path.join(OUTPUT_DIR, "report.json"), summary);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
