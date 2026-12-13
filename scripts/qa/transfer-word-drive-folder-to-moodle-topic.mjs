import fs from "node:fs";
import path from "node:path";
import { request } from "playwright";
import { JSDOM } from "jsdom";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const ORIGIN = "https://artzi.lms.education.gov.il";
const FOLDER_URL =
  String(process.env.WORD_DRIVE_FOLDER_URL ?? "").trim()
  || "https://drive.google.com/drive/folders/1zM2vjZR_m80K1fG6HF_eoPfYwZPZEKCN";
const CLUSTER_URL =
  String(process.env.WORD_TARGET_CLUSTER_URL ?? "").trim()
  || "https://artzi.lms.education.gov.il/course/view.php?id=16861&sectionid=216258";
const TOPIC_NAME =
  String(process.env.WORD_TARGET_TOPIC_NAME ?? "").trim()
  || "על השחיטה / חיים נחמן ביאליק - 18.06.2026";
const DRAFT_PATH = String(process.env.WORD_FLOW_DRAFT_PATH ?? "").trim();
const QUESTION_OVERRIDES_PATH = String(
  process.env.WORD_QUESTION_OVERRIDES_PATH ?? "",
).trim();
const DESIGN_PROFILE = String(process.env.WORD_DESIGN_PROFILE ?? "").trim();
const STORAGE_STATE_PATH = path.resolve(
  String(process.env.MOODLE_STORAGE_STATE_PATH ?? "").trim()
  || "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_DIR = path.resolve(
  String(process.env.WORD_TRANSFER_OUTPUT_DIR ?? "").trim()
  || `output/qa/live/word-drive-topic-${new Date().toISOString().slice(0, 10)}`,
);
const DRY_RUN = String(process.env.WORD_TRANSFER_DRY_RUN ?? "true").toLowerCase() !== "false";
const ONLY_LESSON_INDEXES = new Set(
  String(process.env.WORD_ONLY_LESSON_INDEXES ?? "")
    .split(",")
    .map((value) => Number.parseInt(value.trim(), 10))
    .filter((value) => Number.isInteger(value) && value >= 1),
);

if (DESIGN_PROFILE && !new Set(["literature", "bible", "toshba"]).has(DESIGN_PROFILE)) {
  throw new Error(`Unsupported WORD_DESIGN_PROFILE: ${DESIGN_PROFILE}`);
}

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeJson(filePath, payload) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function applyQuestionOverrides(parsedFolder, overridePath) {
  if (!overridePath) {
    return [];
  }

  const resolvedPath = path.resolve(overridePath);
  const manifest = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
  const overrides = Array.isArray(manifest?.overrides) ? manifest.overrides : [];
  const applied = [];

  for (const override of overrides) {
    const lessonIndex = Number(override.lessonIndex);
    const pageNumber = Number(override.pageNumber);
    const questionNumber = Number(override.questionNumber);
    const lesson = (parsedFolder.lessons ?? []).find(
      (candidate, index) => Number(candidate.lessonIndex ?? index + 1) === lessonIndex,
    );
    if (!lesson?.parsedLesson) {
      throw new Error(`Question override lesson was not found: ${lessonIndex}`);
    }
    const page = (lesson.parsedLesson.pages ?? []).find(
      (candidate) => Number(candidate.pageNumber) === pageNumber,
    );
    const question = (page?.questions ?? []).find(
      (candidate) => Number(candidate.questionNumber) === questionNumber,
    );
    if (!question) {
      throw new Error(
        `Question override target was not found: lesson ${lessonIndex}, page ${pageNumber}, question ${questionNumber}`,
      );
    }

    const expectedQuestionText = cleanText(override.expectedQuestionText);
    if (
      expectedQuestionText
      && cleanText(question.questionText) !== expectedQuestionText
    ) {
      throw new Error(
        `Question override text mismatch: lesson ${lessonIndex}, page ${pageNumber}, question ${questionNumber}`,
      );
    }

    const correctOptionIndexes = Array.isArray(override.correctOptionIndexes)
      ? override.correctOptionIndexes.map(Number)
      : [];
    const optionCount = question.parsed?.options?.length ?? 0;
    if (
      correctOptionIndexes.length === 0
      || correctOptionIndexes.some(
        (index) => !Number.isInteger(index) || index < 0 || index >= optionCount,
      )
    ) {
      throw new Error(
        `Question override has invalid correct option indexes: lesson ${lessonIndex}, page ${pageNumber}, question ${questionNumber}`,
      );
    }

    question.parsed = {
      ...question.parsed,
      correctOptionIndexes: [...new Set(correctOptionIndexes)],
    };
    applied.push({
      lessonIndex,
      pageNumber,
      questionNumber,
      questionText: question.questionText,
      correctOptionIndexes: question.parsed.correctOptionIndexes,
      reason: cleanText(override.reason) || null,
    });
  }

  return applied;
}

