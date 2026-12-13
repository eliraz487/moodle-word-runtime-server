import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const CMIDS = String(
  process.env.LITERATURE_PRESENTATION_AUDIT_CMIDS
    ?? "1838966,1838967,1838969,1838970,1838972,1838973",
)
  .split(",")
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isInteger(value) && value > 0);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_PATH = path.resolve(
  process.env.LITERATURE_PRESENTATION_AUDIT_OUTPUT
    ?? "output/qa/live/literature-question-presentation-audit.json",
);
const CONCURRENCY = Math.max(
  1,
  Math.min(8, Number.parseInt(process.env.LITERATURE_PRESENTATION_AUDIT_CONCURRENCY ?? "6", 10) || 6),
);

if (!fs.existsSync(STORAGE_STATE_PATH)) {
  throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
}

function worksheetUrl(cmid) {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`;
}

function fieldValue(field) {
  if (!field) return "";
  if (field.tagName === "SELECT") {
    return field.value || field.querySelector("option[selected]")?.value || "";
  }
  return field.value ?? field.getAttribute("value") ?? "";
}

function parseQuestionLinks(html, pageUrl, cmid) {
  const documentValue = new JSDOM(html, { url: pageUrl }).window.document;
  return Array.from(documentValue.querySelectorAll("li.activity[class*='qtype_']"))
    .map((item, order) => {
      const link = item.querySelector("a[href*='/question/bank/editquestion/question.php']");
      const editUrl = link?.href ?? "";
      const parsedUrl = editUrl ? new URL(editUrl) : null;
      const questionId = Number.parseInt(parsedUrl?.searchParams.get("id") ?? "", 10);
      const qtype = Array.from(item.classList).find((value) => value.startsWith("qtype_")) ?? "";
      return {
        cmid,
        editUrl,
        order: order + 1,
        qtype,
        questionId,
        questionName: String(item.querySelector(".questionname")?.textContent ?? "")
          .replace(/\s+/gu, " ")
          .trim(),
      };
    })
    .filter((question) => question.editUrl && Number.isInteger(question.questionId));
}

function parseQuestionForm(html, pageUrl, question) {
  const documentValue = new JSDOM(html, { url: pageUrl }).window.document;
  const questionTextHtml = fieldValue(
    documentValue.querySelector("textarea[name='questiontext[text]']"),
  );
  const questionDocument = new JSDOM(`<body>${questionTextHtml}</body>`).window.document;
  const iconUrls = Array.from(questionDocument.querySelectorAll("img[src]"))
    .map((image) => image.getAttribute("src") ?? "")
    .filter((url) => /lomdot\.education\.gov\.il\/sulamot\/tenlamilim\//iu.test(url));
  const checked = (name) => Array.from(
    documentValue.querySelectorAll(`[name='${name}']`),
  ).some((field) => field.checked === true);

  return {
    ...question,
    answerdisplay: fieldValue(documentValue.querySelector("[name='answerdisplay']")),
    fixedgapsize: checked("fixedgapsize"),
    iconUrls,
    optionsaftertext: checked("optionsaftertext"),
    responseformat: fieldValue(documentValue.querySelector("[name='responseformat']")),
    singleuse: checked("singleuse"),
  };
}

async function mapConcurrent(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker()),
  );
  return results;
}

const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
let forms = [];
try {
  const questions = [];
  for (const cmid of CMIDS) {
    const response = await context.get(worksheetUrl(cmid), {
      failOnStatusCode: false,
      timeout: 120_000,
    });
    const html = await response.text();
    if (!response.ok() || new URL(response.url()).hostname !== new URL(ORIGIN).hostname) {
      throw new Error(`Could not load worksheet ${cmid}: ${response.status()} ${response.url()}`);
    }
    questions.push(...parseQuestionLinks(html, response.url(), cmid));
  }

  forms = await mapConcurrent(questions, CONCURRENCY, async (question) => {
    const response = await context.get(question.editUrl, {
      failOnStatusCode: false,
      timeout: 120_000,
    });
    const html = await response.text();
    if (!response.ok() || new URL(response.url()).hostname !== new URL(ORIGIN).hostname) {
      throw new Error(`Could not load question ${question.questionId}: ${response.status()} ${response.url()}`);
    }
    return parseQuestionForm(html, response.url(), question);
  });
} finally {
  await context.dispose();
}

const issues = forms.flatMap((question) => {
  const questionIssues = [];
  const expectedChoiceIcon = /\(סקר\)/u.test(question.questionName)
    ? "/survey.png"
    : "/questionmark.png";
  if (
    question.qtype === "qtype_multichoice"
    && !question.iconUrls.some((url) => url.endsWith(expectedChoiceIcon))
  ) {
    questionIssues.push("multichoice-icon");
  }
  if (
    question.qtype === "qtype_essayautograde"
    && question.responseformat !== "plain"
  ) {
    questionIssues.push("essay-responseformat");
  }
  if (
    question.qtype === "qtype_gapfill"
    && (
      question.answerdisplay !== "dragdrop"
      || !question.fixedgapsize
      || !question.optionsaftertext
      || !question.singleuse
    )
  ) {
    questionIssues.push("gapfill-settings");
  }
  return questionIssues.map((issue) => ({
    cmid: question.cmid,
    issue,
    questionId: question.questionId,
    questionName: question.questionName,
  }));
});

const report = {
  cmids: CMIDS,
  counts: {
    gapfill: forms.filter((question) => question.qtype === "qtype_gapfill").length,
    issues: issues.length,
    multichoice: forms.filter((question) => question.qtype === "qtype_multichoice").length,
    open: forms.filter((question) => question.qtype === "qtype_essayautograde").length,
    questions: forms.length,
  },
  generatedAt: new Date().toISOString(),
  issues,
  questions: forms,
};

fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report, null, 2));
console.log(`Report written to ${OUTPUT_PATH}`);
