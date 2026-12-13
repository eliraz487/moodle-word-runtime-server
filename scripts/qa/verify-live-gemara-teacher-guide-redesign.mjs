import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const bookUrl = "https://artzi.lms.education.gov.il/mod/book/view.php?id=1855567";
const executablePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const outputDir = path.resolve("output/qa/live/gemara-unit-sections/prepared-lesson-11/teacher-guide-live");
const storageState = process.env.MOODLE_STORAGE_STATE_PATH
  ?? "output/qa/live/moodle-storage-state.json";

fs.mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const report = [];

try {
  const discoveryContext = await browser.newContext({ storageState });
  const discoveryPage = await discoveryContext.newPage();
  await discoveryPage.goto(bookUrl, { waitUntil: "domcontentloaded" });
  assert.equal(new URL(discoveryPage.url()).hostname, "artzi.lms.education.gov.il", "Moodle session expired");
  const answerUrl = await discoveryPage.locator(".book_toc a[href*='view.php'][href*='chapterid=']")
    .filter({ hasText: "תשובות למורה" })
    .first()
    .getAttribute("href");
  assert.ok(answerUrl, "Teacher-answer chapter link is missing");
  await discoveryContext.close();

  const chapters = [
    { expectedSections: 9, index: 1, marker: "מפת הוראה", url: bookUrl },
    { expectedSections: 22, index: 2, marker: "תשובת מורה", url: new URL(answerUrl, bookUrl).href },
  ];

  for (const chapter of chapters) {
    for (const viewport of [
      { height: 1000, name: "desktop", width: 1440 },
      { height: 844, name: "mobile", width: 390 },
    ]) {
      const context = await browser.newContext({ storageState, viewport });
      const page = await context.newPage();
      await page.goto(chapter.url, { waitUntil: "networkidle" });
      const metrics = await page.evaluate(({ expectedSections, marker }) => {
        const content = document.querySelector(".book_content");
        const contentText = content?.textContent ?? "";
        return {
          brokenImages: Array.from(content?.querySelectorAll("img") ?? [])
            .filter((image) => image.complete && image.naturalWidth === 0).length,
          documentScrollWidth: document.documentElement.scrollWidth,
          hasMarker: contentText.includes(marker),
          hasOldRepeatedCard: Boolean(content?.innerHTML.includes("border-right:5px solid #7C3D12")),
          sectionCount: content?.querySelectorAll("section").length ?? 0,
          sectionCountMatches: (content?.querySelectorAll("section").length ?? 0) === expectedSections,
          viewportWidth: window.innerWidth,
        };
      }, { expectedSections: chapter.expectedSections, marker: chapter.marker });
      await page.screenshot({
        fullPage: true,
        path: path.join(outputDir, `live-book-redesign-${chapter.index}-${viewport.name}.png`),
      });
      report.push({ chapter: chapter.index, viewport: viewport.name, ...metrics });
      await context.close();
    }
  }
} finally {
  await browser.close();
}

const issues = report.filter((entry) =>
  entry.documentScrollWidth > entry.viewportWidth
  || entry.brokenImages > 0
  || !entry.hasMarker
  || entry.hasOldRepeatedCard
  || !entry.sectionCountMatches,
);
fs.writeFileSync(
  path.join(outputDir, "live-book-redesign-visual-qa.json"),
  JSON.stringify({ issues, metrics: report }, null, 2),
);
assert.deepEqual(issues, [], "Live Gemara teacher-guide redesign failed visual QA");
console.log("Live Gemara teacher-guide redesign visual QA passed.");
