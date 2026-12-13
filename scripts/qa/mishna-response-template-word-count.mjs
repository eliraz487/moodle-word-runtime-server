import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = path.resolve(process.env.MISHNA_RESPONSE_OUTPUT ?? "output/qa/live/mishna-open-response-2026-10-22");
const audit = JSON.parse(fs.readFileSync(path.join(root, "audit.json")));
const questions = audit.questions.filter(question => question.hasTable);
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const results = [];
let cursor = 0;
let failure;
try {
  const context = await browser.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json", viewport: { width: 1440, height: 1080 } });
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (!failure && cursor < questions.length) {
      const question = questions[cursor++];
      const before = JSON.parse(fs.readFileSync(path.join(root, `before/question-${question.qid}.json`)));
      const page = await context.newPage();
      try {
        await page.goto(before.previewUrl, { waitUntil: "domcontentloaded", timeout: 90_000 });
        assert.ok(new URL(page.url()).pathname.startsWith("/question/"), "Teacher preview session required");
        await page.locator(".tox-statusbar__wordcount").waitFor({ timeout: 45_000 });
        const frame = await (await page.locator(".que iframe").elementHandle()).contentFrame();
        await frame.locator("table").waitFor();
        await page.waitForFunction(() => Number(document.querySelector(".tox-statusbar__wordcount")?.textContent.match(/\d+/u)?.[0]) > 0);
        const wordCount = Number((await page.locator(".tox-statusbar__wordcount").innerText()).match(/\d+/u)[0]);
        results.push({ qid: question.qid, cmid: question.cmid, wordCount, source: "Moodle TinyMCE word count", answerEntered: false });
        fs.writeFileSync(path.join(root, "template-word-counts.json"), JSON.stringify(results, null, 2));
        console.log(JSON.stringify({ qid: question.qid, wordCount, done: results.length, total: questions.length }));
      } catch (error) {
        failure ??= error;
      } finally {
        await page.close();
      }
    }
  }));
  if (failure) throw failure;
  assert.equal(results.length, questions.length);
  await context.close();
} finally {
  await browser.close();
}
