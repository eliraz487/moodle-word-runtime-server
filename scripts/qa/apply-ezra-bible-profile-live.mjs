import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const ORIGIN = "https://artzi.lms.education.gov.il";
const applyChanges = String(process.env.EZRA_BIBLE_APPLY ?? "false").toLowerCase() === "true";
const renderDir = path.resolve(
  process.env.EZRA_BIBLE_RENDER_DIR
    ?? "output/qa/live/ezra-bible-profile-dry-run-20260714",
);
const outputDir = path.resolve(
  process.env.EZRA_BIBLE_LIVE_OUTPUT_DIR
    ?? "output/qa/live/ezra-bible-profile-live-20260714",
);
const storageStatePath = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const defaultCmids = [1838913, 1838914, 1838916, 1838918, 1838919, 1838920, 1838921, 1838922];
const configuredCmids = String(process.env.EZRA_BIBLE_CMIDS ?? "")
  .split(",")
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isInteger(value) && value > 0);
const cmids = configuredCmids.length > 0 ? configuredCmids : defaultCmids;
const expectedQuestionCounts = [22, 23, 20, 12, 19, 19, 23, 19];
const expectedContentCounts = [6, 11, 8, 5, 6, 9, 10, 9];
if (cmids.length !== expectedQuestionCounts.length) {
  throw new Error(`Expected ${expectedQuestionCounts.length} Ezra worksheet cmids, got ${cmids.length}`);
}
const onlyIndexes = new Set(
  String(process.env.EZRA_BIBLE_ONLY_INDEXES ?? "")
    .split(",")
    .map((value) => Number.parseInt(value.trim(), 10))
    .filter((value) => Number.isInteger(value) && value >= 1 && value <= cmids.length),
);
const selectedIndexes = cmids
  .map((_cmid, index) => index)
  .filter((index) => onlyIndexes.size === 0 || onlyIndexes.has(index + 1));

function writeJson(fileName, payload) {
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, fileName), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function normalizeText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function canonicalizeContentHtml(value) {
  const document = new JSDOM(`<body>${String(value ?? "")}</body>`).window.document;
  return document.body.innerHTML.replace(/\s+/gu, " ").trim();
}

