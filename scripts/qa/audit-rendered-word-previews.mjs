import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const inputDir = path.resolve(
  process.env.WORD_PREVIEW_AUDIT_DIR ?? "output/qa/live/word-preview-audit-source",
);
const outputDir = path.resolve(
  process.env.WORD_PREVIEW_AUDIT_OUTPUT ?? path.join(inputDir, "visual-audit"),
);
const screenshotAllPages = process.env.WORD_PREVIEW_AUDIT_SCREENSHOT_ALL === "true";

function naturalNumber(fileName) {
  return Number.parseInt(fileName.match(/(\d+)/u)?.[1] ?? "0", 10);
}

async function launchBrowser() {
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    return chromium.launch({ headless: true });
  }
}

async function waitForImages(page) {
  await page.evaluate(async () => {
    const images = Array.from(document.images);
    await Promise.all(
      images.map((image) => {
        if (image.complete) return undefined;
        return new Promise((resolve) => {
          image.addEventListener("load", resolve, { once: true });
          image.addEventListener("error", resolve, { once: true });
        });
      }),
    );
  });
}

async function inspectPage(page, html, viewport) {
  await page.setViewportSize(viewport);
  await page.setContent(html, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.fonts?.ready);
  await waitForImages(page);

  return page.evaluate(() => {
    const normalize = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();
    const hasVisualContent = (element) =>
      normalize(element.textContent).length > 0 ||
      Boolean(element.querySelector("img, iframe, video, audio, table, a[href]"));
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };

    const contentChildren = Array.from(
      document.querySelectorAll(".lesson-embed__content-column > *"),
    );
    const questions = Array.from(document.querySelectorAll(".lesson-embed__question"));
    const emptyContentIndexes = contentChildren
      .map((element, index) => ({ element, index: index + 1 }))
      .filter(({ element }) => !hasVisualContent(element))
      .map(({ index }) => index);
    const emptyQuestionIndexes = questions
      .map((element, index) => ({ element, index: index + 1 }))
      .filter(({ element }) => normalize(element.textContent).replace(/^\d+[.)]?\s*/u, "").length < 3)
      .map(({ index }) => index);
    const adjacentDuplicateContent = [];
    for (let index = 1; index < contentChildren.length; index += 1) {
      const previous = normalize(contentChildren[index - 1].textContent);
      const current = normalize(contentChildren[index].textContent);
      if (previous && previous === current) {
        adjacentDuplicateContent.push(index + 1);
      }
    }

    const overflowingElements = Array.from(document.querySelectorAll("body *"))
      .filter(visible)
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.left < -2 || rect.right > window.innerWidth + 2;
      })
      .slice(0, 20)
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        className: typeof element.className === "string" ? element.className : "",
        text: normalize(element.textContent).slice(0, 100),
        left: Math.round(element.getBoundingClientRect().left),
        right: Math.round(element.getBoundingClientRect().right),
      }));

    const misalignedQuestionNumbers = questions
      .map((question, index) => {
        const number = Array.from(question.querySelectorAll("strong")).find(
          (candidate) => {
            if (!/^\d+[.)]?$/u.test(normalize(candidate.textContent))) {
              return false;
            }
            const candidateRow = candidate.parentElement;
            return Boolean(
              candidateRow &&
              getComputedStyle(candidateRow).display === "flex" &&
              candidate.nextElementSibling,
            );
          },
        );
        const row = number?.parentElement;
        if (!number || !row) {
          return index + 1;
        }
        const style = getComputedStyle(row);
        const numberRect = number.getBoundingClientRect();
        const body = number.nextElementSibling;
        const bodyRect = body?.getBoundingClientRect();
        const topDelta = bodyRect ? Math.abs(numberRect.top - bodyRect.top) : 999;
        return style.display === "flex" && topDelta <= 4 ? null : index + 1;
      })
      .filter(Boolean);

    const contentText = normalize(
      document.querySelector(".lesson-embed__content-column")?.textContent,
    );
    const pageText = normalize(document.body.textContent);
    const leakedMarkers = Array.from(
      contentText.matchAll(/\((?:שאלה|שאלת|שאלות|רב\s*ברירה|חד\s*ברירה|משימת\s*(?:גרירה|מיון|התאמה)|סימון\s*טקסט)\)/gu),
    ).map((match) => match[0]);
    const productionMarkers = Array.from(
      pageText.matchAll(
        /(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות|לטובת\s+עיצוב\s+הדף|מפתח\s+התשובות|כפי\s+שיופיע\s+במפתח)/gu,
      ),
    ).map((match) => match[0]);
    const duplicateMultiSelectInstructions = questions
      .map((question, index) => ({
        index: index + 1,
        count: Array.from(
          normalize(question.textContent).matchAll(
            /(?:סמנו|יש\s+לסמן)\s+את\s+כל\s+התשובות\s+הנכונות/gu,
          ),
        ).length,
      }))
      .filter(({ count }) => count > 1)
      .map(({ index }) => index);

    const bodyStyle = getComputedStyle(document.body);
    const brokenImages = Array.from(document.images)
      .filter((image) => image.complete && image.naturalWidth === 0)
      .map((image) => ({
        src: image.currentSrc || image.src,
        alt: image.alt,
      }));
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight,
      horizontalOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      bodyFontFamily: bodyStyle.fontFamily,
      bodyFontSize: bodyStyle.fontSize,
      contentCount: contentChildren.length,
      questionCount: questions.length,
      emptyContentIndexes,
      emptyQuestionIndexes,
      adjacentDuplicateContent,
      overflowingElements,
      misalignedQuestionNumbers,
      leakedMarkers,
      productionMarkers,
      duplicateMultiSelectInstructions,
      brokenImages,
    };
  });
}

