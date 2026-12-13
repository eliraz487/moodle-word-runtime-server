import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
const OUTPUT_DIR = path.resolve(
  process.env.MOODLE_PAGE_ALIGNMENT_OUTPUT_DIR
    ?? "output/qa/live/fix-moodle-worksheet-page-alignment-2026-04-28",
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const DRY_RUN =
  String(process.env.MOODLE_PAGE_ALIGNMENT_DRY_RUN ?? "false").toLowerCase() === "true";
const LIMIT = Math.max(
  0,
  Number.parseInt(process.env.MOODLE_PAGE_ALIGNMENT_LIMIT ?? "0", 10) || 0,
);
const REQUEST_TIMEOUT_MS = Math.max(
  15_000,
  Number.parseInt(process.env.MOODLE_PAGE_ALIGNMENT_REQUEST_TIMEOUT_MS ?? "180000", 10)
    || 180_000,
);
const TARGET_WORKSHEET_IDS = new Set(
  String(process.env.MOODLE_PAGE_ALIGNMENT_WORKSHEET_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const INCLUDED_CLUSTERS = new Set(
  String(process.env.MOODLE_PAGE_ALIGNMENT_INCLUDE_CLUSTERS ?? "B,D,Z")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean),
);
const EXCLUDED_WORKS = (
  String(process.env.MOODLE_PAGE_ALIGNMENT_EXCLUDED_WORKS ?? "")
    .split("|")
    .map((value) => value.trim())
    .filter(Boolean)
).length > 0
  ? String(process.env.MOODLE_PAGE_ALIGNMENT_EXCLUDED_WORKS)
      .split("|")
      .map((value) => value.trim())
      .filter(Boolean)
  : [
      "זמר נוגה",
      "ישנה בחיק ילדות",
      "ימים לבנים",
      "זמן הנערות חלף",
      "להשאיר",
      "עוד חוזר הניגון",
      "הילדים",
    ];

const REPORT_SOURCES = [
  {
    cluster: "B",
    label: "cluster-b-restore-missing",
    reportPath: path.resolve(
      "output/qa/live/cluster-b-restore-missing-2026-04-23/batch-report.json",
    ),
  },
  {
    cluster: "B",
    label: "cluster-b-missing-transfer",
    reportPath: path.resolve(
      "output/qa/live/cluster-b-missing-transfer-2026-04-23/batch-report.json",
    ),
  },
  {
    cluster: "D",
    label: "cluster-d-transfer",
    reportPath: path.resolve(
      "output/qa/live/cluster-d-transfer-2026-04-23/batch-report.json",
    ),
  },
  {
    cluster: "Z",
    label: "cluster-z-transfer",
    reportPath: path.resolve(
      "output/qa/live/cluster-z-transfer-2026-04-23/batch-report.json",
    ),
  },
];

const NORMALIZED_EXCLUDED_WORKS = EXCLUDED_WORKS.map(normalizeComparableText);
let sharedBrowser = null;
let sharedContext = null;
let sharedPage = null;

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeJson(filePath, payload) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
}

function normalizeText(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/id="hotWord-\d+"/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[“”„‟"׳״'`´]/g, " ")
    .replace(/[.,:;!?()[\]{}<>]/g, " ")
    .replace(/[־–—-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeComparableText(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[“”„‟"׳״'`´/\\()[\]{}.,:;!?]/g, " ")
    .replace(/[־–—-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sampleText(value, length = 140) {
  return normalizeText(value).slice(0, length);
}

function parseXmlDocument(xmlText, label) {
  const dom = new JSDOM(xmlText, { contentType: "text/xml" });
  const parserError = dom.window.document.querySelector("parsererror");
  if (parserError) {
    throw new Error(`Could not parse ${label}: ${parserError.textContent?.trim() || "unknown error"}`);
  }

  return dom.window.document;
}

function arraysEqual(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function buildCookieHeaderFromStorageState(storageStatePath, origin) {
  const storageState = JSON.parse(fs.readFileSync(storageStatePath, "utf8"));
  const hostname = new URL(origin).hostname;
  const cookies = Array.isArray(storageState.cookies) ? storageState.cookies : [];
  const matching = cookies.filter((cookie) => {
    const domain = String(cookie.domain ?? "").replace(/^\./, "");
    return hostname === domain || hostname.endsWith(`.${domain}`);
  });

  if (matching.length === 0) {
    throw new Error(`No cookies found for ${hostname} in ${storageStatePath}`);
  }

  return matching.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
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

async function getSharedPlaywrightPage() {
  if (sharedPage) {
    return sharedPage;
  }

  sharedBrowser = await chromium.launch({ headless: true });
  sharedContext = await sharedBrowser.newContext({
    storageState: STORAGE_STATE_PATH,
  });
  sharedPage = await sharedContext.newPage();
  return sharedPage;
}

async function closeSharedPlaywright() {
  await sharedPage?.close().catch(() => {});
  await sharedContext?.close().catch(() => {});
  await sharedBrowser?.close().catch(() => {});
  sharedPage = null;
  sharedContext = null;
  sharedBrowser = null;
}

function shouldExcludeUnit(unitName) {
  const normalized = normalizeComparableText(unitName);
  return NORMALIZED_EXCLUDED_WORKS.some((workName) => normalized.includes(workName));
}

function deriveWorksheetInfo(worksheetUrl) {
  const parsed = new URL(worksheetUrl);
  const cmid =
    parsed.searchParams.get("update")
    ?? parsed.searchParams.get("cmid")
    ?? parsed.searchParams.get("id");
  if (!cmid) {
    throw new Error(`Worksheet URL is missing Moodle id: ${worksheetUrl}`);
  }

  return {
    cmid: String(cmid),
    origin: parsed.origin,
    worksheetUrl: parsed.toString(),
    editUrl: `${parsed.origin}/mod/moeworksheets/edit.php?cmid=${cmid}`,
  };
}

function buildConnectUrl(worksheetUrl, pageNumber) {
  const worksheet = deriveWorksheetInfo(worksheetUrl);
  return `${worksheet.origin}/mod/moeworksheets/connect.php?cmid=${worksheet.cmid}&page=${pageNumber}`;
}

function extractSelectedContentState(html) {
  const dom = new JSDOM(html);
  const select = dom.window.document.querySelector("select[name='contents'], select[name='contentid']");
  if (!select) {
    return {
      selectedContentId: null,
      selectedText: null,
    };
  }

  const selectedIndex = select.selectedIndex;
  const selectedOption = selectedIndex >= 0 ? select.options[selectedIndex] : null;
  const selectedValue = Number.parseInt(select.value || "0", 10);
  return {
    selectedContentId: Number.isInteger(selectedValue) && selectedValue > 0 ? selectedValue : null,
    selectedText: selectedOption?.textContent?.trim() ?? null,
  };
}

function isLoginPageHtml(html) {
  return html.includes('id="userName"') && html.includes('id="password"');
}

function parseModuleQuestionPages(moduleXmlPath) {
  const doc = parseXmlDocument(fs.readFileSync(moduleXmlPath, "utf8"), moduleXmlPath);
  const questionNodes = Array.from(doc.querySelectorAll("quiz > question"));
  const pageNumbers = [];

  for (const questionNode of questionNodes) {
    const type = String(questionNode.getAttribute("type") ?? "").trim().toLowerCase();
    if (!type || type === "category") {
      continue;
    }

    const name = questionNode.querySelector("name > text")?.textContent ?? "";
    const match = name.match(/\bPage\s+(\d+)\b/i);
    if (!match) {
      continue;
    }

    const pageNumber = Number.parseInt(match[1], 10);
    if (Number.isInteger(pageNumber) && pageNumber > 0) {
      pageNumbers.push(pageNumber);
    }
  }

  return Array.from(new Set(pageNumbers)).sort((left, right) => left - right);
}

function parseModuleQuestionCount(moduleXmlPath) {
  const doc = parseXmlDocument(fs.readFileSync(moduleXmlPath, "utf8"), moduleXmlPath);
  return Array.from(doc.querySelectorAll("quiz > question")).filter((node) => {
    const type = String(node.getAttribute("type") ?? "").trim().toLowerCase();
    return type && type !== "category";
  }).length;
}

function parseSplitPages(splitXmlPath) {
  const doc = parseXmlDocument(fs.readFileSync(splitXmlPath, "utf8"), splitXmlPath);
  const pageNodes = Array.from(doc.querySelectorAll("splitScreenModule > page"));
  const pages = [];

  for (const pageNode of pageNodes) {
    const pageNumber = Number.parseInt(pageNode.getAttribute("pageNumber") ?? "", 10);
    if (!Number.isInteger(pageNumber) || pageNumber <= 0) {
      continue;
    }

    const htmlParts = Array.from(pageNode.querySelectorAll("item > html"))
      .map((node) => node.textContent ?? "")
      .map((value) => value.trim())
      .filter(Boolean);

    pages.push({
      pageNumber,
      html: htmlParts.join("\n"),
    });
  }

  return pages.sort((left, right) => left.pageNumber - right.pageNumber);
}

function buildSequentialQuestionPageMap(questionPages) {
  return new Map(questionPages.map((pageNumber, index) => [pageNumber, index + 1]));
}

function buildPageAlignmentPlan(renderArtifactDir, contentPagesPath) {
  const moduleXmlPath = path.join(renderArtifactDir, "module.xml");
  if (!fs.existsSync(moduleXmlPath)) {
    throw new Error(`Missing module.xml: ${moduleXmlPath}`);
  }

  const questionPages = parseModuleQuestionPages(moduleXmlPath);
  if (questionPages.length === 0) {
    throw new Error(`No question pages found in ${moduleXmlPath}`);
  }

  const moduleQuestionCount = parseModuleQuestionCount(moduleXmlPath);
  const expectedEditPages = questionPages.map((_, index) => index + 1);
  const sequentialMap = buildSequentialQuestionPageMap(questionPages);
  const requiresQuestionRenumber = !arraysEqual(questionPages, expectedEditPages);

  let sourceContentPages = [];
  const splitXmlPath = path.join(renderArtifactDir, "split.xml");
  if (fs.existsSync(splitXmlPath)) {
    sourceContentPages = parseSplitPages(splitXmlPath).map((page) => ({
      sourcePageNumber: page.pageNumber,
      contentHtml: page.html,
    }));
  } else if (fs.existsSync(contentPagesPath)) {
    const fallbackPages = JSON.parse(fs.readFileSync(contentPagesPath, "utf8"));
    sourceContentPages = Array.isArray(fallbackPages)
      ? fallbackPages.map((page) => ({
          sourcePageNumber: Number(page.pageNumber ?? 0),
          contentHtml: String(page.contentHtml ?? ""),
        }))
      : [];
  }

  const sourceContentByPageNumber = new Map(
    sourceContentPages
      .filter((page) => Number.isInteger(page.sourcePageNumber) && page.sourcePageNumber > 0)
      .map((page) => [page.sourcePageNumber, page.contentHtml]),
  );

  const expectedAssignments = questionPages.map((sourcePageNumber, index) => {
    const pageNumber = index + 1;
    const contentHtml = String(sourceContentByPageNumber.get(sourcePageNumber) ?? "");
    const hasContent = Boolean(normalizeText(contentHtml));
    return {
      sourcePageNumber,
      pageNumber,
      hasContent,
      contentHtml,
      contentName: `עמוד ${pageNumber}`,
    };
  });

  const contentPagePayloads = expectedAssignments
    .filter((assignment) => assignment.hasContent)
    .map((assignment) => ({
      pageNumber: assignment.pageNumber,
      sourcePageNumber: assignment.sourcePageNumber,
      contentName: assignment.contentName,
      contentHtml: assignment.contentHtml,
    }));

  return {
    moduleXmlPath,
    moduleQuestionCount,
    questionPages,
    expectedEditPages,
    expectedAssignments,
    contentPagePayloads,
    requiresQuestionRenumber,
    sequentialMap: Object.fromEntries(sequentialMap),
  };
}

async function listWorksheetContentPages(worksheetUrl) {
  return fetchJson(`${API_BASE}/render/moodle-worksheet-content-pages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      worksheetUrl,
    }),
  });
}

async function deleteWorksheetContentPages(worksheetUrl) {
  return fetchJson(`${API_BASE}/render/moodle-worksheet-content-pages/delete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      worksheetUrl,
      deleteAll: true,
    }),
  });
}

async function createWorksheetContentPage(worksheetUrl, desiredPage) {
  return fetchJson(`${API_BASE}/render/moodle-worksheet-content-pages/create`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      worksheetUrl,
      contentHtml: desiredPage.contentHtml,
      contentName: desiredPage.contentName,
      pageNumber: desiredPage.pageNumber,
    }),
  });
}

async function syncWorksheetQuestions(target, cookieHeader) {
  return fetchJson(`${API_BASE}/render/moodle-sync-questions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      editUrl: deriveWorksheetInfo(target.worksheetUrl).editUrl,
      moduleXml: fs.readFileSync(target.alignmentPlan.moduleXmlPath, "utf8"),
      clearExisting: true,
      cookieHeader,
      normalizePageNumbers: true,
      relaxedMatching: false,
      respectPageNumbers: true,
      skipQuestionBankMove: true,
    }),
  });
}

function buildCurrentContentMap(contentPages) {
  return new Map(
    (Array.isArray(contentPages) ? contentPages : []).map((contentPage) => [
      Number(contentPage.contentId),
      contentPage,
    ]),
  );
}

async function fetchWorksheetPageSelection(worksheetUrl, pageNumber, cookieHeader) {
  const connectUrl = buildConnectUrl(worksheetUrl, pageNumber);
  const html = await fetchText(connectUrl, {
    headers: {
      Cookie: cookieHeader,
    },
  });
  if (isLoginPageHtml(html)) {
    throw new Error(`Moodle session expired while loading connect page ${pageNumber}`);
  }

  return {
    connectUrl,
    ...extractSelectedContentState(html),
  };
}

function extractWorksheetEditPageState(html) {
  const dom = new JSDOM(html);
  const bodyText = dom.window.document.body.textContent?.replace(/\s+/g, " ").trim() ?? "";
  const pageLabels = Array.from(new Set(bodyText.match(/עמוד\s+\d+/g) ?? []));
  const pageNumbers = pageLabels
    .map((label) => Number.parseInt(label.match(/\d+/)?.[0] ?? "", 10))
    .filter((value) => Number.isInteger(value) && value > 0);
  const questionCountMatch = bodyText.match(/שאלות:\s*(\d+)/);
  return {
    pageLabels,
    pageNumbers,
    questionCount: questionCountMatch ? Number.parseInt(questionCountMatch[1], 10) : null,
    bodySample: bodyText.slice(0, 1200),
  };
}

async function fetchWorksheetEditState(worksheetUrl, cookieHeader) {
  const { editUrl } = deriveWorksheetInfo(worksheetUrl);
  void cookieHeader;
  const page = await getSharedPlaywrightPage();
  await page.goto(editUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  const browserState = await page.evaluate(() => {
    const bodyText = document.body.innerText.replace(/\s+/g, " ").trim();
    const pageLabels = Array.from(new Set(bodyText.match(/עמוד\s+\d+/g) ?? []));
    const pageNumbers = pageLabels
      .map((label) => Number.parseInt(label.match(/\d+/)?.[0] ?? "", 10))
      .filter((value) => Number.isInteger(value) && value > 0);
    const questionCountMatch = bodyText.match(/שאלות:\s*(\d+)/);
    return {
      pageLabels,
      pageNumbers,
      questionCount: questionCountMatch ? Number.parseInt(questionCountMatch[1], 10) : null,
      bodySample: bodyText.slice(0, 1200),
    };
  });
  return {
    editUrl,
    ...browserState,
  };
}

async function inspectWorksheetState(target, cookieHeader) {
  const listResult = await listWorksheetContentPages(target.worksheetUrl);
  const currentContentPages = Array.isArray(listResult?.contentPages) ? listResult.contentPages : [];
  const currentById = buildCurrentContentMap(currentContentPages);
  const editState = await fetchWorksheetEditState(target.worksheetUrl, cookieHeader);
  const desiredTexts = target.alignmentPlan.contentPagePayloads
    .map((page) => normalizeText(page.contentHtml))
    .filter(Boolean)
    .sort();
  const currentTexts = currentContentPages
    .map((page) => normalizeText(page.contentHtml))
    .filter(Boolean)
    .sort();

  const pageChecks = [];
  for (const assignment of target.alignmentPlan.expectedAssignments) {
    const selection = await fetchWorksheetPageSelection(
      target.worksheetUrl,
      assignment.pageNumber,
      cookieHeader,
    );
    const selectedContent = selection.selectedContentId
      ? currentById.get(selection.selectedContentId) ?? null
      : null;
    const desiredText = normalizeText(assignment.contentHtml);
    const actualText = normalizeText(selectedContent?.contentHtml ?? "");
    const matches = assignment.hasContent
      ? Boolean(selectedContent) && desiredText === actualText
      : selection.selectedContentId === null;
    pageChecks.push({
      pageNumber: assignment.pageNumber,
      sourcePageNumber: assignment.sourcePageNumber,
      expectedHasContent: assignment.hasContent,
      desiredContentName: assignment.hasContent ? assignment.contentName : null,
      selectedContentId: selection.selectedContentId,
      selectedContentName: selectedContent?.contentName ?? selection.selectedText,
      matches,
      desiredTextSample: assignment.hasContent ? sampleText(assignment.contentHtml) : "",
      actualTextSample: sampleText(selectedContent?.contentHtml ?? ""),
    });
  }

  const expectedCountMatch =
    currentContentPages.length === target.alignmentPlan.contentPagePayloads.length;
  const textSetMatch =
    desiredTexts.length === currentTexts.length
    && desiredTexts.every((value, index) => value === currentTexts[index]);
  const allPagesMatch = pageChecks.every((pageCheck) => pageCheck.matches);
  const questionPagesMatch = arraysEqual(
    editState.pageNumbers,
    target.alignmentPlan.expectedEditPages,
  );
  const questionCountMatch =
    editState.questionCount === null
    || editState.questionCount === target.alignmentPlan.moduleQuestionCount;

  return {
    currentContentCount: currentContentPages.length,
    desiredContentCount: target.alignmentPlan.contentPagePayloads.length,
    expectedCountMatch,
    textSetMatch,
    allPagesMatch,
    questionPagesMatch,
    questionCountMatch,
    needsQuestionRenumber: !questionPagesMatch,
    needsFix:
      !expectedCountMatch
      || !textSetMatch
      || !allPagesMatch
      || !questionPagesMatch
      || !questionCountMatch,
    editState,
    pageChecks,
    contentPages: currentContentPages.map((contentPage) => ({
      contentId: contentPage.contentId ?? null,
      contentName: contentPage.contentName ?? "",
      order: contentPage.order ?? null,
      textSample: sampleText(contentPage.contentHtml ?? ""),
    })),
  };
}

function loadTargetReports() {
  const targetsByWorksheetUrl = new Map();

  for (const source of REPORT_SOURCES) {
    if (!INCLUDED_CLUSTERS.has(source.cluster)) {
      continue;
    }
    if (!fs.existsSync(source.reportPath)) {
      throw new Error(`Missing report file: ${source.reportPath}`);
    }

    const report = JSON.parse(fs.readFileSync(source.reportPath, "utf8"));
    for (const unit of Array.isArray(report.units) ? report.units : []) {
      if (shouldExcludeUnit(unit.unitName)) {
        continue;
      }

      for (const lesson of Array.isArray(unit.lessons) ? unit.lessons : []) {
        if (String(lesson.kind ?? "") !== "worksheet") {
          continue;
        }

        const worksheetUrl = String(lesson.createdWorksheetUrl ?? "").trim();
        const renderArtifactDir = String(lesson.renderArtifactDir ?? "").trim();
        if (!worksheetUrl || !renderArtifactDir) {
          continue;
        }

        const contentPagesPath = path.join(renderArtifactDir, "content-pages.json");
        if (!fs.existsSync(contentPagesPath)) {
          continue;
        }

        const { cmid } = deriveWorksheetInfo(worksheetUrl);
        if (TARGET_WORKSHEET_IDS.size > 0 && !TARGET_WORKSHEET_IDS.has(cmid)) {
          continue;
        }

        if (targetsByWorksheetUrl.has(worksheetUrl)) {
          continue;
        }

        targetsByWorksheetUrl.set(worksheetUrl, {
          cluster: source.cluster,
          sourceLabel: source.label,
          sourceReportPath: source.reportPath,
          unitId: String(unit.unitId ?? unit.id ?? ""),
          unitName: String(unit.unitName ?? unit.name ?? ""),
          pair: unit.pair ?? null,
          lessonId: String(lesson.lessonId ?? lesson.id ?? ""),
          lessonName: String(lesson.lessonName ?? lesson.name ?? ""),
          numbering:
            Number.isFinite(Number(lesson.numbering)) ? Number(lesson.numbering) : null,
          worksheetUrl,
          cmid,
          renderArtifactDir,
          contentPagesPath,
        });
      }
    }
  }

  const targets = Array.from(targetsByWorksheetUrl.values())
    .map((target) => ({
      ...target,
      alignmentPlan: buildPageAlignmentPlan(target.renderArtifactDir, target.contentPagesPath),
    }))
    .sort((left, right) => {
      if (left.cluster !== right.cluster) {
        return left.cluster.localeCompare(right.cluster, "en");
      }
      const leftPair = String(left.pair ?? "");
      const rightPair = String(right.pair ?? "");
      const leftPairNumber = Number((leftPair.match(/(\d+)/) ?? [])[1] ?? Number.MAX_SAFE_INTEGER);
      const rightPairNumber = Number((rightPair.match(/(\d+)/) ?? [])[1] ?? Number.MAX_SAFE_INTEGER);
      if (leftPairNumber !== rightPairNumber) {
        return leftPairNumber - rightPairNumber;
      }
      const byUnit = left.unitName.localeCompare(right.unitName, "he");
      if (byUnit !== 0) {
        return byUnit;
      }
      const leftNumber = Number.isFinite(left.numbering) ? left.numbering : Number.MAX_SAFE_INTEGER;
      const rightNumber = Number.isFinite(right.numbering) ? right.numbering : Number.MAX_SAFE_INTEGER;
      if (leftNumber !== rightNumber) {
        return leftNumber - rightNumber;
      }
      return left.lessonName.localeCompare(right.lessonName, "he");
    });

  return LIMIT > 0 ? targets.slice(0, LIMIT) : targets;
}

async function processTarget(target, cookieHeader) {
  const result = {
    cluster: target.cluster,
    sourceLabel: target.sourceLabel,
    unitId: target.unitId,
    unitName: target.unitName,
    lessonId: target.lessonId,
    lessonName: target.lessonName,
    numbering: target.numbering,
    worksheetUrl: target.worksheetUrl,
    cmid: target.cmid,
    desiredContentCount: target.alignmentPlan.contentPagePayloads.length,
    expectedEditPages: target.alignmentPlan.expectedEditPages,
    sourceQuestionPages: target.alignmentPlan.questionPages,
    status: "pending",
    action: "none",
    before: null,
    questionSync: null,
    afterQuestionSync: null,
    after: null,
    error: null,
  };

  try {
    result.before = await inspectWorksheetState(target, cookieHeader);
    if (!result.before.needsFix) {
      result.status = "ok";
      result.action = "skipped_already_correct";
      return result;
    }

    if (DRY_RUN) {
      result.status = "ok";
      result.action = "would_fix";
      return result;
    }

    if (result.before.needsQuestionRenumber) {
      result.questionSync = await syncWorksheetQuestions(target, cookieHeader);
      if (Number(result.questionSync?.mappedQuestions ?? 0) !== target.alignmentPlan.moduleQuestionCount) {
        throw new Error(
          `Question sync mapped ${result.questionSync?.mappedQuestions ?? 0}/${target.alignmentPlan.moduleQuestionCount} questions.`,
        );
      }
      result.afterQuestionSync = await inspectWorksheetState(target, cookieHeader);
    }

    const deleteResult = await deleteWorksheetContentPages(target.worksheetUrl);
    result.deletedContentCount = Number(deleteResult?.deletedCount ?? 0);

    const createdContentPages = [];
    for (const desiredPage of target.alignmentPlan.contentPagePayloads) {
      const createResult = await createWorksheetContentPage(target.worksheetUrl, desiredPage);
      createdContentPages.push({
        pageNumber: desiredPage.pageNumber,
        sourcePageNumber: desiredPage.sourcePageNumber,
        contentName: desiredPage.contentName,
        createdContentIds: Array.isArray(createResult?.createdContentPages)
          ? createResult.createdContentPages.map((entry) => entry.contentId).filter(Boolean)
          : [],
      });
    }
    result.createdPages = createdContentPages;

    result.after = await inspectWorksheetState(target, cookieHeader);
    if (result.after.needsFix) {
      throw new Error("Worksheet page alignment still mismatched after repair");
    }

    result.status = "ok";
    result.action = result.before.needsQuestionRenumber ? "fixed_pages_and_content" : "fixed_content_only";
    return result;
  } catch (error) {
    result.status = "error";
    result.error = String(error instanceof Error ? error.message : error);
    return result;
  }
}

async function main() {
  if (!fs.existsSync(STORAGE_STATE_PATH)) {
    throw new Error(`Missing storage state file: ${STORAGE_STATE_PATH}`);
  }

  ensureDirectory(OUTPUT_DIR);
  const targets = loadTargetReports();
  if (targets.length === 0) {
    throw new Error("No worksheet targets matched the current scope");
  }

  const cookieHeader = buildCookieHeaderFromStorageState(
    STORAGE_STATE_PATH,
    targets[0].worksheetUrl,
  );

  const report = {
    startedAt: new Date().toISOString(),
    apiBase: API_BASE,
    dryRun: DRY_RUN,
    limit: LIMIT || null,
    includedClusters: Array.from(INCLUDED_CLUSTERS),
    excludedWorks: EXCLUDED_WORKS,
    targetWorksheetIds:
      TARGET_WORKSHEET_IDS.size > 0 ? Array.from(TARGET_WORKSHEET_IDS).sort() : [],
    targetCount: targets.length,
    targets: [],
  };

  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];
    console.log(
      `[${index + 1}/${targets.length}] ${target.cluster} | ${target.unitName} | ${target.lessonName}`,
    );
    const result = await processTarget(target, cookieHeader);
    report.targets.push(result);
    writeJson(path.join(OUTPUT_DIR, "report.json"), report);
  }

  const summary = {
    startedAt: report.startedAt,
    finishedAt: new Date().toISOString(),
    dryRun: DRY_RUN,
    targetCount: report.targetCount,
    okCount: report.targets.filter((target) => target.status === "ok").length,
    errorCount: report.targets.filter((target) => target.status === "error").length,
    fixedCount: report.targets.filter((target) => target.action.startsWith("fixed")).length,
    fixedPagesAndContentCount: report.targets.filter(
      (target) => target.action === "fixed_pages_and_content",
    ).length,
    fixedContentOnlyCount: report.targets.filter(
      (target) => target.action === "fixed_content_only",
    ).length,
    skippedAlreadyCorrectCount: report.targets.filter(
      (target) => target.action === "skipped_already_correct",
    ).length,
    wouldFixCount: report.targets.filter((target) => target.action === "would_fix").length,
    byCluster: Array.from(
      report.targets.reduce((map, target) => {
        const current = map.get(target.cluster) ?? {
          cluster: target.cluster,
          targetCount: 0,
          fixedCount: 0,
          fixedPagesAndContentCount: 0,
          fixedContentOnlyCount: 0,
          skippedAlreadyCorrectCount: 0,
          wouldFixCount: 0,
          errorCount: 0,
        };
        current.targetCount += 1;
        if (target.action.startsWith("fixed")) {
          current.fixedCount += 1;
        }
        if (target.action === "fixed_pages_and_content") {
          current.fixedPagesAndContentCount += 1;
        }
        if (target.action === "fixed_content_only") {
          current.fixedContentOnlyCount += 1;
        }
        if (target.action === "skipped_already_correct") {
          current.skippedAlreadyCorrectCount += 1;
        }
        if (target.action === "would_fix") {
          current.wouldFixCount += 1;
        }
        if (target.status === "error") {
          current.errorCount += 1;
        }
        map.set(target.cluster, current);
        return map;
      }, new Map()).values(),
    ),
    errorTargets: report.targets
      .filter((target) => target.status === "error")
      .map((target) => ({
        cluster: target.cluster,
        unitName: target.unitName,
        lessonName: target.lessonName,
        cmid: target.cmid,
        error: target.error,
      })),
  };

  writeJson(path.join(OUTPUT_DIR, "summary.json"), summary);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await closeSharedPlaywright();
});
