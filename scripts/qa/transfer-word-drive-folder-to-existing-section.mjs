import fs from "node:fs";
import path from "node:path";
import { request } from "playwright";
import { JSDOM } from "jsdom";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const ORIGIN = "https://artzi.lms.education.gov.il";
const FOLDER_URL =
  process.env.WORD_DRIVE_FOLDER_URL
  ?? "https://drive.google.com/drive/folders/1SxZY-C0DCxB8h9mO7-Wvs8aysFQg0BOI";
const COURSE_ID = process.env.WORD_TARGET_COURSE_ID ?? "16742";
const SECTION_NUMBER = process.env.WORD_TARGET_SECTION_NUMBER ?? "11";
const SECTION_ID = process.env.WORD_TARGET_SECTION_ID ?? "213775";
const TOPIC_NAME = process.env.WORD_TARGET_TOPIC_NAME ?? "עזרא";
const TARGET_WORKSHEET_CMID = String(process.env.WORD_TARGET_WORKSHEET_CMID ?? "").trim();
const TARGET_WORKSHEET_CREATE_URL = String(
  process.env.WORD_TARGET_WORKSHEET_CREATE_URL ?? "",
).trim();
const TEMPLATE_WORKSHEET_URL = String(process.env.WORD_TEMPLATE_WORKSHEET_URL ?? "").trim();
const DRAFT_PATH = String(process.env.WORD_FLOW_DRAFT_PATH ?? "").trim();
const DESIGN_PROFILE = String(process.env.WORD_DESIGN_PROFILE ?? "").trim();
const DRY_RUN = String(process.env.WORD_TRANSFER_DRY_RUN ?? "true").toLowerCase() !== "false";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.WORD_TRANSFER_OUTPUT_DIR
  ?? `output/qa/live/word-drive-ezra-course-${COURSE_ID}-${new Date().toISOString().slice(0, 10)}`,
);
const ONLY_LESSON_INDEXES = new Set(
  String(process.env.WORD_ONLY_LESSON_INDEXES ?? "")
    .split(",")
    .map((value) => Number.parseInt(value.trim(), 10))
    .filter((value) => Number.isInteger(value) && value >= 1),
);
const SKIP_LABELS = String(process.env.WORD_SKIP_LABELS ?? "false").toLowerCase() === "true";
const SKIP_SECTION_RENAME =
  String(process.env.WORD_SKIP_SECTION_RENAME ?? "false").toLowerCase() === "true";
const REPLACE_EXISTING_WORKSHEET_STRUCTURE =
  String(process.env.WORD_REPLACE_EXISTING_WORKSHEET_STRUCTURE ?? "false").toLowerCase() === "true";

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