function worksheetUrl(cmid) {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`;
}

async function apiPost(pathname, payload, label) {
  const response = await fetch(`${API_BASE}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(900_000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed (${response.status}): ${body}`);
  }
  return body.trim() ? JSON.parse(body) : null;
}

function parsePageNumber(value) {
  const match = String(value ?? "").match(/(\d+)/u);
  return match ? Number.parseInt(match[1], 10) : null;
}

function moduleQuestionNames(moduleXml) {
  const document = new JSDOM(moduleXml, { contentType: "text/xml" }).window.document;
  return Array.from(document.querySelectorAll("question"))
    .filter((question) => question.getAttribute("type") !== "category")
    .map((question) => normalizeText(question.querySelector("name > text")?.textContent));
}

function questionIdentityName(value) {
  return normalizeText(value).replace(/\s+\([^()]+\)\s*$/u, "").trim();
}

function assertExactArray(actual, expected, label) {
  if (actual.length !== expected.length) {
    throw new Error(`${label} length mismatch: expected ${expected.length}, got ${actual.length}`);
  }
  actual.forEach((value, index) => {
    if (value !== expected[index]) {
      throw new Error(`${label} mismatch at ${index + 1}: expected "${expected[index]}", got "${value}"`);
    }
  });
}

async function loadConnections(context, cmid, maxPageNumber) {
  const connections = {};
  for (let pageNumber = 1; pageNumber <= maxPageNumber; pageNumber += 1) {
    const url = `${ORIGIN}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${pageNumber}`;
    const response = await context.get(url, { failOnStatusCode: false });
    const body = await response.text();
    const finalHostname = new URL(response.url()).hostname;
    if (
      !response.ok()
      || finalHostname !== new URL(ORIGIN).hostname
      || response.url().includes("my.edu.gov.il")
    ) {
      throw new Error(`Could not read content connection for cmid=${cmid}, page=${pageNumber}`);
    }
    const document = new JSDOM(body).window.document;
    const select = document.querySelector("select[name='contents']");
    if (!select) {
      continue;
    }
    const selected = select.querySelector("option[selected]") ?? select.querySelector(`option[value='${select.value}']`);
    connections[String(pageNumber)] = Number(selected?.getAttribute("value") ?? select.value ?? 0);
  }
  return connections;
}

async function main() {
  if (!fs.existsSync(storageStatePath)) {
    throw new Error(`Missing Moodle storage state: ${storageStatePath}`);
  }
  fs.mkdirSync(outputDir, { recursive: true });
  const moodleContext = await request.newContext({ storageState: storageStatePath });
  const snapshots = [];

  try {
    for (const index of selectedIndexes) {
      const cmid = cmids[index];
      const url = worksheetUrl(cmid);
      console.log(`snapshot ${index + 1}/${cmids.length}: cmid=${cmid}`);
      const [questions, content] = await Promise.all([
        apiPost("/render/moodle-worksheet-questions", { worksheetUrl: url }, `list questions ${cmid}`),
        apiPost("/render/moodle-worksheet-content-pages", { worksheetUrl: url }, `list content ${cmid}`),
      ]);
      const maxPageNumber = Math.max(
        1,
        ...questions.questions.map((question) => parsePageNumber(question.pageLabel) ?? 1),
      );
      const connections = await loadConnections(moodleContext, cmid, maxPageNumber);
      const render = JSON.parse(fs.readFileSync(path.join(renderDir, `render-${index + 1}.json`), "utf8"));
      const generatedQuestionNames = moduleQuestionNames(render.moduleXml);
      const nextContentPages = JSON.parse(
        fs.readFileSync(path.join(renderDir, `content-pages-${index + 1}.json`), "utf8"),
      );

      if (questions.questionCount !== expectedQuestionCounts[index]) {
        throw new Error(`cmid=${cmid} question count changed before update`);
      }
      if (content.contentCount !== expectedContentCounts[index]) {
        throw new Error(`cmid=${cmid} content count changed before update`);
      }
      if (nextContentPages.length !== content.contentPages.length) {
        throw new Error(`cmid=${cmid} generated content count does not match live content count`);
      }
      assertExactArray(
        generatedQuestionNames.map(questionIdentityName),
        questions.questions.map((question) => questionIdentityName(question.questionName)),
        `cmid=${cmid} question identity`,
      );
      assertExactArray(
        nextContentPages.map((page) => normalizeText(page.contentName)),
        content.contentPages.map((page) => normalizeText(page.contentName)),
        `cmid=${cmid} content identity`,
      );

      snapshots.push({
        cmid,
        connections,
        content,
        generatedQuestionNames,
        maxPageNumber,
        nextContentPages,
        questions,
        render,
      });
    }
    writeJson(onlyIndexes.size > 0 ? "pre-update-resume-snapshot.json" : "pre-update-snapshot.json", {
      capturedAt: new Date().toISOString(),
      worksheets: snapshots.map(({ render, nextContentPages, ...snapshot }) => snapshot),
    });

    if (!applyChanges) {
      console.log("Preflight passed. Set EZRA_BIBLE_APPLY=true to update Moodle.");
      return;
    }

    const results = [];
    for (let selectedIndex = 0; selectedIndex < snapshots.length; selectedIndex += 1) {
      const snapshot = snapshots[selectedIndex];
      const index = cmids.indexOf(snapshot.cmid);
      const url = worksheetUrl(snapshot.cmid);
      console.log(`update ${selectedIndex + 1}/${snapshots.length}: cmid=${snapshot.cmid}`);
      writeJson("update-progress.json", {
        updatedAt: new Date().toISOString(),
        current: { cmid: snapshot.cmid, stage: "content-update-started" },
        results,
      });
      const contentPayload = snapshot.content.contentPages.map((currentPage, contentIndex) => ({
        contentId: currentPage.contentId,
        contentName: currentPage.contentName,
        contentType: currentPage.contentType ?? undefined,
        contentHtml: snapshot.nextContentPages[contentIndex].contentHtml,
      }));
      const contentUpdate = await apiPost(
        "/render/moodle-worksheet-content-pages/update-batch",
        { worksheetUrl: url, contentPages: contentPayload },
        `update content ${snapshot.cmid}`,
      );
      writeJson("update-progress.json", {
        updatedAt: new Date().toISOString(),
        current: { cmid: snapshot.cmid, stage: "content-update-completed" },
        results,
      });
      const questionPageNumbers = Object.fromEntries(
        snapshot.generatedQuestionNames.map((questionName, questionIndex) => {
          const question = snapshot.questions.questions[questionIndex];
          const pageNumber = parsePageNumber(question.pageLabel);
          if (!pageNumber) {
            throw new Error(`Missing page number for question ${questionName}`);
          }
          return [questionName, pageNumber];
        }),
      );
      const questionUpdate = await apiPost(
        "/render/moodle-sync-questions",
        {
          editUrl: url,
          moduleXml: snapshot.render.moduleXml,
          clearExisting: true,
          clearWorksheetQuestionBankCategory: true,
          questionPageNumbers,
          relaxedMatching: false,
          respectPageNumbers: true,
        },
        `update questions ${snapshot.cmid}`,
      );
      results.push({ cmid: snapshot.cmid, contentUpdate, questionUpdate });
      writeJson("update-progress.json", {
        updatedAt: new Date().toISOString(),
        current: { cmid: snapshot.cmid, stage: "completed" },
        results,
      });
    }

    const verification = [];
    for (let selectedIndex = 0; selectedIndex < snapshots.length; selectedIndex += 1) {
      const snapshot = snapshots[selectedIndex];
      const index = cmids.indexOf(snapshot.cmid);
      const url = worksheetUrl(snapshot.cmid);
      console.log(`verify ${selectedIndex + 1}/${snapshots.length}: cmid=${snapshot.cmid}`);
      const [questions, content] = await Promise.all([
        apiPost("/render/moodle-worksheet-questions", { worksheetUrl: url }, `verify questions ${snapshot.cmid}`),
        apiPost("/render/moodle-worksheet-content-pages", { worksheetUrl: url }, `verify content ${snapshot.cmid}`),
      ]);
      const connections = await loadConnections(moodleContext, snapshot.cmid, snapshot.maxPageNumber);
      const questionNamesExact = JSON.stringify(questions.questions.map((item) => item.questionName))
        === JSON.stringify(snapshot.generatedQuestionNames);
      const questionPagesExact = JSON.stringify(questions.questions.map((item) => item.pageLabel))
        === JSON.stringify(snapshot.questions.questions.map((item) => item.pageLabel));
      const contentIdsExact = JSON.stringify(content.contentPages.map((item) => item.contentId))
        === JSON.stringify(snapshot.content.contentPages.map((item) => item.contentId));
      const contentNamesExact = JSON.stringify(content.contentPages.map((item) => item.contentName))
        === JSON.stringify(snapshot.content.contentPages.map((item) => item.contentName));
      const contentHtmlExact = content.contentPages.every(
        (page, contentIndex) =>
          canonicalizeContentHtml(page.contentHtml)
          === canonicalizeContentHtml(snapshot.nextContentPages[contentIndex].contentHtml),
      );
      const connectionsExact = JSON.stringify(connections) === JSON.stringify(snapshot.connections);
      const checks = {
        connectionsExact,
        contentHtmlExact,
        contentIdsExact,
        contentNamesExact,
        contentCountExact: content.contentCount === expectedContentCounts[index],
        questionCountExact: questions.questionCount === expectedQuestionCounts[index],
        questionNamesExact,
        questionPagesExact,
      };
      verification.push({
        cmid: snapshot.cmid,
        checks,
        ok: Object.values(checks).every(Boolean),
      });
    }

    const finalResult = {
      verifiedAt: new Date().toISOString(),
      totals: {
        contentPages: verification.reduce(
          (sum, item) => sum + expectedContentCounts[cmids.indexOf(item.cmid)],
          0,
        ),
        questions: verification.reduce(
          (sum, item) => sum + expectedQuestionCounts[cmids.indexOf(item.cmid)],
          0,
        ),
        worksheets: verification.length,
      },
      allPassed: verification.every((item) => item.ok),
      verification,
    };
    writeJson("final-verification.json", finalResult);
    console.log(JSON.stringify(finalResult, null, 2));
    if (!finalResult.allPassed) {
      process.exitCode = 1;
    }
  } finally {
    await moodleContext.dispose();
  }
}

await main();
