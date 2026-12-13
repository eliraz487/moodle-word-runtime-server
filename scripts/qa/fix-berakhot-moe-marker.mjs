import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const APPLY_LIVE = String(process.env.BERAKHOT_MARKER_APPLY_LIVE ?? "false").toLowerCase() === "true";
const OUTPUT_DIR = path.resolve(
  process.env.BERAKHOT_MARKER_OUTPUT_DIR
    ?? `output/qa/live/berakhot-moe-marker-2026-09-02/${APPLY_LIVE ? "live" : "dry-run"}`,
);
const ORIGIN = "https://artzi.lms.education.gov.il";

const LESSONS = [
  {
    number: 1,
    cmid: 1843923,
    expectedMarkers: 1,
    correctedPath: "output/qa/live/berakhot-lessons-1-3-corrections-2026-08-31/dry-run/corrected-lesson-1.json",
  },
  {
    number: 2,
    cmid: 1843919,
    expectedMarkers: 1,
    correctedPath: "output/qa/live/berakhot-lessons-1-3-corrections-2026-08-31/dry-run/corrected-lesson-2.json",
  },
  {
    number: 3,
    cmid: 1843920,
    expectedMarkers: 1,
    correctedPath: "output/qa/live/berakhot-lessons-1-3-corrections-2026-08-31/dry-run/corrected-lesson-3.json",
  },
  {
    number: 4,
    cmid: 1843921,
    expectedMarkers: 2,
    correctedPath: "output/qa/live/berakhot-lessons-4-5-corrections-2026-09-02/dry-run/corrected-lesson-4.json",
  },
  {
    number: 5,
    cmid: 1843922,
    expectedMarkers: 1,
    correctedPath: "output/qa/live/berakhot-lessons-4-5-corrections-2026-09-02/dry-run/corrected-lesson-5.json",
  },
  {
    number: 6,
    cmid: 1844144,
    expectedMarkers: 2,
    correctedPath: "output/qa/live/berakhot-lesson-6-2026-09-02/live-repair/parsed-source.json",
  },
];

function ensureDir(directory) {
  fs.mkdirSync(directory, { recursive: true });
}

