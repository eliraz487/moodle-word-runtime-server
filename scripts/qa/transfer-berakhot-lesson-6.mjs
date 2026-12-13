import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";
import { buildNewTemplateDocx } from "../../src/word-lesson/newTemplateDocx.ts";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const APPLY_LIVE = String(process.env.BERAKHOT_6_APPLY_LIVE ?? "false").toLowerCase() === "true";
const TARGET_WORKSHEET_URL = String(
  process.env.BERAKHOT_6_TARGET_WORKSHEET_URL ?? "",
).trim();
const ROOT = path.resolve(
  process.env.BERAKHOT_6_OUTPUT_DIR
    ?? "output/qa/live/berakhot-lesson-6-2026-09-02",
);
const SOURCE_PATH = path.resolve(
  process.env.BERAKHOT_6_SOURCE_PATH
    ?? path.join(ROOT, "source", "lesson-6.docx"),
);
const OUTPUT_DIR = path.join(
  ROOT,
  APPLY_LIVE
    ? TARGET_WORKSHEET_URL
      ? "live-repair"
      : "live-apply"
    : "dry-run",
);
const NORMALIZED_DIR = path.join(ROOT, "normalized-source");
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const ORIGIN = "https://artzi.lms.education.gov.il";
const COURSE_URL = `${ORIGIN}/course/view.php?id=16845&section=1`;
const CREATE_URL = `${ORIGIN}/course/modedit.php?add=moeworksheets&type&course=16845&section=1&return=0&beforemod=0`;
const WORKSHEET_NAME = "6. ברכת כוהנים";
const EXPECTED = {
  pages: 7,
  questions: 26,
  embeddedImages: 5,
  externalActivities: 3,
  matchingPairCounts: [4, 3],
  gapfillWordCounts: [5, 9],
  moeMarkerQuestions: 2,
  publishedPages: 9,
  moeMarkerPages: [3, 5],
};

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeText(fileName, value) {
  ensureDir(OUTPUT_DIR);
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), String(value ?? ""), "utf8");
}

function writeJson(fileName, value) {
  writeText(fileName, `${JSON.stringify(value, null, 2)}\n`);
}