function cleanText(value) {
  return String(value ?? "")
    .replace(/&nbsp;/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function canonicalizeContentHtml(value) {
  const documentValue = new JSDOM(`<body>${String(value ?? "")}</body>`).window.document;
  return documentValue.body.innerHTML.replace(/\s+/gu, " ").trim();
}

function normalizeOptionalString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function readCookieHeaderFromStorageState(storageStatePath, origin) {
  const storage = JSON.parse(fs.readFileSync(storageStatePath, "utf8"));
  const host = new URL(origin).hostname;
  return (storage.cookies ?? [])
    .filter((cookie) => {
      const domain = String(cookie.domain ?? "").replace(/^\./u, "");
      return host === domain || host.endsWith(`.${domain}`);
    })
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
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

function buildModuleQuestionPageNumberMap(moduleXml) {
  if (!String(moduleXml ?? "").trim()) {
    return {};
  }
  const documentValue = parseXml(moduleXml);
  return Object.fromEntries(
    Array.from(documentValue.querySelectorAll("question"))
      .filter((questionNode) => questionNode.getAttribute("type") !== "category")
      .map((questionNode) => {
        const questionName = questionNode.querySelector("name > text")?.textContent?.trim() ?? "";
        return [questionName, parseQuestionPlacement(questionName)];
      })
      .filter(
        (entry) => entry[0] && Number.isInteger(entry[1]) && Number(entry[1]) >= 1,
      ),
  );
}

function buildModuleQuestionNames(moduleXml) {
  if (!String(moduleXml ?? "").trim()) {
    return [];
  }
  const documentValue = parseXml(moduleXml);
  return Array.from(documentValue.querySelectorAll("question"))
    .filter((questionNode) => questionNode.getAttribute("type") !== "category")
    .map((questionNode) => cleanText(questionNode.querySelector("name > text")?.textContent));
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
  return Array.from(String(moduleXml ?? "").matchAll(/<question\s+type="(?!category\b)[^"]+"/giu)).length;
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
  const mishnaReference = normalizeOptionalString(lessonMeta?.mishnaReference);

  if (
    !workTitle
    && !cluster
    && !description
    && !lessonType
    && !pair
    && !unitName
    && !numbering
    && !mishnaReference
  ) {
    return undefined;
  }
  return {
    workTitle,
    cluster,
    description,
    lessonType,
    mishnaReference,
    pair,
    unitName,
    numbering,
  };
}

function resolveLessonSectionLabel(numbering, lessonType) {
  const normalizedLessonType = normalizeOptionalString(lessonType);
  if (normalizedLessonType) {
    if (/פתיחה|מבוא/u.test(normalizedLessonType)) {
      return { key: "intro", name: "פתיחה ומבוא" };
    }
    if (/קריאה|עיון/u.test(normalizedLessonType)) {
      return { key: "reading", name: "קריאה ועיון" };
    }
    if (/הרחבה|העמקה/u.test(normalizedLessonType)) {
      return { key: "deepening", name: "הרחבה והעמקה" };
    }
  }

  const numericLessonNumber = Number.parseInt(String(numbering ?? "").trim(), 10);
  if (numericLessonNumber === 1 || numericLessonNumber === 2) {
    return { key: "intro", name: "פתיחה ומבוא" };
  }
  if (numericLessonNumber === 3) {
    return { key: "reading", name: "קריאה ועיון" };
  }
  if (numericLessonNumber === 4 || numericLessonNumber === 5) {
    return { key: "deepening", name: "הרחבה והעמקה" };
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

function buildMoodleActivityCreateUrl(activityType) {
  if (activityType === "moeworksheets" && TARGET_WORKSHEET_CREATE_URL) {
    return TARGET_WORKSHEET_CREATE_URL;
  }
  return `${ORIGIN}/course/modedit.php?add=${activityType}&type&course=${COURSE_ID}&section=${SECTION_NUMBER}&return=0`;
}

function extractFormDefinition(form, pageUrl) {
  const fields = {};
  let submitButton = null;
  for (const element of Array.from(form.elements)) {
    const name = element.getAttribute("name")?.trim() ?? "";
    if (!name || element.hasAttribute("disabled")) {
      continue;
    }
    const tagName = element.tagName.toLowerCase();
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    if (type === "file" || type === "button" || type === "reset") {
      continue;
    }
    if (type === "submit") {
      if (!submitButton && name !== "cancel") {
        submitButton = { name, value: element.getAttribute("value") ?? "1" };
      }
      continue;
    }
    if ((type === "checkbox" || type === "radio") && !element.checked) {
      continue;
    }
    if (tagName === "textarea") {
      fields[name] = element.value ?? element.textContent ?? "";
      continue;
    }
    fields[name] = element.value ?? "";
  }
  return {
    actionUrl: new URL(form.getAttribute("action") || pageUrl, pageUrl).toString(),
    fields,
    submitButton,
  };
}

async function renameTargetSectionIfNeeded(topicName) {
  const context = await request.newContext({
    storageState: STORAGE_STATE_PATH,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "Accept-Language": "he-IL,he;q=0.9,en;q=0.8" },
  });
  try {
    const editUrl = `${ORIGIN}/course/editsection.php?id=${SECTION_ID}&sr=${SECTION_NUMBER}`;
    const response = await context.get(editUrl, { failOnStatusCode: false, timeout: 120_000 });
    const html = await response.text();
    if (!response.ok()) {
      throw new Error(`Could not open section settings (${response.status()}): ${editUrl}`);
    }

    const doc = new JSDOM(html).window.document;
    const form = Array.from(doc.querySelectorAll("form")).find((formNode) =>
      formNode.querySelector("input[name='_qf__editsection_form']")
      && formNode.querySelector("input[name='name']")
    );
    if (!form) {
      throw new Error("Could not locate Moodle section edit form.");
    }

    const extracted = extractFormDefinition(form, editUrl);
    extracted.fields.name = topicName;
    extracted.fields["summary_editor[format]"] = extracted.fields["summary_editor[format]"] || "1";
    if (extracted.submitButton?.name) {
      extracted.fields[extracted.submitButton.name] = extracted.submitButton.value || "1";
    } else {
      extracted.fields.submitbutton = "שמירת שינויים";
    }

    const submit = await context.post(extracted.actionUrl, {
      failOnStatusCode: false,
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        origin: ORIGIN,
        referer: editUrl,
      },
      data: new URLSearchParams(extracted.fields).toString(),
      timeout: 120_000,
    });
    await submit.text();

    const verify = await context.get(editUrl, { failOnStatusCode: false, timeout: 120_000 });
    const verifyHtml = await verify.text();
    const verifyDoc = new JSDOM(verifyHtml).window.document;
    const finalName = cleanText(verifyDoc.querySelector("input[name='name']")?.getAttribute("value") ?? "");
    if (finalName !== topicName) {
      throw new Error(`Section rename did not persist. Current name: ${finalName || "(empty)"}`);
    }
    return { sectionEditUrl: editUrl, sectionName: finalName };
  } finally {
    await context.dispose();
  }
}

async function verifyTargetSection() {
  const context = await request.newContext({
    storageState: STORAGE_STATE_PATH,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "Accept-Language": "he-IL,he;q=0.9,en;q=0.8" },
  });
  try {
    const sectionUrl = `${ORIGIN}/course/view.php?id=${COURSE_ID}&section=${SECTION_NUMBER}`;
    const response = await context.get(sectionUrl, { failOnStatusCode: false, timeout: 120_000 });
    const html = await response.text();
    if (!response.ok()) {
      throw new Error(`Could not verify section (${response.status()}): ${sectionUrl}`);
    }
    const doc = new JSDOM(html).window.document;
    const sectionNode = doc.querySelector(`#section-${SECTION_NUMBER}`) ?? doc;
    const items = Array.from(sectionNode.querySelectorAll("[id^='module-'], li.activity"))
      .map((node) => {
        const cmid =
          node.getAttribute("data-cmid")
          || node.id?.replace(/^module-/u, "")
          || "";
        const name =
          node.querySelector(".activity-item")?.getAttribute("data-activityname")
          || node.getAttribute("data-title")
          || node.querySelector(".activityname, .instancename")?.textContent
          || "";
        return { cmid, name: cleanText(name) };
      })
      .filter((item, index, array) =>
        item.cmid && array.findIndex((other) => other.cmid === item.cmid) === index
      );
    return { sectionUrl, itemCount: items.length, items };
  } finally {
    await context.dispose();
  }
}

async function main() {
  ensureDirectory(OUTPUT_DIR);
  const requiresCookieHeader = !DRY_RUN;
  const cookieHeader = requiresCookieHeader
    ? readCookieHeaderFromStorageState(STORAGE_STATE_PATH, ORIGIN)
    : "";
  if (!cookieHeader) {
    if (requiresCookieHeader) {
      throw new Error(`Could not build Moodle cookie header from ${STORAGE_STATE_PATH}`);
    }
  }

  const report = {
    courseId: COURSE_ID,
    sectionId: SECTION_ID,
    sectionNumber: SECTION_NUMBER,
    folderUrl: FOLDER_URL,
    draftPath: DRAFT_PATH || null,
    targetWorksheetCmid: TARGET_WORKSHEET_CMID || null,
    targetWorksheetCreateUrl: TARGET_WORKSHEET_CREATE_URL || null,
    templateWorksheetUrl: TEMPLATE_WORKSHEET_URL || null,
    outputDir: OUTPUT_DIR,
    startedAt: new Date().toISOString(),
    topicName: TOPIC_NAME,
    dryRun: DRY_RUN,
    results: [],
  };
  writeJson(path.join(OUTPUT_DIR, "progress.json"), report);

  if (DRY_RUN) {
    report.section = {
      sectionEditUrl: `${ORIGIN}/course/editsection.php?id=${SECTION_ID}&sr=${SECTION_NUMBER}`,
      sectionName: TOPIC_NAME,
      status: "dry-run-not-renamed",
    };
  } else if (TARGET_WORKSHEET_CMID || SKIP_SECTION_RENAME) {
    report.section = {
      sectionEditUrl: `${ORIGIN}/course/editsection.php?id=${SECTION_ID}&sr=${SECTION_NUMBER}`,
      sectionName: TOPIC_NAME,
      status: TARGET_WORKSHEET_CMID
        ? "existing-worksheet-not-renamed"
        : "section-rename-skipped",
    };
  } else {
    const renameResult = await renameTargetSectionIfNeeded(TOPIC_NAME);
    report.section = renameResult;
  }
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
  report.folder = {
    folderId: parsedFolder.folderId,
    folderTitle: parsedFolder.folderTitle,
    fileCount: parsedFolder.files?.length ?? 0,
    lessonCount: parsedFolder.lessons?.length ?? 0,
  };
  writeJson(path.join(OUTPUT_DIR, "parsed-folder.json"), parsedFolder);

  let lastSectionLabelKey = null;
  const lessons = (parsedFolder.lessons ?? []).map(normalizeLessonForBatch);
  const selectedLessonCount = lessons.filter(
    (_lesson, index) => ONLY_LESSON_INDEXES.size === 0 || ONLY_LESSON_INDEXES.has(index + 1),
  ).length;
  if (TARGET_WORKSHEET_CMID && selectedLessonCount !== 1) {
    throw new Error("WORD_TARGET_WORKSHEET_CMID requires exactly one source lesson.");
  }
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
          category: buildAutomationCategory(parsedFolder.folderTitle ?? TOPIC_NAME, lessonName),
          companionSource: draft?.companionSource ?? null,
          designProfile: DESIGN_PROFILE || draft?.designProfile || "bible",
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
      writeJson(path.join(OUTPUT_DIR, `content-pages-${index + 1}.json`), contentPages);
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
          wouldCreateLabel: !TARGET_WORKSHEET_CMID && !SKIP_LABELS && sectionLabel && sectionLabel.key !== lastSectionLabelKey
            ? sectionLabel.name
            : null,
          wouldCreate: TARGET_WORKSHEET_CMID ? null : moduleXml ? "worksheet" : "page",
          wouldUpdateWorksheetCmid: TARGET_WORKSHEET_CMID || null,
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

      if (
        !TARGET_WORKSHEET_CMID
        && !SKIP_LABELS
        && sectionLabel
        && sectionLabel.key !== lastSectionLabelKey
      ) {
        try {
          const labelResult = await apiPost(
            "/render/moodle-label-content",
            {
              cookieHeader,
              labelUrl: buildMoodleActivityCreateUrl("label"),
              labelAutomationMeta: worksheetExaminerInstructions,
            },
            `create label before ${lessonName}`,
          );
          createdLabelName = labelResult.createdLabelName ?? sectionLabel.name;
          createdLabelUrl = labelResult.createdLabelUrl ?? undefined;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/Label create submit failed \(HTTP 404\)/u.test(message)) {
            throw error;
          }
          createdLabelName = sectionLabel.name;
          report.warnings = report.warnings ?? [];
          report.warnings.push({
            lessonName,
            warning: "Label was likely created, but Moodle returned 404 after label submit.",
          });
        }
        lastSectionLabelKey = sectionLabel.key;
      }

      if (!moduleXml) {
        const pageResult = await apiPost(
          "/render/moodle-page-content",
          {
            cookieHeader,
            pageUrl: buildMoodleActivityCreateUrl("page"),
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
          createdPageName: pageResult.createdPageName ?? lessonName,
          createdPageUrl: pageResult.createdPageUrl ?? undefined,
          questionCount: 0,
          contentCount: contentPages.length,
        });
      } else if (TARGET_WORKSHEET_CMID) {
        const worksheetEditUrl = `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${TARGET_WORKSHEET_CMID}`;
        const [currentQuestions, currentContent] = await Promise.all([
          apiPost(
            "/render/moodle-worksheet-questions",
            { cookieHeader, worksheetUrl: worksheetEditUrl },
            `read worksheet questions ${lessonName}`,
          ),
          apiPost(
            "/render/moodle-worksheet-content-pages",
            { cookieHeader, worksheetUrl: worksheetEditUrl },
            `read worksheet content ${lessonName}`,
          ),
        ]);
        writeJson(path.join(OUTPUT_DIR, `pre-update-questions-${index + 1}.json`), currentQuestions);
        writeJson(path.join(OUTPUT_DIR, `pre-update-content-${index + 1}.json`), currentContent);
        if (REPLACE_EXISTING_WORKSHEET_STRUCTURE) {
          const syncResult = await apiPost(
            "/render/moodle-worksheet/full-sync",
            {
              cookieHeader,
              worksheetUrl: worksheetEditUrl,
              moduleXml,
              contentPages,
              normalizePageNumbers: false,
              respectPageNumbers: true,
              templateProfile: DESIGN_PROFILE || draft?.designProfile || "bible",
              worksheetExaminerInstructions,
              worksheetName: lessonName,
              clearWorksheetQuestionBankCategory: true,
            },
            `replace worksheet structure ${lessonName}`,
          );
          writeJson(path.join(OUTPUT_DIR, `replace-full-sync-${index + 1}.json`), syncResult);
          const [finalQuestions, finalContent] = await Promise.all([
            apiPost(
              "/render/moodle-worksheet-questions",
              { cookieHeader, worksheetUrl: worksheetEditUrl },
              `verify replaced worksheet questions ${lessonName}`,
            ),
            apiPost(
              "/render/moodle-worksheet-content-pages",
              { cookieHeader, worksheetUrl: worksheetEditUrl },
              `verify replaced worksheet content ${lessonName}`,
            ),
          ]);
          writeJson(path.join(OUTPUT_DIR, `post-update-questions-${index + 1}.json`), finalQuestions);
          writeJson(path.join(OUTPUT_DIR, `post-update-content-${index + 1}.json`), finalContent);

          const expectedQuestionNames = buildModuleQuestionNames(moduleXml);
          const finalQuestionNames = (finalQuestions.questions ?? []).map((question) =>
            cleanText(question.questionName)
          );
          const contentNamesExact = JSON.stringify(
            finalContent.contentPages.map((page) => cleanText(page.contentName)),
          ) === JSON.stringify(contentPages.map((page) => cleanText(page.contentName)));
          const contentHtmlExact = finalContent.contentPages.every(
            (page, contentIndex) =>
              canonicalizeContentHtml(page.contentHtml)
              === canonicalizeContentHtml(contentPages[contentIndex]?.contentHtml),
          );
          const verificationChecks = {
            questionCountExact: finalQuestions.questionCount === expectedQuestionNames.length,
            questionNamesExact: JSON.stringify(finalQuestionNames) === JSON.stringify(expectedQuestionNames),
            contentCountExact: finalContent.contentCount === contentPages.length,
            contentNamesExact,
            contentHtmlExact,
            examinerInstructionsUpdated: syncResult.updatedExaminerInstructions === true,
          };
          writeJson(
            path.join(OUTPUT_DIR, `post-update-verification-${index + 1}.json`),
            verificationChecks,
          );
          const failedChecks = Object.entries(verificationChecks)
            .filter(([, passed]) => !passed)
            .map(([name]) => name);
          if (failedChecks.length > 0) {
            throw new Error(`Post-replacement verification failed: ${failedChecks.join(", ")}.`);
          }
          report.results.push({
            lessonId: lesson.id,
            lessonName,
            status: "success",
            updatedWorksheetUrl: `${ORIGIN}/mod/moeworksheets/view.php?id=${TARGET_WORKSHEET_CMID}`,
            updatedContentIds: (syncResult.createdContentPages ?? []).map((page) => page.contentId),
            updatedContentCount: finalContent.contentCount,
            questionCount: finalQuestions.questionCount,
            contentCount: finalContent.contentCount,
            updatedExaminerInstructions: syncResult.updatedExaminerInstructions === true,
            worksheetSettingsUrl: syncResult.worksheetSettingsUrl ?? null,
            createdExternalActivities: syncResult.createdExternalActivities ?? [],
            verificationChecks,
          });
          writeJson(path.join(OUTPUT_DIR, "progress.json"), report);
          continue;
        }
        if (currentContent.contentCount !== contentPages.length) {
          throw new Error(
            `Existing content count mismatch: expected ${contentPages.length}, got ${currentContent.contentCount}.`,
          );
        }
        const contentPayload = currentContent.contentPages.map((currentPage, contentIndex) => {
          const generatedPage = contentPages[contentIndex];
          if (cleanText(currentPage.contentName) !== cleanText(generatedPage.contentName)) {
            throw new Error(
              `Existing content name mismatch at page ${contentIndex + 1}: expected "${generatedPage.contentName}", got "${currentPage.contentName}".`,
            );
          }
          return {
            contentId: currentPage.contentId,
            contentName: currentPage.contentName,
            contentType: currentPage.contentType ?? undefined,
            contentHtml: generatedPage.contentHtml,
          };
        });
        const contentUpdate = await apiPost(
          "/render/moodle-worksheet-content-pages/update-batch",
          { cookieHeader, worksheetUrl: worksheetEditUrl, contentPages: contentPayload },
          `update worksheet content ${lessonName}`,
        );
        const syncResult = await apiPost(
          "/render/moodle-sync-questions",
          {
            editUrl: worksheetEditUrl,
            cookieHeader,
            moduleXml,
            clearExisting: true,
            clearWorksheetQuestionBankCategory: true,
            questionPageNumbers: buildModuleQuestionPageNumberMap(moduleXml),
            relaxedMatching: false,
            respectPageNumbers: true,
          },
          `update worksheet questions ${lessonName}`,
        );
        const examinerInstructionsUpdate = await apiPost(
          "/render/moodle-worksheet/examiner-instructions",
          {
            worksheetUrl: worksheetEditUrl,
            cookieHeader,
            templateProfile: DESIGN_PROFILE || draft?.designProfile || "bible",
            worksheetExaminerInstructions,
          },
          `update worksheet examiner instructions ${lessonName}`,
        );
        writeJson(
          path.join(OUTPUT_DIR, `post-update-examiner-instructions-${index + 1}.json`),
          examinerInstructionsUpdate,
        );
        const [finalQuestions, finalContent] = await Promise.all([
          apiPost(
            "/render/moodle-worksheet-questions",
            { cookieHeader, worksheetUrl: worksheetEditUrl },
            `verify worksheet questions ${lessonName}`,
          ),
          apiPost(
            "/render/moodle-worksheet-content-pages",
            { cookieHeader, worksheetUrl: worksheetEditUrl },
            `verify worksheet content ${lessonName}`,
          ),
        ]);
        writeJson(path.join(OUTPUT_DIR, `post-update-questions-${index + 1}.json`), finalQuestions);
        writeJson(path.join(OUTPUT_DIR, `post-update-content-${index + 1}.json`), finalContent);

        const expectedQuestionNames = buildModuleQuestionNames(moduleXml);
        const finalQuestionNames = (finalQuestions.questions ?? []).map((question) =>
          cleanText(question.questionName)
        );
        const contentIdsExact = JSON.stringify(finalContent.contentPages.map((page) => page.contentId))
          === JSON.stringify(currentContent.contentPages.map((page) => page.contentId));
        const contentNamesExact = JSON.stringify(finalContent.contentPages.map((page) => cleanText(page.contentName)))
          === JSON.stringify(currentContent.contentPages.map((page) => cleanText(page.contentName)));
        const contentHtmlExact = finalContent.contentPages.every(
          (page, contentIndex) =>
            canonicalizeContentHtml(page.contentHtml)
            === canonicalizeContentHtml(contentPages[contentIndex]?.contentHtml),
        );
        const verificationChecks = {
          questionCountExact: finalQuestions.questionCount === expectedQuestionNames.length,
          questionNamesExact: JSON.stringify(finalQuestionNames) === JSON.stringify(expectedQuestionNames),
          contentCountExact: finalContent.contentCount === contentPages.length,
          contentIdsExact,
          contentNamesExact,
          contentHtmlExact,
          examinerInstructionsUpdated:
            examinerInstructionsUpdate.updatedExaminerInstructions === true,
        };
        writeJson(path.join(OUTPUT_DIR, `post-update-verification-${index + 1}.json`), verificationChecks);
        const failedChecks = Object.entries(verificationChecks)
          .filter(([, passed]) => !passed)
          .map(([name]) => name);
        if (failedChecks.length > 0) {
          throw new Error(`Post-update verification failed: ${failedChecks.join(", ")}.`);
        }
        report.results.push({
          lessonId: lesson.id,
          lessonName,
          status: "success",
          updatedWorksheetUrl: `${ORIGIN}/mod/moeworksheets/view.php?id=${TARGET_WORKSHEET_CMID}`,
          updatedContentIds: contentPayload.map((page) => page.contentId),
          updatedContentCount: contentUpdate.updatedCount ?? contentPayload.length,
          questionCount: syncResult.finalSlotCount,
          contentCount: contentPages.length,
          updatedExaminerInstructions:
            examinerInstructionsUpdate.updatedExaminerInstructions === true,
          worksheetSettingsUrl: examinerInstructionsUpdate.worksheetSettingsUrl ?? null,
          verificationChecks,
        });
      } else {
        const syncResult = await apiPost(
          "/render/moodle-worksheet/full-sync",
          {
            cookieHeader,
            worksheetUrl: buildMoodleActivityCreateUrl("moeworksheets"),
            moduleXml,
            contentPages,
            normalizePageNumbers: true,
            respectPageNumbers: true,
            templateProfile: DESIGN_PROFILE || draft?.designProfile || "bible",
            templateWorksheetUrl: TEMPLATE_WORKSHEET_URL || undefined,
            worksheetExaminerInstructions,
            worksheetName: lessonName,
          },
          `sync worksheet ${lessonName}`,
        );
        report.results.push({
          lessonId: lesson.id,
          lessonName,
          status: "success",
          createdLabelName,
          createdLabelUrl,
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

  report.verification = DRY_RUN
    ? {
        sectionUrl: `${ORIGIN}/course/view.php?id=${COURSE_ID}&section=${SECTION_NUMBER}`,
        itemCount: null,
        items: [],
        successCount: report.results.filter((entry) => entry.status === "dry-run").length,
        errorCount: report.results.filter((entry) => entry.status === "error").length,
        skippedCount: report.results.filter((entry) => entry.status === "skipped").length,
        status: "dry-run-not-verified-live",
      }
    : TARGET_WORKSHEET_CMID
      ? {
          sectionUrl: `${ORIGIN}/course/view.php?id=${COURSE_ID}&section=${SECTION_NUMBER}`,
          itemCount: null,
          items: [],
          successCount: report.results.filter((entry) => entry.status === "success").length,
          errorCount: report.results.filter((entry) => entry.status === "error").length,
          skippedCount: report.results.filter((entry) => entry.status === "skipped").length,
          status: "existing-worksheet-verified",
        }
    : {
        ...(await verifyTargetSection()),
        successCount: report.results.filter((entry) => entry.status === "success").length,
        errorCount: report.results.filter((entry) => entry.status === "error").length,
        skippedCount: report.results.filter((entry) => entry.status === "skipped").length,
      };
  report.finishedAt = new Date().toISOString();
  writeJson(path.join(OUTPUT_DIR, "report.json"), report);

  console.log(
    JSON.stringify(
      {
        sectionUrl: report.verification.sectionUrl,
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