function readCookieHeaderFromStorageState(storageStatePath, origin) {
  const storage = JSON.parse(fs.readFileSync(storageStatePath, "utf8"));
  const hostname = new URL(origin).hostname;
  const cookies = Array.isArray(storage.cookies) ? storage.cookies : [];
  return cookies
    .filter((cookie) => {
      const domain = String(cookie.domain ?? "").replace(/^\./u, "");
      return domain && (hostname === domain || hostname.endsWith(`.${domain}`));
    })
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

function cleanText(value) {
  return String(value ?? "")
    .replace(/&nbsp;/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

async function apiPost(pathname, payload, label) {
  const response = await fetch(`${API_BASE}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(900_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed (${response.status}): ${text}`);
  }
  return text.trim() ? JSON.parse(text) : null;
}

function parseXml(xml) {
  return new JSDOM(xml, { contentType: "text/xml" }).window.document;
}

function asNumber(value, fallback = 0) {
  if (!value) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseSplitScreenXml(xml) {
  if (!String(xml ?? "").trim()) {
    return [];
  }
  const documentValue = parseXml(xml);
  const parseError = documentValue.querySelector("parsererror");
  if (parseError) {
    throw new Error("Split-screen XML is invalid.");
  }
  return Array.from(documentValue.querySelectorAll("page"))
    .map((pageNode) => ({
      pageNumber: asNumber(pageNode.getAttribute("pageNumber"), 0),
      items: Array.from(pageNode.querySelectorAll("item")).map((itemNode) => ({
        html: itemNode.querySelector("html")?.textContent ?? "",
        widgetType: itemNode.getAttribute("widgetType") ?? "",
      })),
    }))
    .sort((left, right) => left.pageNumber - right.pageNumber);
}

function buildContentPageHtml(page) {
  return page.items.map((item) => item.html).join("\n").trim();
}

function deriveContentPageName(page, pageNumber) {
  if (page && page.items.length > 0 && page.items.every((item) => item.widgetType === "splitScreen")) {
    return "השיר";
  }
  return `עמוד ${pageNumber}`;
}

function normalizeLessonNumber(value) {
  const rawValue = typeof value === "number" ? String(value) : String(value ?? "").trim();
  const match = rawValue.match(/(\d+)/u);
  if (!match) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

function parseQuestionPlacement(questionName) {
  const normalizedName = String(questionName ?? "").trim();
  const pageMatch = normalizedName.match(/(?:^|[\s-])(?:page|עמוד)\s+(\d+)\b/iu);
  const parsedPageNumber = pageMatch ? Number(pageMatch[1]) : Number.NaN;
  return Number.isInteger(parsedPageNumber) && parsedPageNumber >= 1 ? parsedPageNumber : null;
}

function extractModuleQuestionPageNumbers(moduleXml) {
  if (!String(moduleXml ?? "").trim()) {
    return new Set();
  }
  return new Set(
    Array.from(String(moduleXml).matchAll(/<name>\s*<text>([\s\S]*?)<\/text>\s*<\/name>/giu))
      .map((match) =>
        String(match[1] ?? "")
          .replace(/^<!\[CDATA\[/u, "")
          .replace(/\]\]>$/u, ""),
      )
      .map((questionName) => parseQuestionPlacement(questionName))
      .filter((pageNumber) => pageNumber !== null),
  );
}

function buildWorksheetContentSyncPages(pages, options = {}) {
  const pagesByNumber = new Map();
  const allowedPageNumbers = options.allowedPageNumbers
    ? new Set(
        Array.from(options.allowedPageNumbers).filter(
          (pageNumber) => Number.isInteger(pageNumber) && pageNumber >= 1,
        ),
      )
    : null;

  pages
    .slice()
    .sort((left, right) => left.pageNumber - right.pageNumber)
    .forEach((page) => {
      const pageHtml = buildContentPageHtml(page);
      if (!pageHtml) {
        return;
      }
      const existing = pagesByNumber.get(page.pageNumber) ?? [];
      existing.push(pageHtml);
      pagesByNumber.set(page.pageNumber, existing);
    });

  const sortedPages = Array.from(pagesByNumber.entries()).sort(
    ([leftPage], [rightPage]) => leftPage - rightPage,
  );
  if (!allowedPageNumbers || allowedPageNumbers.size === 0) {
    return sortedPages.map(([pageNumber, htmlChunks]) => ({
      pageNumber,
      contentName: deriveContentPageName(
        pages.find((page) => page.pageNumber === pageNumber) ?? null,
        pageNumber,
      ),
      contentHtml: htmlChunks.join("\n").trim(),
    }));
  }

  const allowedPages = [...allowedPageNumbers].sort((left, right) => left - right);
  const mappedPages = new Map();

  for (const [sourcePageNumber, htmlChunks] of sortedPages) {
    const targetPageNumber = allowedPageNumbers.has(sourcePageNumber)
      ? sourcePageNumber
      : allowedPages.find((pageNumber) => pageNumber >= sourcePageNumber)
        ?? allowedPages[allowedPages.length - 1];
    const target = mappedPages.get(targetPageNumber) ?? [];
    target.push(...htmlChunks);
    mappedPages.set(targetPageNumber, target);
  }

  return [...mappedPages.entries()]
    .sort(([leftPage], [rightPage]) => leftPage - rightPage)
    .map(([pageNumber, htmlChunks]) => ({
      pageNumber,
      contentName: deriveContentPageName(
        pages.find((page) => page.pageNumber === pageNumber) ?? null,
        pageNumber,
      ),
      contentHtml: htmlChunks.join("\n").trim(),
    }));
}

function assertContentPageCoverage(splitPages, contentPages) {
  const mappedHtml = contentPages.map((page) => page.contentHtml).join("\n");
  const missingPageNumbers = splitPages
    .filter((page) => {
      const html = buildContentPageHtml(page);
      return html && !mappedHtml.includes(html);
    })
    .map((page) => page.pageNumber);

  if (missingPageNumbers.length > 0) {
    throw new Error(
      `Content mapping dropped source pages: ${missingPageNumbers.join(", ")}.`,
    );
  }
}

function buildMergedPageContentHtml(pages) {
  return pages
    .map((page) => page.contentHtml.trim())
    .filter(Boolean)
    .join("\n");
}

function hasModuleQuestions(moduleXml) {
  return /<question\s+type="(?!category\b)/i.test(String(moduleXml ?? ""));
}

function countModuleQuestions(moduleXml) {
  return Array.from(
    String(moduleXml ?? "").matchAll(/<question\s+type="(?!category\b)[^"]+"/giu),
  ).length;
}

function normalizeOptionalString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function buildAutomationCategory(unitName, lessonName) {
  const normalizedUnitName = String(unitName ?? "").trim();
  const normalizedLessonName = String(lessonName ?? "").trim();
  if (normalizedUnitName && normalizedLessonName) {
    return `${normalizedUnitName} + ${normalizedLessonName}`;
  }
  return normalizedUnitName || normalizedLessonName || "כללי";
}

function buildWorksheetExaminerInstructionsInput(lessonMeta, fallbacks = {}) {
  const workTitle =
    normalizeOptionalString(lessonMeta?.lessonName)
    || normalizeOptionalString(fallbacks.lessonName);
  const numberingFallback = normalizeOptionalString(fallbacks.numbering);
  const numbering = normalizeOptionalString(lessonMeta?.lessonNumber) || numberingFallback;
  const cluster = normalizeOptionalString(lessonMeta?.cluster);
  const description =
    normalizeOptionalString(lessonMeta?.description)
    || normalizeOptionalString(fallbacks.description)
    || normalizeOptionalString(process.env.WORD_TRANSFER_LESSON_DESCRIPTION);
  const lessonType =
    normalizeOptionalString(lessonMeta?.lessonType)
    || normalizeOptionalString(fallbacks.lessonType);
  const pair = normalizeOptionalString(lessonMeta?.pair);
  const unitName = normalizeOptionalString(lessonMeta?.unitName);

  if (!workTitle && !cluster && !description && !lessonType && !pair && !unitName && !numbering) {
    return undefined;
  }
  return { workTitle, cluster, description, lessonType, pair, unitName, numbering };
}

function resolveLessonSectionLabel(numbering, lessonType) {
  const normalizedLessonType = normalizeOptionalString(lessonType);
  if (normalizedLessonType) {
    if (/פתיחה|מבוא/u.test(normalizedLessonType)) {
      return { key: "intro", badge: "🌱 פתיחה ומבוא", name: "פתיחה ומבוא" };
    }
    if (/קריאה|עיון/u.test(normalizedLessonType)) {
      return { key: "reading", badge: "📖 קריאה ועיון", name: "קריאה ועיון" };
    }
    if (/הרחבה|העמקה/u.test(normalizedLessonType)) {
      return { key: "deepening", badge: "🔍 הרחבה והעמקה", name: "הרחבה והעמקה" };
    }
  }

  const numericLessonNumber = Number.parseInt(String(numbering ?? "").trim(), 10);
  if (numericLessonNumber === 1 || numericLessonNumber === 2) {
    return { key: "intro", badge: "🌱 פתיחה ומבוא", name: "פתיחה ומבוא" };
  }
  if (numericLessonNumber === 3) {
    return { key: "reading", badge: "📖 קריאה ועיון", name: "קריאה ועיון" };
  }
  if (numericLessonNumber === 4 || numericLessonNumber === 5) {
    return { key: "deepening", badge: "🔍 הרחבה והעמקה", name: "הרחבה והעמקה" };
  }
  return null;
}

function shouldSkipLessonInBatchAutomation(lesson) {
  const normalizedSectionTypeKey = normalizeOptionalString(lesson.lessonSectionTypeKey);
  if (normalizedSectionTypeKey === "evaluation") {
    return true;
  }
  return normalizeOptionalString(lesson.lessonSectionType) === "הערכה";
}

function normalizeLessonForBatch(sourceLesson, index) {
  const meta = sourceLesson.parsedLesson?.meta ?? {};
  const lessonNumber = normalizeLessonNumber(meta.lessonNumber);
  return {
    ...sourceLesson,
    index,
    lessonSectionType: meta.lessonType ?? null,
    lessonSectionTypeKey: null,
    lid: lessonNumber ?? 0,
  };
}

function extractSectionById(html, sectionId) {
  const marker = `data-id="${sectionId}"`;
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) {
    return "";
  }
  const start = html.lastIndexOf("<li", markerIndex);
  const next = html.indexOf('<li id="section-', markerIndex + marker.length);
  return html.slice(start === -1 ? markerIndex : start, next === -1 ? undefined : next);
}

function extractSectionItemsFromCourseHtml(html, sectionId) {
  const sectionChunk = extractSectionById(html, sectionId);
  const itemPattern =
    /id="module-(\d+)"[\s\S]*?<div class="activity-item[^"]*"[^>]*data-activityname="([^"]*)"/giu;
  const items = [];
  for (const match of sectionChunk.matchAll(itemPattern)) {
    items.push({
      cmid: match[1],
      name: cleanText(
        String(match[2] ?? "")
          .replace(/&quot;/giu, '"')
          .replace(/&#39;/giu, "'")
          .replace(/&amp;/giu, "&"),
      ),
    });
  }
  return items;
}

async function verifyCreatedTopic(topicResult) {
  const context = await request.newContext({
    storageState: STORAGE_STATE_PATH,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "Accept-Language": "he-IL,he;q=0.9,en;q=0.8" },
  });
  try {
    const response = await context.get(topicResult.createdTopicUrl, {
      failOnStatusCode: false,
      timeout: 120_000,
    });
    const body = await response.text();
    if (!response.ok()) {
      throw new Error(`Could not verify topic page (${response.status()}): ${topicResult.createdTopicUrl}`);
    }
    return extractSectionItemsFromCourseHtml(body, topicResult.createdTopicSectionId);
  } finally {
    await context.dispose();
  }
}

async function main() {
  ensureDirectory(OUTPUT_DIR);
  const cookieHeader = DRY_RUN
    ? ""
    : readCookieHeaderFromStorageState(STORAGE_STATE_PATH, ORIGIN);
  if (!DRY_RUN && !cookieHeader) {
    throw new Error(`Could not build Moodle cookie header from ${STORAGE_STATE_PATH}`);
  }

  const report = {
    clusterUrl: CLUSTER_URL,
    dryRun: DRY_RUN,
    folderUrl: FOLDER_URL,
    draftPath: DRAFT_PATH || null,
    questionOverridesPath: QUESTION_OVERRIDES_PATH || null,
    outputDir: OUTPUT_DIR,
    startedAt: new Date().toISOString(),
    topicName: TOPIC_NAME,
    results: [],
  };
  writeJson(path.join(OUTPUT_DIR, "progress.json"), report);

  let parsedFolder;
  let draft = null;
  if (DRAFT_PATH) {
    const resolvedDraftPath = path.resolve(DRAFT_PATH);
    draft = JSON.parse(fs.readFileSync(resolvedDraftPath, "utf8"));
    if (!draft?.parsedLesson) {
      throw new Error(`Word flow draft is missing parsedLesson: ${resolvedDraftPath}`);
    }
    const lessonName =
      normalizeOptionalString(draft.parsedLesson.meta?.lessonName)
      || normalizeOptionalString(draft.fileName)
      || TOPIC_NAME;
    parsedFolder = {
      folderId: normalizeOptionalString(draft.sourceLessonId) || "word-flow-draft",
      folderTitle:
        normalizeOptionalString(draft.parsedLesson.meta?.unitName)
        || normalizeOptionalString(draft.fileName)
        || TOPIC_NAME,
      files: [],
      lessons: [
        {
          fileName: draft.fileName,
          id: normalizeOptionalString(draft.sourceLessonId) || "word-flow-draft:lesson:1",
          name: lessonName,
          parsedLesson: draft.parsedLesson,
        },
      ],
    };
    report.draft = {
      designProfile: draft.designProfile ?? null,
      draftId: draft.draftId ?? null,
      revision: draft.revision ?? null,
      savedAt: draft.savedAt ?? null,
      sourceLessonId: draft.sourceLessonId ?? null,
    };
    writeJson(path.join(OUTPUT_DIR, "source-draft.json"), draft);
  } else {
    parsedFolder = await apiPost(
      "/google-drive-source/parsed-folder",
      { folderUrl: FOLDER_URL },
      "resolve parsed Google Drive folder",
    );
  }
  report.questionOverrides = applyQuestionOverrides(
    parsedFolder,
    QUESTION_OVERRIDES_PATH,
  );
  report.folder = {
    folderId: parsedFolder.folderId,
    folderTitle: parsedFolder.folderTitle,
    fileCount: parsedFolder.files?.length ?? 0,
    lessonCount: parsedFolder.lessons?.length ?? 0,
  };
  writeJson(path.join(OUTPUT_DIR, "parsed-folder.json"), parsedFolder);

  const topicResult = DRY_RUN
    ? {
        clusterUrl: CLUSTER_URL,
        createdTopicName: TOPIC_NAME,
        status: "dry-run-not-created",
      }
    : await apiPost(
        "/render/moodle-topic/create",
        {
          clusterUrl: CLUSTER_URL,
          cookieHeader,
          topicName: TOPIC_NAME,
        },
        "create Moodle topic",
      );
  report.topic = topicResult;
  writeJson(path.join(OUTPUT_DIR, "progress.json"), report);
  console.log(
    DRY_RUN
      ? `dry-run topic: ${TOPIC_NAME}`
      : `created topic: ${topicResult.createdTopicUrl}`,
  );

  let lastSectionLabelKey = null;
  const lessons = (parsedFolder.lessons ?? []).map(normalizeLessonForBatch);
  for (let index = 0; index < lessons.length; index += 1) {
    if (ONLY_LESSON_INDEXES.size > 0 && !ONLY_LESSON_INDEXES.has(index + 1)) {
      continue;
    }
    const lesson = lessons[index];
    const lessonName = lesson.name ?? `שיעור ${lesson.id}`;
    console.log(`transfer ${index + 1}/${lessons.length}: ${lessonName}`);

    if (shouldSkipLessonInBatchAutomation(lesson)) {
      report.results.push({
        lessonId: lesson.id,
        lessonName,
        status: "skipped",
        error: "Skipped because lesson is marked as evaluation.",
        questionCount: 0,
        contentCount: 0,
      });
      writeJson(path.join(OUTPUT_DIR, "progress.json"), report);
      continue;
    }

    try {
      const parsedLesson = lesson.parsedLesson;
      if (!parsedLesson) {
        throw new Error("Missing parsedLesson payload.");
      }

      const renderResult = await apiPost(
        "/render/parsed-lesson",
        {
          category: buildAutomationCategory(parsedFolder.folderTitle ?? "", lessonName),
          designProfile: DESIGN_PROFILE || draft?.designProfile || undefined,
          parsedLesson,
          splitOptions: {
            includeAreaOne: true,
            pageStartIndex: 1,
          },
        },
        `render lesson ${lessonName}`,
      );
      writeJson(path.join(OUTPUT_DIR, `render-${index + 1}.json`), renderResult);

      const splitPages = parseSplitScreenXml(renderResult.splitXml);
      const contentPages = buildWorksheetContentSyncPages(
        splitPages,
        {
          allowedPageNumbers: extractModuleQuestionPageNumbers(renderResult.moduleXml),
          lessonNumber:
            parsedLesson.meta?.lessonNumber
            || (lesson.lid > 0 ? lesson.lid : lesson.index + 1),
        },
      );
      assertContentPageCoverage(splitPages, contentPages);
      const moduleXml = hasModuleQuestions(renderResult.moduleXml)
        ? renderResult.moduleXml
        : undefined;

      if (!moduleXml && contentPages.length === 0) {
        throw new Error("Lesson produced no questions or content pages.");
      }

      const worksheetExaminerInstructions = buildWorksheetExaminerInstructionsInput(
        parsedLesson.meta,
        {
          lessonName,
          lessonType: lesson.lessonSectionType ?? null,
          numbering: lesson.lid > 0 ? String(lesson.lid) : String(lesson.index + 1),
        },
      );
      const sectionLabel = resolveLessonSectionLabel(
        worksheetExaminerInstructions?.numbering,
        worksheetExaminerInstructions?.lessonType,
      );

      if (DRY_RUN) {
        report.results.push({
          lessonId: lesson.id,
          lessonName,
          status: "dry-run",
          wouldCreate: moduleXml ? "worksheet" : "page",
          wouldCreateLabel:
            sectionLabel && sectionLabel.key !== lastSectionLabelKey
              ? sectionLabel.name
              : null,
          questionCount: moduleXml ? countModuleQuestions(moduleXml) : 0,
          contentCount: contentPages.length,
          contentPages: contentPages.map((page) => ({
            contentName: page.contentName,
            pageNumber: page.pageNumber,
            textLength: page.contentHtml.length,
          })),
          worksheetExaminerInstructions,
        });
        if (sectionLabel) {
          lastSectionLabelKey = sectionLabel.key;
        }
        writeJson(path.join(OUTPUT_DIR, "progress.json"), report);
        continue;
      }

      let createdLabelName;
      let createdLabelUrl;

      if (sectionLabel && sectionLabel.key !== lastSectionLabelKey) {
        const labelResult = await apiPost(
          "/render/moodle-label-content",
          {
            cookieHeader,
            labelUrl: topicResult.labelCreateUrl,
            labelAutomationMeta: worksheetExaminerInstructions,
          },
          `create label before ${lessonName}`,
        );
        createdLabelName = labelResult.createdLabelName ?? sectionLabel.name;
        createdLabelUrl = labelResult.createdLabelUrl ?? undefined;
        lastSectionLabelKey = sectionLabel.key;
      }

      if (!moduleXml) {
        const pageResult = await apiPost(
          "/render/moodle-page-content",
          {
            cookieHeader,
            pageUrl: topicResult.pageCreateUrl,
            pageContentHtml: buildMergedPageContentHtml(contentPages),
            pageAutomationMeta: worksheetExaminerInstructions,
            pageName: lessonName,
          },
          `create page ${lessonName}`,
        );
        report.results.push({
          lessonId: lesson.id,
          lessonName,
          status: "success",
          createdLabelName,
          createdLabelUrl,
          createdTopicName: topicResult.createdTopicName,
          createdTopicUrl: topicResult.createdTopicUrl,
          createdPageName: pageResult.createdPageName ?? lessonName,
          createdPageUrl: pageResult.createdPageUrl ?? undefined,
          questionCount: 0,
          contentCount: contentPages.length,
        });
      } else {
        const syncResult = await apiPost(
          "/render/moodle-worksheet/full-sync",
          {
            cookieHeader,
            worksheetUrl: topicResult.worksheetCreateUrl,
            moduleXml,
            contentPages,
            normalizePageNumbers: true,
            respectPageNumbers: true,
            worksheetExaminerInstructions,
          },
          `sync worksheet ${lessonName}`,
        );
        report.results.push({
          lessonId: lesson.id,
          lessonName,
          status: "success",
          createdLabelName,
          createdLabelUrl,
          createdTopicName: topicResult.createdTopicName,
          createdTopicUrl: topicResult.createdTopicUrl,
          createdWorksheetName: syncResult.worksheetCreatedName ?? lessonName,
          createdWorksheetUrl: syncResult.worksheetCreatedUrl ?? undefined,
          questionCount: syncResult.finalQuestionCount,
          contentCount: syncResult.finalContentCount,
        });
      }
    } catch (error) {
      report.results.push({
        lessonId: lesson.id,
        lessonName,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        questionCount: 0,
        contentCount: 0,
      });
    }

    writeJson(path.join(OUTPUT_DIR, "progress.json"), report);
  }

  if (DRY_RUN) {
    report.verification = {
      errorCount: report.results.filter((entry) => entry.status === "error").length,
      itemCount: null,
      items: [],
      skippedCount: report.results.filter((entry) => entry.status === "skipped").length,
      status: "dry-run-not-verified-live",
      successCount: report.results.filter((entry) => entry.status === "dry-run").length,
    };
  } else {
    const topicItems = await verifyCreatedTopic(topicResult);
    report.verification = {
      itemCount: topicItems.length,
      items: topicItems,
      successCount: report.results.filter((entry) => entry.status === "success").length,
      errorCount: report.results.filter((entry) => entry.status === "error").length,
      skippedCount: report.results.filter((entry) => entry.status === "skipped").length,
    };
  }
  report.finishedAt = new Date().toISOString();
  writeJson(path.join(OUTPUT_DIR, "report.json"), report);

  console.log(
    JSON.stringify(
      {
        topicUrl: topicResult.createdTopicUrl,
        itemCount: report.verification.itemCount,
        successCount: report.verification.successCount,
        errorCount: report.verification.errorCount,
        skippedCount: report.verification.skippedCount,
      },
      null,
      2,
    ),
  );

  if (report.verification.errorCount > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
