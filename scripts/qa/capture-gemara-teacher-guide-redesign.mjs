import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = path.resolve("output/qa/live/gemara-unit-sections/prepared-lesson-11/prepared");
const executablePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ executablePath, headless: true });
const report = [];

try {
  for (const chapter of [1, 2]) {
    for (const viewport of [
      { height: 1000, name: "desktop", width: 1440 },
      { height: 844, name: "mobile", width: 390 },
    ]) {
      const page = await browser.newPage({ viewport });
      await page.goto(`file:///${path.join(root, `teacher-guide-preview-${chapter}.html`).replaceAll("\\", "/")}`);
      const metrics = await page.evaluate(() => ({
        bodyScrollWidth: document.body.scrollWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      }));
      await page.screenshot({
        fullPage: true,
        path: path.join(root, `teacher-guide-redesign-${chapter}-${viewport.name}.png`),
      });
      report.push({ chapter, viewport: viewport.name, ...metrics });
      await page.close();
    }
  }
} finally {
  await browser.close();
}

fs.writeFileSync(
  path.join(root, "teacher-guide-redesign-visual-qa.json"),
  JSON.stringify({
    issues: report.filter((entry) => entry.documentScrollWidth > entry.viewportWidth),
    metrics: report,
  }, null, 2),
);
console.log("Gemara teacher-guide redesign screenshots created.");
