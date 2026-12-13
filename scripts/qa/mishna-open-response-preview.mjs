import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = path.resolve(process.env.MISHNA_RESPONSE_OUTPUT ?? "output/qa/live/mishna-open-response-2026-10-22");
const output = path.join(root, "preview");
fs.mkdirSync(output, { recursive: true });
const read = name => JSON.parse(fs.readFileSync(path.join(root, name)));
const question = read(`after/question-${process.env.MISHNA_PREVIEW_QID ?? "3528639"}.json`);
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const results = [];

async function observe(page) {
  const observation = await page.locator(".que").evaluate(element => ({
    text: element.querySelector(".qtext")?.textContent.trim(),
    feedback: element.querySelector(".outcome")?.textContent.trim(),
    validation: element.querySelector(".validationerror")?.textContent.trim(),
    state: element.querySelector(".state")?.textContent.trim(),
    editors: [...element.querySelectorAll("textarea,[contenteditable=true],iframe,.tox-tinymce,.editor_atto_content")].map(editor => ({
      tag: editor.tagName, id: editor.id, rows: editor.rows,
      height: editor.getBoundingClientRect().height, scrollHeight: editor.scrollHeight,
    })),
    tables: element.querySelectorAll(".answer table").length,
    horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
  }));
  const iframe = page.locator(".que iframe").first();
  if (await iframe.count()) {
    const frame = await (await iframe.elementHandle()).contentFrame();
    observation.richResponse = await frame.evaluate(() => {
      const table = document.querySelector("table");
      return { tables: document.querySelectorAll("table").length, rows: table?.rows.length,
        tableHeight: table?.getBoundingClientRect().height, editorViewportHeight: innerHeight,
        contentHeight: document.body.scrollHeight };
    });
  }
  return observation;
}

try {
  const context = await browser.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json", viewport: { width: 1440, height: 1080 } });
  const page = await context.newPage();
  await page.goto(question.previewUrl, { waitUntil: "networkidle", timeout: 90_000 });
  assert.ok(new URL(page.url()).pathname.startsWith("/question/"), "Use teacher question preview only");
  const initial = await observe(page);
  await page.locator(".que").screenshot({ path: path.join(output, `${question.qid}-initial.png`) });
  results.push({ stage: "initial", ...initial });
  for (const [words, answer] of [[4, "זוהי תשובה לבדיקה בלבד"], [5, "זוהי תשובה קצרה לבדיקה בלבד"]]) {
    if (question.hasTable) {
      await page.goto(question.previewUrl, { waitUntil: "networkidle", timeout: 90_000 });
      await page.locator(".tox-tinymce").waitFor();
      const frame = await (await page.locator(".que iframe").elementHandle()).contentFrame();
      await frame.locator("body").press("Control+End");
      await page.keyboard.type(" " + answer);
    } else {
      await page.locator(".que textarea[name$='_answer']").fill(answer);
    }
    await page.locator(".que button[name$='-submit'],.que input[name$='-submit']").click();
    await page.waitForLoadState("networkidle");
    const state = await observe(page);
    const submitted = /הוגש/u.test(state.feedback ?? "");
    results.push({ stage: "checked", words, submitted, ...state });
    fs.writeFileSync(path.join(output, `${question.qid}-results.json`), JSON.stringify(results, null, 2));
    assert.equal(submitted, words >= 5, `Unexpected submission acknowledgement after ${words} words`);
    await page.locator(".que").screenshot({ path: path.join(output, `${question.qid}-${words}-words.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".que").screenshot({ path: path.join(output, `${question.qid}-mobile.png`) });
  results.push({ stage: "mobile", ...await observe(page) });
  fs.writeFileSync(path.join(output, `${question.qid}-results.json`), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ originalQuestionId: question.qid, activeQuestionId: question.activeQuestionId, results }, null, 2));
  await context.close();
} finally {
  await browser.close();
}
