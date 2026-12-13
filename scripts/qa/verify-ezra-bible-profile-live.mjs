import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const ORIGIN = "https://artzi.lms.education.gov.il";
const renderDir = path.resolve(
  process.env.EZRA_BIBLE_RENDER_DIR
    ?? "output/qa/live/ezra-bible-profile-dry-run-20260714",
);
const outputDir = path.resolve(
  process.env.EZRA_BIBLE_LIVE_OUTPUT_DIR
    ?? "output/qa/live/ezra-bible-profile-live-20260714",
);
const baselinePath = path.resolve(
  process.env.EZRA_BIBLE_BASELINE_PATH
    ?? path.join(outputDir, "pre-update-snapshot.json"),
);
const storageStatePath = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const cmids = [1838913, 1838914, 1838916, 1838918, 1838919, 1838920, 1838921, 1838922];
const expectedQuestionCounts = [22, 23, 20, 12, 19, 19, 23, 19];
const expectedContentCounts = [6, 11, 8, 5, 6, 9, 10, 9];

function normalizeText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function canonicalizeHtml(value) {
  const document = new JSDOM(`<body>${String(value ?? "")}</body>`).window.document;
  return document.body.innerHTML.replace(/\s+/gu, " ").trim();
}

function parsePageNumber(value) {
  const match = String(value ?? "").match(/(\d+)/u);
  return match ? Number.parseInt(match[1], 10) : null;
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

function moduleQuestionNames(moduleXml) {
  const document = new JSDOM(moduleXml, { contentType: "text/xml" }).window.document;
  return Array.from(document.querySelectorAll("question"))
    .filter((question) => question.getAttribute("type") !== "category")
    .map((question) => normalizeText(question.querySelector("name > text")?.textContent));
}

async function getHtmlDocument(context, url, label) {
  const response = await context.get(url, { failOnStatusCode: false });
  const body = await response.text();
  const finalUrl = response.url();
  if (
    !response.ok()
    || new URL(finalUrl).hostname !== new URL(ORIGIN).hostname
    || finalUrl.includes("my.edu.gov.il")
  ) {
    throw new Error(`${label} failed (${response.status()}) at ${finalUrl}`);
  }
  return { body, document: new JSDOM(body).window.document, url: finalUrl };
}

async function loadConnections(context, cmid, maxPageNumber) {
  const entries = await Promise.all(
    Array.from({ length: maxPageNumber }, async (_value, index) => {
      const pageNumber = index + 1;
      const page = await getHtmlDocument(
        context,
        `${ORIGIN}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${pageNumber}`,
        `content connection cmid=${cmid} page=${pageNumber}`,
      );
      const select = page.document.querySelector("select[name='contents']");
      if (!select) {
        return [String(pageNumber), 0];
      }
      const selected = select.querySelector("option[selected]")
        ?? select.querySelector(`option[value='${select.value}']`);
      return [String(pageNumber), Number(selected?.getAttribute("value") ?? select.value ?? 0)];
    }),
  );
  return Object.fromEntries(entries);
}

async function loadQuestionCategory(context, cmid) {
  const worksheetPage = await getHtmlDocument(context, worksheetUrl(cmid), `worksheet ${cmid}`);
  const categoryId = worksheetPage.document
    .querySelector(".addnewquestion input[name='category']")
    ?.getAttribute("value")
    ?.trim();
  if (!categoryId) {
    throw new Error(`Could not resolve worksheet question category for cmid=${cmid}`);
  }

  const managePage = await getHtmlDocument(
    context,
    `${ORIGIN}/question/bank/managecategories/category.php?cmid=${cmid}`,
    `question category metadata ${cmid}`,
  );
  const categoryNode = managePage.document.querySelector(`#category-${categoryId}`);
  const contextId = categoryNode?.getAttribute("data-contextid")?.trim();
  if (!contextId) {
    throw new Error(`Could not resolve question category context for cmid=${cmid}`);
  }

  const categoryValue = `${categoryId},${contextId}`;
  const bankPage = await getHtmlDocument(
    context,
    `${ORIGIN}/question/edit.php?cmid=${cmid}&cat=${encodeURIComponent(categoryValue)}&qperpage=1000`,
    `question bank ${cmid}`,
  );
  const questionIds = Array.from(
    bankPage.document.querySelectorAll("input[type='checkbox'][name^='q']"),
  )
    .map((input) => input.getAttribute("name")?.match(/^q(\d+)$/u)?.[1])
    .filter(Boolean)
    .map(Number)
    .sort((left, right) => left - right);

  return {
    categoryId,
    categoryName: categoryNode?.getAttribute("data-categoryname")?.trim() ?? "",
    categoryValue,
    questionIds,
  };
}

async function inspectMatchingQuestion(context, cmid, question) {
  const questionId = Number(question.questionId);
  if (!Number.isInteger(questionId) || questionId <= 0) {
    return { name: question.questionName, ok: false, reason: "missing-question-id" };
  }
  const page = await getHtmlDocument(
    context,
    `${ORIGIN}/question/bank/editquestion/question.php?cmid=${cmid}&id=${questionId}&returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${cmid}`)}`,
    `matching question ${questionId}`,
  );
  const questionHtml = page.document
    .querySelector("textarea[name='questiontext[text]']")
    ?.value ?? "";
  const questionText = normalizeText(new JSDOM(questionHtml).window.document.body.textContent);
  const subquestions = Array.from(
    page.document.querySelectorAll("textarea[name^='subquestions'][name$='[text]']"),
  ).map((node) => node.value ?? "");
  const subanswers = Array.from(
    page.document.querySelectorAll("input[name^='subanswers']"),
  ).map((node) => node.value ?? "");
  const checks = {
    hasBibleShell: questionHtml.includes("word-bible-question"),
    hasInstruction: questionText.includes("משימה") && /\d+\./u.test(questionText),
    hasPairs: subquestions.length >= 2 && subanswers.length === subquestions.length,
    noLiteratureFont: ![questionHtml, ...subquestions].some((html) => /Assistant/iu.test(html)),
  };
  return {
    checks,
    name: question.questionName,
    ok: Object.values(checks).every(Boolean),
    pairCount: subquestions.length,
    questionId,
  };
}

async function mapWithConcurrency(values, concurrency, mapper) {
  const results = new Array(values.length);
  let cursor = 0;
  async function worker() {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(values[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker));
  return results;
}

async function main() {
  if (!fs.existsSync(baselinePath)) {
    throw new Error(`Missing baseline snapshot: ${baselinePath}`);
  }
  if (!fs.existsSync(storageStatePath)) {
    throw new Error(`Missing Moodle storage state: ${storageStatePath}`);
  }
  fs.mkdirSync(outputDir, { recursive: true });
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const baselineByCmid = new Map(baseline.worksheets.map((worksheet) => [worksheet.cmid, worksheet]));
  const context = await request.newContext({ storageState: storageStatePath });
  const verification = [];

  try {
    for (let index = 0; index < cmids.length; index += 1) {
      const cmid = cmids[index];
      console.log(`verify ${index + 1}/${cmids.length}: cmid=${cmid}`);
      const baselineWorksheet = baselineByCmid.get(cmid);
      if (!baselineWorksheet) {
        throw new Error(`Missing baseline worksheet for cmid=${cmid}`);
      }
      const render = JSON.parse(
        fs.readFileSync(path.join(renderDir, `render-${index + 1}.json`), "utf8"),
      );
      const generatedContent = JSON.parse(
        fs.readFileSync(path.join(renderDir, `content-pages-${index + 1}.json`), "utf8"),
      );
      const [questions, content, category] = await Promise.all([
        apiPost(
          "/render/moodle-worksheet-questions",
          { worksheetUrl: worksheetUrl(cmid) },
          `list questions ${cmid}`,
        ),
        apiPost(
          "/render/moodle-worksheet-content-pages",
          { worksheetUrl: worksheetUrl(cmid) },
          `list content ${cmid}`,
        ),
        loadQuestionCategory(context, cmid),
      ]);
      const maxPageNumber = Math.max(
        1,
        ...baselineWorksheet.questions.questions.map(
          (question) => parsePageNumber(question.pageLabel) ?? 1,
        ),
      );
      const connections = await loadConnections(context, cmid, maxPageNumber);
      const liveQuestionIds = questions.questions
        .map((question) => Number(question.questionId))
        .filter((questionId) => Number.isInteger(questionId) && questionId > 0)
        .sort((left, right) => left - right);
      const matchingQuestions = questions.questions.filter((question) =>
        /match|התאמה/iu.test(`${question.questionType ?? ""} ${question.questionName ?? ""}`),
      );
      const matchingInspection = await mapWithConcurrency(
        matchingQuestions,
        4,
        (question) => inspectMatchingQuestion(context, cmid, question),
      );
      const checks = {
        categoryContainsOnlyWorksheetQuestions:
          JSON.stringify(category.questionIds) === JSON.stringify(liveQuestionIds),
        categoryQuestionCountExact: category.questionIds.length === expectedQuestionCounts[index],
        connectionsExact:
          JSON.stringify(connections) === JSON.stringify(baselineWorksheet.connections),
        contentCountExact: content.contentCount === expectedContentCounts[index],
        contentHtmlExact: content.contentPages.every(
          (page, contentIndex) =>
            canonicalizeHtml(page.contentHtml)
            === canonicalizeHtml(generatedContent[contentIndex]?.contentHtml),
        ),
        contentIdsExact:
          JSON.stringify(content.contentPages.map((page) => page.contentId))
          === JSON.stringify(
            baselineWorksheet.content.contentPages.map((page) => page.contentId),
          ),
        contentNamesExact:
          JSON.stringify(content.contentPages.map((page) => page.contentName))
          === JSON.stringify(generatedContent.map((page) => page.contentName)),
        contentUsesBibleProfile: content.contentPages.every(
          (page) => /word-bible-/u.test(page.contentHtml) && !/Assistant/iu.test(page.contentHtml),
        ),
        matchingQuestionsValid: matchingInspection.every((question) => question.ok),
        questionCountExact: questions.questionCount === expectedQuestionCounts[index],
        questionNamesExact:
          JSON.stringify(questions.questions.map((question) => normalizeText(question.questionName)))
          === JSON.stringify(moduleQuestionNames(render.moduleXml)),
        questionPagesExact:
          JSON.stringify(questions.questions.map((question) => question.pageLabel))
          === JSON.stringify(
            baselineWorksheet.questions.questions.map((question) => question.pageLabel),
          ),
        questionPromptsUseBibleProfile: questions.questions.every(
          (question) => question.questionText.includes("משימה") && /\d+\./u.test(question.questionText),
        ),
      };
      verification.push({
        category,
        checks,
        cmid,
        contentCount: content.contentCount,
        matchingInspection,
        ok: Object.values(checks).every(Boolean),
        questionCount: questions.questionCount,
      });
    }
  } finally {
    await context.dispose();
  }

  const result = {
    allPassed: verification.every((worksheet) => worksheet.ok),
    totals: {
      contentPages: verification.reduce((sum, worksheet) => sum + worksheet.contentCount, 0),
      matchingQuestions: verification.reduce(
        (sum, worksheet) => sum + worksheet.matchingInspection.length,
        0,
      ),
      questions: verification.reduce((sum, worksheet) => sum + worksheet.questionCount, 0),
      worksheets: verification.length,
    },
    verification,
    verifiedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(outputDir, "final-comprehensive-verification.json"),
    `${JSON.stringify(result, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(result, null, 2));
  if (!result.allPassed) {
    process.exitCode = 1;
  }
}

await main();
