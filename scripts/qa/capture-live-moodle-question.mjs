import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const sourceUrl = process.env.MOODLE_CAPTURE_URL;
const pageNumber = Number.parseInt(process.env.MOODLE_CAPTURE_PAGE ?? "0", 10);
const questionText = process.env.MOODLE_CAPTURE_TEXT;
const outputPath = path.resolve(
  process.env.MOODLE_CAPTURE_OUTPUT ?? "output/qa/live/moodle-question.png",
);
const storageState = process.env.MOODLE_STORAGE_STATE_PATH
  ?? "output/qa/live/moodle-storage-state.json";

assert.ok(sourceUrl && questionText, "MOODLE_CAPTURE_URL and MOODLE_CAPTURE_TEXT are required");
assert.ok(Number.isInteger(pageNumber) && pageNumber >= 0);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });

const url = new URL(sourceUrl);
url.searchParams.set("page", String(pageNumber));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({
    storageState,
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const question = page.locator(".que").filter({ hasText: questionText }).first();
  await question.waitFor({ state: "visible", timeout: 20_000 });
  await question.scrollIntoViewIfNeeded();
  const metrics = await question.evaluate((node) => {
    const table = node.querySelector("table.answer");
    const rows = Array.from(node.querySelectorAll("table.answer tr"));
    return {
      questionClientWidth: node.clientWidth,
      questionScrollWidth: node.scrollWidth,
      rowCount: rows.length,
      tableClientWidth: table?.clientWidth ?? 0,
      tableScrollWidth: table?.scrollWidth ?? 0,
      textCellWidths: rows.map((row) => row.querySelector("td.text")?.getBoundingClientRect().width ?? 0),
    };
  });
  console.log(JSON.stringify({ outputPath, page: pageNumber, questionText, ...metrics }, null, 2));
  assert.ok(metrics.rowCount >= 2);
  assert.ok(metrics.questionScrollWidth <= metrics.questionClientWidth + 2, "Question overflows horizontally");
  assert.ok(metrics.tableScrollWidth <= metrics.questionClientWidth + 2, "Matching table overflows horizontally");
  assert.ok(metrics.textCellWidths.every((width) => width >= 240), "Matching prompt column collapsed");
  await question.screenshot({ path: outputPath });
} finally {
  await browser.close();
}