await mkdir(outputDir, { recursive: true });
const renderFiles = (await readdir(inputDir))
  .filter((fileName) => /^render-\d+\.json$/u.test(fileName))
  .sort((left, right) => naturalNumber(left) - naturalNumber(right));

const browser = await launchBrowser();
const context = await browser.newContext({ locale: "he-IL" });
const page = await context.newPage();
await page.route("**/*", async (route) => {
  const request = route.request();
  if (
    request.isNavigationRequest() ||
    request.url() === "about:blank" ||
    request.resourceType() === "image"
  ) {
    await route.continue();
    return;
  }
  await route.abort();
});

const pages = [];
try {
  for (const fileName of renderFiles) {
    const lessonNumber = naturalNumber(fileName);
    const render = JSON.parse(await readFile(path.join(inputDir, fileName), "utf8"));
    let screenshotCandidate = null;

    for (const preview of render.previewPages ?? []) {
      const desktop = await inspectPage(page, preview.html, { width: 1440, height: 1000 });
      const mobile = await inspectPage(page, preview.html, { width: 390, height: 844 });
      const issueKeys = [];
      if (desktop.horizontalOverflow > 2 || mobile.horizontalOverflow > 2) issueKeys.push("horizontal-overflow");
      if (desktop.emptyContentIndexes.length || mobile.emptyContentIndexes.length) issueKeys.push("empty-content-container");
      if (desktop.emptyQuestionIndexes.length || mobile.emptyQuestionIndexes.length) issueKeys.push("empty-question");
      if (desktop.adjacentDuplicateContent.length) issueKeys.push("adjacent-duplicate-content");
      if (desktop.misalignedQuestionNumbers.length || mobile.misalignedQuestionNumbers.length) issueKeys.push("question-number-misaligned");
      if (desktop.leakedMarkers.length) issueKeys.push("question-marker-in-content");
      if (desktop.productionMarkers.length) issueKeys.push("production-marker-leaked");
      if (desktop.duplicateMultiSelectInstructions.length) issueKeys.push("duplicate-multi-select-instruction");
      if (desktop.brokenImages.length || mobile.brokenImages.length) issueKeys.push("broken-image");
      if (!/Assistant/iu.test(desktop.bodyFontFamily) || desktop.bodyFontSize !== "18px") issueKeys.push("wrong-base-typography");

      pages.push({
        fileName,
        lessonNumber,
        pageNumber: preview.pageNumber,
        pageTitle: preview.pageTitle,
        issueKeys,
        desktop,
        mobile,
      });

      if (screenshotAllPages) {
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.setContent(preview.html, { waitUntil: "domcontentloaded" });
        await waitForImages(page);
        await page.screenshot({
          path: path.join(
            outputDir,
            `lesson-${lessonNumber}-page-${preview.pageNumber}.png`,
          ),
          fullPage: true,
        });
      }

      const score = desktop.documentHeight + desktop.questionCount * 2000 + issueKeys.length * 100000;
      if (!screenshotCandidate || score > screenshotCandidate.score) {
        screenshotCandidate = { score, preview };
      }
    }

    if (screenshotCandidate) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.setContent(screenshotCandidate.preview.html, { waitUntil: "domcontentloaded" });
      await waitForImages(page);
      await page.screenshot({
        path: path.join(outputDir, `lesson-${lessonNumber}-representative.png`),
        fullPage: true,
      });
    }
  }
} finally {
  await context.close();
  await browser.close();
}

const failedPages = pages.filter((entry) => entry.issueKeys.length > 0);
const report = {
  generatedAt: new Date().toISOString(),
  inputDir,
  summary: {
    lessonCount: renderFiles.length,
    pageCount: pages.length,
    passedPageCount: pages.length - failedPages.length,
    failedPageCount: failedPages.length,
    issueCount: failedPages.reduce((sum, entry) => sum + entry.issueKeys.length, 0),
  },
  failedPages,
  pages,
};

await writeFile(
  path.join(outputDir, "rendered-preview-audit.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);
console.log(JSON.stringify(report.summary, null, 2));
console.log(`Report written to ${path.join(outputDir, "rendered-preview-audit.json")}`);

if (failedPages.length > 0) {
  process.exitCode = 1;
}