function clean(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function normalize(value) {
  return clean(value)
    .replace(/[\u0591-\u05c7]/gu, "")
    .replace(/["'׳״.,:;!?؟()\[\]{}\-–—]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, found ${actual}.`);
  }
}

function assertArrayEqual(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}.`);
  }
}

function allQuestions(lesson) {
  return lesson.pages.flatMap((page) => page.questions);
}

function embeddedImageCount(lesson) {
  return lesson.pages.reduce(
    (total, page) => total
      + page.contentBlocks.reduce(
        (subtotal, block) => subtotal + (block.embeddedImages?.length ?? 0),
        0,
      )
      + page.questions.reduce(
        (subtotal, question) => subtotal + (question.raw?.embeddedImages?.length ?? 0),
        0,
      ),
    0,
  );
}

function typeCounts(questions) {
  return questions.reduce((counts, question) => {
    const type = clean(question.questionType) || "ללא סוג";
    counts[type] = (counts[type] ?? 0) + 1;
    return counts;
  }, {});
}

function assertParsedLesson(lesson, label) {
  const questions = allQuestions(lesson);
  assertEqual(lesson.pages.length, EXPECTED.pages, `${label} page count`);
  assertEqual(questions.length, EXPECTED.questions, `${label} question count`);
  assertEqual(embeddedImageCount(lesson), EXPECTED.embeddedImages, `${label} embedded image count`);

  if (normalize(lesson.meta.unitName) !== normalize("ברכות")) {
    throw new Error(`${label}: unexpected unit name ${lesson.meta.unitName ?? "(missing)"}.`);
  }
  if (clean(lesson.meta.lessonNumber) !== "6") {
    throw new Error(`${label}: unexpected lesson number ${lesson.meta.lessonNumber ?? "(missing)"}.`);
  }
  if (normalize(lesson.meta.lessonName) !== normalize("ברכת כוהנים")) {
    throw new Error(`${label}: unexpected lesson name ${lesson.meta.lessonName ?? "(missing)"}.`);
  }
  if (!/ברכה\s+מסוג\s+אחר/u.test(clean(lesson.meta.description))) {
    throw new Error(`${label}: the 'what we will learn' description is missing.`);
  }
  if (!/סוטה/u.test(clean(lesson.meta.mishnaReference))) {
    throw new Error(`${label}: the Mishna reference is missing.`);
  }

  const emptyQuestions = questions.filter((question) => clean(question.questionText).length < 3);
  if (emptyQuestions.length > 0) {
    throw new Error(`${label}: found ${emptyQuestions.length} empty questions.`);
  }

  const matchingPairCounts = questions
    .filter((question) => /התאמה/u.test(clean(question.questionType)))
    .map((question) => question.parsed.pairs?.length ?? 0);
  assertArrayEqual(matchingPairCounts, EXPECTED.matchingPairCounts, `${label} matching pairs`);

  const gapfillWordCounts = questions
    .filter((question) => /השלמ/u.test(clean(question.questionType)))
    .map((question) => question.parsed.missingWords?.length ?? 0);
  assertArrayEqual(gapfillWordCounts, EXPECTED.gapfillWordCounts, `${label} gapfill words`);

  const moeMarkers = questions.filter(
    (question) => /moe\s*marker/iu.test(clean(question.questionType)),
  );
  assertEqual(moeMarkers.length, EXPECTED.moeMarkerQuestions, `${label} MOE Marker count`);
  if (moeMarkers.some((question) => clean(question.questionText).length < 100)) {
    throw new Error(`${label}: a MOE Marker question lost its source text.`);
  }

  const stickyNotes = questions.filter(
    (question) => question.parsed.activityKind === "stickyNotes",
  );
  assertEqual(stickyNotes.length, EXPECTED.externalActivities, `${label} sticky-note activities`);

  const recording = questions.find((question) => /הקלטה/u.test(clean(question.questionType)));
  if (!recording) {
    throw new Error(`${label}: recording-upload question is missing.`);
  }

  const questionCorpus = questions.map((question) => clean(question.questionText)).join("\n");
  if (/^\s*(?:צהוב|ירוק|תכלת)\s*$/mu.test(
    questions.flatMap((question) => question.parsed.markedWords ?? []).join("\n"),
  )) {
    throw new Error(`${label}: a color-legend word was parsed as an answer.`);
  }
  if (/\[(?:מקור\s+אחרונים|צרוף\s+קובץ\s+הקלטה|השלמה\s+באמצעות\s+תרמילון)\]/u.test(questionCorpus)) {
    throw new Error(`${label}: an authoring marker leaked into question text.`);
  }

  return {
    embeddedImageCount: embeddedImageCount(lesson),
    pageCount: lesson.pages.length,
    questionCount: questions.length,
    questionTypeCounts: typeCounts(questions),
  };
}

function parseSplitScreenXml(xml) {
  if (!String(xml ?? "").trim()) return [];
  const documentValue = new JSDOM(xml, { contentType: "text/xml" }).window.document;
  if (documentValue.querySelector("parsererror")) {
    throw new Error("Invalid split-screen XML.");
  }
  return Array.from(documentValue.querySelectorAll("page"))
    .map((pageNode) => ({
      pageNumber: Number(pageNode.getAttribute("pageNumber")),
      html: Array.from(pageNode.querySelectorAll("item html"))
        .map((node) => node.textContent ?? "")
        .join("\n")
        .trim(),
    }))
    .filter((page) => Number.isInteger(page.pageNumber) && page.pageNumber >= 1 && page.html)
    .sort((left, right) => left.pageNumber - right.pageNumber);
}

function moduleQuestionPageNumbers(moduleXml) {
  return new Set(
    Array.from(String(moduleXml ?? "").matchAll(/<name>\s*<text>([\s\S]*?)<\/text>\s*<\/name>/giu))
      .map((match) => clean(match[1]).match(/עמוד\s+(\d+)/u)?.[1])
      .map(Number)
      .filter((value) => Number.isInteger(value) && value >= 1),
  );
}

function buildContentPages(splitXml, moduleXml) {
  const allowed = [...moduleQuestionPageNumbers(moduleXml)].sort((left, right) => left - right);
  const pages = new Map();
  for (const page of parseSplitScreenXml(splitXml)) {
    const targetPage = allowed.includes(page.pageNumber)
      ? page.pageNumber
      : allowed.find((candidate) => candidate >= page.pageNumber)
        ?? allowed.at(-1)
        ?? page.pageNumber;
    const chunks = pages.get(targetPage) ?? [];
    chunks.push(page.html);
    pages.set(targetPage, chunks);
  }
  return [...pages.entries()]
    .sort(([left], [right]) => left - right)
    .map(([pageNumber, chunks]) => ({
      pageNumber,
      contentName: `עמוד ${pageNumber}`,
      contentHtml: chunks.join("\n").trim(),
    }));
}

function inspectRenderedArtifacts(render, contentPages) {
  const moduleXml = String(render.moduleXml ?? "");
  const splitXml = String(render.splitXml ?? "");
  const xmlDocument = new JSDOM(moduleXml, { contentType: "text/xml" }).window.document;
  if (xmlDocument.querySelector("parsererror")) {
    throw new Error("Invalid Moodle module XML.");
  }
  const questions = Array.from(xmlDocument.querySelectorAll("question"))
    .filter((question) => question.getAttribute("type") !== "category");
  assertEqual(questions.length, EXPECTED.questions, "rendered Moodle question count");

  const markerQuestions = questions.filter(
    (question) => question.getAttribute("type") === "moemarker",
  );
  assertEqual(markerQuestions.length, EXPECTED.moeMarkerQuestions, "rendered MOE Marker count");
  const markerPages = markerQuestions.map((question) =>
    Number(clean(question.querySelector("name > text")?.textContent).match(/עמוד\s+(\d+)/u)?.[1]),
  );
  assertArrayEqual(markerPages, EXPECTED.moeMarkerPages, "rendered MOE Marker pages");
  for (const pageNumber of markerPages) {
    const pageQuestions = questions.filter((question) =>
      new RegExp(`^עמוד\\s+${pageNumber}\\s+\\|`, "u").test(
        clean(question.querySelector("name > text")?.textContent),
      ),
    );
    assertEqual(pageQuestions.length, 1, `MOE Marker page ${pageNumber} question count`);
    if (contentPages.some((page) => page.pageNumber === pageNumber)) {
      throw new Error(`MOE Marker page ${pageNumber} unexpectedly has a separate content page.`);
    }
  }
  assertEqual(render.previewPages?.length ?? 0, EXPECTED.publishedPages, "published preview page count");

  const emptyQuestions = questions.filter((question) =>
    clean(question.querySelector("questiontext > text")?.textContent).length < 3,
  );
  if (emptyQuestions.length > 0) {
    throw new Error(`Rendered Moodle XML contains ${emptyQuestions.length} empty questions.`);
  }

  const invalidGapfills = questions
    .filter((question) => question.getAttribute("type") === "gapfill")
    .map((question) => {
      const name = clean(question.querySelector("name > text")?.textContent);
      const questionHtml = question.querySelector("questiontext > text")?.textContent ?? "";
      const visibleText = new JSDOM(`<body>${questionHtml}</body>`).window.document.body.textContent ?? "";
      const slots = Array.from(visibleText.matchAll(/\[([^\[\]]+)\]/gu))
        .map((match) => clean(match[1]));
      const answers = Array.from(
        question.querySelectorAll(":scope > answer[fraction='100'] > text"),
      ).map((answer) => clean(answer.textContent));
      return { answers, name, slots };
    })
    .filter(({ answers, slots }) =>
      answers.length !== slots.length
      || answers.some((answer, index) => answer !== slots[index]),
    );
  if (invalidGapfills.length > 0) {
    throw new Error(
      `Rendered Moodle XML contains invalid gapfill slots: ${JSON.stringify(invalidGapfills)}.`,
    );
  }

  const externalTypes = Array.from(
    moduleXml.matchAll(/data-word-external-activity=["']([^"']+)["']/giu),
  ).map((match) => match[1]);
  assertEqual(
    externalTypes.length,
    EXPECTED.externalActivities,
    "rendered external activity placeholder count",
  );
  if (externalTypes.some((type) => type !== "stickynotes")) {
    throw new Error(`Unexpected external activity types: ${externalTypes.join(", ")}.`);
  }

  const recordingXml = questions
    .filter((question) => /הקלט/u.test(clean(question.textContent)))
    .map((question) => question.outerHTML)
    .join("\n");
  if (!/<responseformat>editorfilepicker<\/responseformat>/u.test(recordingXml)
    || !/<attachments>1<\/attachments>/u.test(recordingXml)) {
    throw new Error("The recording question is not configured for a required file upload.");
  }

  const questionGrades = questions
    .map((question) => ({
      grade: Number(question.querySelector("defaultgrade")?.textContent),
      name: clean(question.querySelector("name > text")?.textContent),
      type: question.getAttribute("type") ?? "unknown",
    }));
  const closedGrades = questionGrades.filter(
    ({ type }) => type !== "description" && type !== "essayautograde",
  );
  const finalOpenGrades = questionGrades.filter(
    ({ name, type }) => type === "essayautograde"
      && new RegExp(`^עמוד\\s+${EXPECTED.publishedPages}\\s+\\|\\s+שאלה`, "u").test(name),
  );
  const invalidGrades = [...closedGrades, ...finalOpenGrades].filter(
    ({ grade }) => !Number.isFinite(grade) || grade <= 0,
  );
  if (invalidGrades.length > 0) {
    throw new Error(
      `At least one graded question has no positive default grade: ${JSON.stringify(invalidGrades)}.`,
    );
  }
  const closedGradeTotal = closedGrades.reduce((total, { grade }) => total + grade, 0);
  const finalOpenGradeTotal = finalOpenGrades.reduce((total, { grade }) => total + grade, 0);
  if (Math.abs(closedGradeTotal - 70) > 0.001 || Math.abs(finalOpenGradeTotal - 30) > 0.001) {
    throw new Error(
      `Unexpected TOSHBA grade allocation: closed=${closedGradeTotal}, finalOpen=${finalOpenGradeTotal}.`,
    );
  }

  const fullHtml = `${moduleXml}\n${splitXml}`;
  if (/<iframe\b[^>]*(?:לינק\s+לסרטון\s+שעוד\s+לא\s+מוכן)/iu.test(fullHtml)) {
    throw new Error("A video placeholder was rendered as an iframe.");
  }
  if (!fullHtml.includes("youtube.com/embed/aynlBUfaHMo")) {
    throw new Error("The real YouTube video was not rendered as an embed.");
  }
  if (!fullHtml.includes("font-family:'Assistant'")) {
    throw new Error("The TOSHBA Assistant typography is missing from the rendered output.");
  }
  if (contentPages.some((page) => !clean(page.contentHtml))) {
    throw new Error("An empty Moodle content page was produced.");
  }

  return {
    contentPageCount: contentPages.length,
    externalActivityCount: externalTypes.length,
    moduleQuestionCount: questions.length,
    previewPageCount: render.previewPages?.length ?? 0,
    questionTypes: questions.reduce((counts, question) => {
      const type = question.getAttribute("type") ?? "unknown";
      counts[type] = (counts[type] ?? 0) + 1;
      return counts;
    }, {}),
  };
}

async function apiPost(pathname, payload, label) {
  const response = await fetch(`${API_BASE}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(900_000),
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed (${response.status}): ${responseText}`);
  }
  return responseText.trim() ? JSON.parse(responseText) : null;
}

function readCookieHeader() {
  if (!fs.existsSync(STORAGE_STATE_PATH)) return "";
  const state = JSON.parse(fs.readFileSync(STORAGE_STATE_PATH, "utf8"));
  const host = new URL(ORIGIN).hostname;
  return (state.cookies ?? [])
    .filter((cookie) => host === String(cookie.domain ?? "").replace(/^\./u, "")
      || host.endsWith(`.${String(cookie.domain ?? "").replace(/^\./u, "")}`))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

function listSectionActivities(documentValue) {
  const section = documentValue.querySelector("#section-1") ?? documentValue;
  return Array.from(section.querySelectorAll("[id^='module-']"))
    .map((node) => {
      const link = node.querySelector("a[href*='/mod/'][href*='/view.php?id=']");
      const href = link?.href ?? "";
      return {
        cmid: node.getAttribute("data-cmid") || node.id.replace(/^module-/u, ""),
        name: clean(
          node.querySelector(".activity-item")?.getAttribute("data-activityname")
            || node.querySelector(".activityname, .instancename")?.textContent,
        ),
        type: href.match(/\/mod\/([^/]+)\/view\.php/iu)?.[1] ?? null,
        url: href || null,
      };
    })
    .filter((item, index, items) =>
      item.cmid && items.findIndex((candidate) => candidate.cmid === item.cmid) === index,
    );
}

async function readCourseActivities(fileName) {
  const context = await request.newContext({
    storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "Accept-Language": "he-IL,he;q=0.9,en;q=0.8" },
  });
  try {
    const response = await context.get(COURSE_URL, {
      failOnStatusCode: false,
      timeout: 120_000,
    });
    const html = await response.text();
    writeText(fileName, html);
    if (!response.ok()) {
      throw new Error(`Could not read the target course (${response.status()}).`);
    }
    if (/name=["']SAMLResponse["']|lgn\.edu\.gov\.il\/nidp\//iu.test(`${response.url()} ${html}`)) {
      throw new Error("The saved Moodle session is not authenticated.");
    }
    return listSectionActivities(new JSDOM(html, { url: response.url() }).window.document);
  } finally {
    await context.dispose();
  }
}

async function main() {
  ensureDir(OUTPUT_DIR);
  ensureDir(NORMALIZED_DIR);
  const report = {
    applyLive: APPLY_LIVE,
    courseUrl: COURSE_URL,
    sourcePath: SOURCE_PATH,
    startedAt: new Date().toISOString(),
    worksheetName: WORKSHEET_NAME,
  };

  if (!fs.existsSync(SOURCE_PATH)) {
    throw new Error(`Source document was not found: ${SOURCE_PATH}`);
  }
  const parsed = await parseLessonDocx(fs.readFileSync(SOURCE_PATH));
  report.source = assertParsedLesson(parsed, "source document");
  writeJson("parsed-source.json", parsed);

  const normalized = await buildNewTemplateDocx(parsed, "ברכות-שיעור-6.docx");
  const normalizedPath = path.join(NORMALIZED_DIR, "ברכות-שיעור-6-תבנית-חדשה.docx");
  fs.writeFileSync(normalizedPath, normalized.buffer);
  const roundTrip = await parseLessonDocx(normalized.buffer);
  report.roundTrip = assertParsedLesson(roundTrip, "new-template round trip");
  report.normalizedPath = normalizedPath;
  writeJson("parsed-roundtrip.json", roundTrip);

  const render = await apiPost(
    "/render/parsed-lesson",
    {
      category: "ברכות/שיעור 6",
      designProfile: "toshba",
      parsedLesson: parsed,
      resolveRemoteUrls: false,
      splitOptions: { includeAreaOne: true, pageStartIndex: 1 },
    },
    "render lesson 6",
  );
  const contentPages = buildContentPages(render.splitXml, render.moduleXml);
  writeJson("render-6.json", render);
  writeJson("content-pages-6.json", contentPages);
  report.render = inspectRenderedArtifacts(render, contentPages);

  if (!APPLY_LIVE) {
    report.status = "dry-run-verified";
    report.finishedAt = new Date().toISOString();
    writeJson("report.json", report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  let beforeActivities = null;
  try {
    beforeActivities = await readCourseActivities("course-before.html");
    writeJson("course-before.json", beforeActivities);
    const duplicate = beforeActivities.find(
      (activity) => activity.type === "moeworksheets"
        && normalize(activity.name) === normalize(WORKSHEET_NAME),
    );
    if (TARGET_WORKSHEET_URL) {
      const targetCmid = new URL(TARGET_WORKSHEET_URL).searchParams.get("id");
      if (!duplicate || String(duplicate.cmid) !== String(targetCmid)) {
        throw new Error(
          `The requested repair target (${targetCmid ?? "missing cmid"}) does not match the live lesson 6 worksheet.`,
        );
      }
    } else if (duplicate) {
      throw new Error(
        `A worksheet named '${WORKSHEET_NAME}' already exists (cmid ${duplicate.cmid}); live creation was stopped.`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/saved Moodle session is not authenticated/u.test(message)) throw error;
    report.preflightWarning = message;
  }

  const cookieHeader = report.preflightWarning ? "" : readCookieHeader();
  const sync = await apiPost(
    "/render/moodle-worksheet/full-sync",
    {
      clearWorksheetQuestionBankCategory: true,
      contentPages,
      cookieHeader: cookieHeader || undefined,
      moduleXml: render.moduleXml,
      normalizePageNumbers: true,
      prepareExternalActivities: true,
      respectPageNumbers: true,
      templateProfile: "toshba",
      worksheetExaminerInstructions: {
        cluster: parsed.meta.cluster,
        description: parsed.meta.description,
        lessonType: parsed.meta.lessonType,
        mishnaReference: parsed.meta.mishnaReference,
        numbering: "6",
        pair: parsed.meta.pair,
        unitName: parsed.meta.unitName,
        workTitle: "ברכות",
      },
      templateWorksheetUrl:
        "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=1843922",
      worksheetName: WORKSHEET_NAME,
      worksheetUrl: TARGET_WORKSHEET_URL || CREATE_URL,
    },
    TARGET_WORKSHEET_URL
      ? "repair and sync lesson 6 worksheet"
      : "create and sync lesson 6 worksheet",
  );
  writeJson("live-sync.json", sync);

  if (!sync.cmid) {
    throw new Error("Moodle did not return a worksheet cmid.");
  }
  if (TARGET_WORKSHEET_URL) {
    const targetCmid = new URL(TARGET_WORKSHEET_URL).searchParams.get("id");
    if (sync.worksheetCreatedFromTemplate || String(sync.cmid) !== String(targetCmid)) {
      throw new Error("Moodle did not update the requested existing worksheet.");
    }
  } else if (!sync.worksheetCreatedFromTemplate || !sync.worksheetCreatedUrl) {
    throw new Error("Moodle did not return a newly created worksheet.");
  }
  assertEqual(sync.finalQuestionCount, EXPECTED.questions, "live worksheet question count");
  assertEqual(sync.finalContentCount, contentPages.length, "live worksheet content count");
  assertEqual(sync.missingQuestionCount, 0, "live missing question count");
  assertEqual(
    sync.createdExternalActivities?.length ?? 0,
    EXPECTED.externalActivities,
    "live external activity count",
  );
  if ((sync.createdExternalActivities ?? []).some((activity) => activity.activityType !== "stickynotes")) {
    throw new Error("A non-sticky-note external activity was created unexpectedly.");
  }

  const worksheetUrl = sync.worksheetCreatedUrl
    || TARGET_WORKSHEET_URL
    || `${ORIGIN}/mod/moeworksheets/view.php?id=${sync.cmid}`;
  const [questionsAfter, contentAfter] = await Promise.all([
    apiPost(
      "/render/moodle-worksheet-questions",
      { cookieHeader: cookieHeader || undefined, worksheetUrl },
      "verify live questions",
    ),
    apiPost(
      "/render/moodle-worksheet-content-pages",
      { cookieHeader: cookieHeader || undefined, worksheetUrl },
      "verify live content pages",
    ),
  ]);
  writeJson("live-questions-after.json", questionsAfter);
  writeJson("live-content-after.json", contentAfter);
  assertEqual(questionsAfter.questionCount, EXPECTED.questions, "post-sync question count");
  assertEqual(contentAfter.contentCount, contentPages.length, "post-sync content count");
  if ((questionsAfter.questions ?? []).some((question) => clean(question.questionText).length < 3)) {
    throw new Error("The live worksheet contains an empty question.");
  }

  const afterActivities = await readCourseActivities("course-after.html");
  writeJson("course-after.json", afterActivities);
  const worksheetMatches = afterActivities.filter(
    (activity) => activity.type === "moeworksheets"
      && normalize(activity.name) === normalize(WORKSHEET_NAME),
  );
  assertEqual(worksheetMatches.length, 1, "target course worksheet occurrence count");
  if (String(worksheetMatches[0].cmid) !== String(sync.cmid)) {
    throw new Error("The worksheet found in the course does not match the created cmid.");
  }

  report.live = {
    cmid: sync.cmid,
    contentCount: contentAfter.contentCount,
    externalActivities: sync.createdExternalActivities,
    questionCount: questionsAfter.questionCount,
    worksheetUrl,
  };
  report.status = "live-verified";
  report.finishedAt = new Date().toISOString();
  writeJson("report.json", report);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
