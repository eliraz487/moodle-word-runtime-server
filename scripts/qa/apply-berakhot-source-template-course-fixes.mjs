import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/u, "");
const APPLY_LIVE = String(process.env.BERAKHOT_SOURCE_FIXES_APPLY ?? "false").toLowerCase() === "true";
const OUTPUT_DIR = path.resolve(
  process.env.BERAKHOT_SOURCE_FIXES_OUTPUT
    ?? `output/qa/live/berakhot-source-template-course-fixes-${new Date().toISOString().slice(0, 10)}`,
);
const ORIGIN = "https://artzi.lms.education.gov.il";

const TARGETS = [
  { cmid: 1843923, lessonNumber: 1 },
  { cmid: 1843921, lessonNumber: 4 },
];

const INTRO_QUOTE = "כל הנהנה מהעולם הזה בלא ברכה, כאילו גוזל לקב\"ה ולכנסת ישראל\"";
const INTRO_ATTRIBUTION = "(תלמוד בבלי, מסכת ברכות ל\"ה ע\"ב).";

function ensureOutputDir() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function writeJson(fileName, value) {
  ensureOutputDir();
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function clean(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

async function apiPost(pathname, payload, label) {
  const response = await fetch(`${API_BASE}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(300_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${label} failed (${response.status}): ${text}`);
  return text.trim() ? JSON.parse(text) : null;
}

function worksheetUrl(cmid) {
  return `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`;
}

function quoteContainer() {
  return `<section class="word-toshba-mishna" dir="rtl" style="direction:rtl;text-align:right;position:relative;background-color:#FFF9E9;border:1px solid #B58900;border-radius:12px;padding:35px 45px;margin:0 auto 40px;max-width:700px;font-family:'Assistant','Segoe UI',Arial,sans-serif;box-shadow:0 8px 20px rgba(0,0,0,0.08);box-sizing:border-box;">
  <span aria-hidden="true" style="color:#B58900;font-size:90px;position:absolute;top:-15px;left:15px;font-family:Georgia,serif;font-weight:700;line-height:1;pointer-events:none;">“</span>
  <div style="font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;color:#2D3436;font-weight:400;"><p>${INTRO_QUOTE}<br>${INTRO_ATTRIBUTION}</p></div>
  <span aria-hidden="true" style="color:#B58900;font-size:90px;position:absolute;bottom:-45px;right:15px;font-family:Georgia,serif;font-weight:700;line-height:1;pointer-events:none;">”</span>
</section>`;
}

function fixLessonOneIntro(html) {
  const documentValue = new JSDOM(`<body>${html}</body>`).window.document;
  const fixedSource = Array.from(documentValue.querySelectorAll(".word-toshba-mishna")).find((node) => {
    const text = clean(node.textContent);
    return text.includes("כל הנהנה מהעולם הזה בלא ברכה") && text.includes("תלמוד בבלי");
  });
  if (fixedSource) return { changed: false, html, reason: "already-fixed" };

  const quote = Array.from(documentValue.querySelectorAll(".word-toshba-section-title")).find((node) =>
    clean(node.textContent).includes("כל הנהנה מהעולם הזה בלא ברכה")
  );
  const attribution = quote?.nextElementSibling;
  const supportedAttributionContainer = attribution?.classList.contains("word-toshba-body")
    || attribution?.classList.contains("word-toshba-mishna");
  if (!quote || !supportedAttributionContainer || !clean(attribution.textContent).includes("תלמוד בבלי")) {
    throw new Error("Lesson 1 page 2: could not locate the split quote and attribution.");
  }

  const template = documentValue.createElement("template");
  template.innerHTML = quoteContainer();
  quote.replaceWith(template.content.firstElementChild);
  attribution.remove();
  return {
    changed: true,
    html: documentValue.body.innerHTML,
    reason: "merged-quote-attribution",
  };
}

function fixLessonFourContent(pageNumber, html) {
  let next = html;
  if (pageNumber === 3) next = next.replaceAll("תפלה", "טפלה");
  if (pageNumber === 6) next = next.replaceAll("שתי2 שאלות", "שתי שאלות");
  return {
    changed: next !== html,
    html: next,
    reason: pageNumber === 3 ? "fixed-tfelah-spelling" : "removed-stray-question-count-digit",
  };
}

function buildUpdates(cmid, contentPages) {
  if (cmid === 1843923) {
    const page = contentPages.find((candidate) => candidate.contentName === "עמוד 2");
    if (!page) throw new Error("Lesson 1: page 2 content was not found.");
    const fixed = fixLessonOneIntro(page.contentHtml);
    return fixed.changed ? [{ ...page, contentHtml: fixed.html, fixReason: fixed.reason }] : [];
  }

  const updates = [];
  for (const pageNumber of [3, 6]) {
    const page = contentPages.find((candidate) => candidate.contentName === `עמוד ${pageNumber}`);
    if (!page) throw new Error(`Lesson 4: page ${pageNumber} content was not found.`);
    const fixed = fixLessonFourContent(pageNumber, page.contentHtml);
    if (fixed.changed) updates.push({ ...page, contentHtml: fixed.html, fixReason: fixed.reason });
  }
  return updates;
}

function verifyState(cmid, contentPages) {
  const allHtml = contentPages.map((page) => page.contentHtml).join("\n");
  if (cmid === 1843923) {
    const page = contentPages.find((candidate) => candidate.contentName === "עמוד 2");
    const html = page?.contentHtml ?? "";
    const sourcePattern = /<section class="word-toshba-mishna"[\s\S]*?כל הנהנה[\s\S]*?תלמוד בבלי[\s\S]*?<\/section>/u;
    return {
      ok: sourcePattern.test(html),
      quoteAndAttributionShareContainer: sourcePattern.test(html),
      pageCount: contentPages.length,
    };
  }
  return {
    ok: !allHtml.includes("פת תפלה") && !allHtml.includes("שתי2 שאלות"),
    correctedTfelahSpelling: !allHtml.includes("תפלה"),
    removedStrayDigit: !allHtml.includes("שתי2 שאלות"),
    pageCount: contentPages.length,
  };
}

async function main() {
  ensureOutputDir();
  const report = { applyLive: APPLY_LIVE, startedAt: new Date().toISOString(), results: [] };

  for (const target of TARGETS) {
    const url = worksheetUrl(target.cmid);
    const before = await apiPost(
      "/render/moodle-worksheet-content-pages",
      { worksheetUrl: url },
      `read lesson ${target.lessonNumber} content`,
    );
    writeJson(`lesson-${target.lessonNumber}-before.json`, before);
    const updates = buildUpdates(target.cmid, before.contentPages);

    let updateResult = null;
    if (APPLY_LIVE && updates.length > 0) {
      updateResult = await apiPost(
        "/render/moodle-worksheet-content-pages/update-batch",
        {
          worksheetUrl: url,
          contentPages: updates.map(({ contentId, contentName, contentHtml, contentType }) => ({
            contentId,
            contentName,
            contentHtml,
            contentType,
          })),
        },
        `update lesson ${target.lessonNumber} content`,
      );
    }

    const after = APPLY_LIVE
      ? await apiPost(
          "/render/moodle-worksheet-content-pages",
          { worksheetUrl: url },
          `verify lesson ${target.lessonNumber} content`,
        )
      : {
          ...before,
          contentPages: before.contentPages.map((page) =>
            updates.find((candidate) => candidate.contentId === page.contentId) ?? page
          ),
        };
    writeJson(`lesson-${target.lessonNumber}-after.json`, after);
    const verification = verifyState(target.cmid, after.contentPages);
    if (!verification.ok) throw new Error(`Lesson ${target.lessonNumber}: verification failed.`);

    report.results.push({
      lessonNumber: target.lessonNumber,
      cmid: target.cmid,
      worksheetUrl: url,
      contentCountBefore: before.contentCount,
      contentCountAfter: after.contentCount,
      updates: updates.map(({ contentId, contentName, fixReason }) => ({ contentId, contentName, fixReason })),
      updateResult,
      verification,
      status: APPLY_LIVE ? "live-verified" : "dry-run-verified",
    });
    writeJson("report.json", report);
  }

  report.finishedAt = new Date().toISOString();
  writeJson("report.json", report);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