function writeJson(fileName, value) {
  ensureDir(OUTPUT_DIR);
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function clean(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function normalizeText(value) {
  return clean(value)
    .normalize("NFKD")
    .replace(/[\u0591-\u05c7]/gu, "")
    .replace(/["'׳״.,:;!?؟()\[\]{}\-–—]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function stripHtml(value) {
  return clean(new JSDOM(`<body>${String(value ?? "")}</body>`).window.document.body.textContent);
}

async function apiPost(route, payload, label) {
  const response = await fetch(`${API_BASE}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(900_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed (${response.status}): ${text}`);
  }
  return text.trim() ? JSON.parse(text) : null;
}

function isQamdtWordSelect(question) {
  return question?.questionType === "סימון מילים"
    && /(?:כאמד|קמד)\s*["״׳']?\s*ט/u.test(question.questionText ?? "");
}

function migrateLesson(source, expectedMarkers) {
  const lesson = structuredClone(source);
  const markers = [];
  for (const page of lesson.pages) {
    for (const question of page.questions) {
      if (question.questionType !== "MOE Marker" && !isQamdtWordSelect(question)) continue;
      question.questionType = "MOE Marker";
      markers.push({
        sourcePageNumber: page.pageNumber,
        sourceQuestionNumber: question.questionNumber,
        text: question.questionText,
      });
    }
  }
  if (markers.length !== expectedMarkers) {
    throw new Error(`Expected ${expectedMarkers} QAMDT markers, found ${markers.length}.`);
  }
  return { lesson, markers };
}

function parseSplitScreenXml(xml) {
  if (!String(xml ?? "").trim()) return [];
  const documentValue = new JSDOM(xml, { contentType: "text/xml" }).window.document;
  if (documentValue.querySelector("parsererror")) throw new Error("Invalid split-screen XML.");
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
      : allowed.find((candidate) => candidate >= page.pageNumber) ?? allowed.at(-1) ?? page.pageNumber;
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

function inspectModule(moduleXml, sourceMarkers) {
  const documentValue = new JSDOM(moduleXml, { contentType: "text/xml" }).window.document;
  if (documentValue.querySelector("parsererror")) throw new Error("Invalid Moodle module XML.");
  const questions = Array.from(documentValue.querySelectorAll("quiz > question"))
    .filter((node) => node.getAttribute("type") !== "category")
    .map((node) => {
      const name = clean(node.querySelector("name > text")?.textContent);
      return {
        type: node.getAttribute("type") ?? "",
        name,
        pageNumber: Number(name.match(/עמוד\s+(\d+)/u)?.[1]),
        questionText: node.querySelector("questiontext > text")?.textContent ?? "",
      };
    });
  const markers = questions.filter((question) => question.type === "moemarker");
  const pageCounts = new Map();
  for (const question of questions) {
    pageCounts.set(question.pageNumber, (pageCounts.get(question.pageNumber) ?? 0) + 1);
  }
  for (const marker of markers) {
    if (pageCounts.get(marker.pageNumber) !== 1) {
      throw new Error(`MOE Marker is not isolated on page ${marker.pageNumber}.`);
    }
    const markerDocument = new JSDOM(`<body>${marker.questionText}</body>`).window.document;
    const instructionText = clean(
      markerDocument.querySelector(".word-moemarker-instruction")?.textContent,
    );
    const sourceText = clean(
      markerDocument.querySelector(".word-moemarker-source")?.textContent,
    );
    if (!instructionText || !sourceText) {
      throw new Error(
        `MOE Marker on page ${marker.pageNumber} does not separate instruction and source content.`,
      );
    }
    if (/^(?:תוכן|מקור)\s*:/u.test(sourceText)) {
      throw new Error(`MOE Marker on page ${marker.pageNumber} exposes its source boundary label.`);
    }
  }
  for (const sourceMarker of sourceMarkers) {
    const expectedEnd = normalizeText(sourceMarker.text).slice(-90);
    const rendered = markers.some((marker) => normalizeText(stripHtml(marker.questionText)).includes(expectedEnd));
    if (!rendered) {
      throw new Error(
        `MOE Marker from source page ${sourceMarker.sourcePageNumber} lost its question content.`,
      );
    }
  }
  return {
    questionCount: questions.length,
    markerCount: markers.length,
    markerPageNumbers: markers.map((marker) => marker.pageNumber),
    pageCounts: Object.fromEntries([...pageCounts.entries()].sort(([left], [right]) => left - right)),
  };
}

function preserveLiveContent(generatedContentPages, liveContentPages) {
  const current = [...liveContentPages].sort((left, right) => left.order - right.order);
  if (current.length !== generatedContentPages.length) {
    throw new Error(
      `Content count changed: live=${current.length}, generated=${generatedContentPages.length}.`,
    );
  }
  return generatedContentPages.map((generated, index) => ({
    ...generated,
    contentHtml: current[index].contentHtml,
  }));
}

function assertLiveResult({ definition, module, sync, questionsAfter, contentAfter, contentBefore }) {
  if (questionsAfter.questionCount !== module.questionCount) {
    throw new Error(
      `Lesson ${definition.number}: expected ${module.questionCount} live questions, found ${questionsAfter.questionCount}.`,
    );
  }
  const liveMarkers = questionsAfter.questions.filter(
    (question) => question.questionType === "qtype_moemarker",
  );
  if (liveMarkers.length !== definition.expectedMarkers) {
    throw new Error(
      `Lesson ${definition.number}: expected ${definition.expectedMarkers} live MOE Markers, found ${liveMarkers.length}.`,
    );
  }
  if (questionsAfter.questions.some((question) => question.questionType === "qtype_wordselect")) {
    throw new Error(`Lesson ${definition.number}: a legacy wordselect question remains.`);
  }
  for (const pageNumber of module.markerPageNumbers) {
    const pageLabel = `עמוד ${pageNumber}`;
    const pageQuestions = questionsAfter.questions.filter((question) => question.pageLabel === pageLabel);
    if (pageQuestions.length !== 1 || pageQuestions[0].questionType !== "qtype_moemarker") {
      throw new Error(`Lesson ${definition.number}: marker page ${pageNumber} is not isolated.`);
    }
    if (contentAfter.contentPages.some((content) => clean(content.contentName) === pageLabel)) {
      throw new Error(`Lesson ${definition.number}: marker page ${pageNumber} still has a content page.`);
    }
  }
  if (contentAfter.contentCount !== contentBefore.contentCount) {
    throw new Error(`Lesson ${definition.number}: live content count changed.`);
  }
  const beforeTexts = [...contentBefore.contentPages]
    .sort((left, right) => left.order - right.order)
    .map((content) => normalizeText(stripHtml(content.contentHtml)));
  const afterTexts = [...contentAfter.contentPages]
    .sort((left, right) => left.order - right.order)
    .map((content) => normalizeText(stripHtml(content.contentHtml)));
  if (JSON.stringify(beforeTexts) !== JSON.stringify(afterTexts)) {
    throw new Error(`Lesson ${definition.number}: live content text changed during page reassignment.`);
  }
  if ((sync.missingQuestionNames ?? []).length > 0) {
    throw new Error(`Lesson ${definition.number}: questions were missing after sync.`);
  }
}

async function main() {
  ensureDir(OUTPUT_DIR);
  const report = {
    applyLive: APPLY_LIVE,
    startedAt: new Date().toISOString(),
    results: [],
  };

  for (const definition of LESSONS) {
    const correctedPath = path.resolve(definition.correctedPath);
    const source = JSON.parse(fs.readFileSync(correctedPath, "utf8"));
    const { lesson, markers } = migrateLesson(source, definition.expectedMarkers);
    writeJson(`lesson-${definition.number}-migrated.json`, lesson);

    const render = await apiPost(
      "/render/parsed-lesson",
      {
        category: `ברכות/שיעור ${definition.number}`,
        designProfile: "toshba",
        parsedLesson: lesson,
        resolveRemoteUrls: false,
        splitOptions: { includeAreaOne: true, pageStartIndex: 1 },
      },
      `render lesson ${definition.number}`,
    );
    writeJson(`lesson-${definition.number}-render.json`, render);
    const module = inspectModule(render.moduleXml, markers);
    if (module.markerCount !== definition.expectedMarkers) {
      throw new Error(
        `Lesson ${definition.number}: expected ${definition.expectedMarkers} rendered markers, found ${module.markerCount}.`,
      );
    }
    const generatedContentPages = buildContentPages(render.splitXml, render.moduleXml);
    const worksheetUrl = `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${definition.cmid}`;
    const [questionsBefore, contentBefore] = await Promise.all([
      apiPost(
        "/render/moodle-worksheet-questions",
        { worksheetUrl },
        `read live questions lesson ${definition.number}`,
      ),
      apiPost(
        "/render/moodle-worksheet-content-pages",
        { worksheetUrl },
        `read live content lesson ${definition.number}`,
      ),
    ]);
    writeJson(`lesson-${definition.number}-questions-before.json`, questionsBefore);
    writeJson(`lesson-${definition.number}-content-before.json`, contentBefore);
    if (questionsBefore.questionCount !== module.questionCount) {
      throw new Error(
        `Lesson ${definition.number}: generated question count ${module.questionCount} does not match live ${questionsBefore.questionCount}.`,
      );
    }
    const contentPages = preserveLiveContent(generatedContentPages, contentBefore.contentPages);
    writeJson(`lesson-${definition.number}-content-plan.json`, contentPages);

    const result = {
      lessonNumber: definition.number,
      cmid: definition.cmid,
      status: "dry-run-verified",
      questionCount: module.questionCount,
      contentCount: contentPages.length,
      markerCount: module.markerCount,
      markerPageNumbers: module.markerPageNumbers,
      pageCounts: module.pageCounts,
    };

    if (APPLY_LIVE) {
      const sync = await apiPost(
        "/render/moodle-worksheet/full-sync",
        {
          worksheetUrl,
          clearWorksheetQuestionBankCategory: true,
          moduleXml: render.moduleXml,
          contentPages,
          normalizePageNumbers: false,
          respectPageNumbers: true,
          templateProfile: "toshba",
        },
        `sync live lesson ${definition.number}`,
      );
      writeJson(`lesson-${definition.number}-sync.json`, sync);
      const [questionsAfter, contentAfter] = await Promise.all([
        apiPost(
          "/render/moodle-worksheet-questions",
          { worksheetUrl },
          `verify live questions lesson ${definition.number}`,
        ),
        apiPost(
          "/render/moodle-worksheet-content-pages",
          { worksheetUrl },
          `verify live content lesson ${definition.number}`,
        ),
      ]);
      writeJson(`lesson-${definition.number}-questions-after.json`, questionsAfter);
      writeJson(`lesson-${definition.number}-content-after.json`, contentAfter);
      assertLiveResult({
        definition,
        module,
        sync,
        questionsAfter,
        contentAfter,
        contentBefore,
      });
      result.status = "live-verified";
    }

    report.results.push(result);
    writeJson("report.json", report);
  }

  report.finishedAt = new Date().toISOString();
  writeJson("report.json", report);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
