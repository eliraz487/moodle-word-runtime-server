import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";
import { contextForMoodle } from "./audit-berakhot-review.mjs";
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const state = JSON.parse(fs.readFileSync(path.join(root, "vegetable-replacement.json")));
const context = await contextForMoodle();
const origin = new URL(state.created.preview).origin;
const report = { qid: state.created.qid, passed: false };
const text = d => d.querySelector(".que").textContent.replace(/\s+/g, " ");
async function doc(r) {
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  assert.equal(new URL(r.url()).pathname, "/question/bank/previewquestion/preview.php");
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
async function click(button) {
  assert.ok(button && !button.disabled);
  const form = button.closest("form"), params = new URLSearchParams();
  assert.equal(new URL(form.action).pathname, "/question/bank/previewquestion/preview.php");
  for (const e of form.querySelectorAll("input[name],select[name],textarea[name]")) {
    if (e.disabled || ["button", "submit", "reset", "file"].includes(e.type)) continue;
    if (["checkbox", "radio"].includes(e.type) && !e.checked) continue;
    params.append(e.name, e.value);
  }
  params.set(button.name, button.value);
  return doc(await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }));
}
function fill(d, answers) {
  const gaps = [...d.querySelectorAll(".que input.droptarget")];
  assert.equal(gaps.length, 6);
  for (const [i, input] of gaps.entries()) input.value = answers[i];
}
try {
  for (const answers of [["אפונה", "כרוב", "תפוחי אדמה", "סלרי", "עגבניות", "חסה"], ["עגבניות", "חסה", "אפונה", "כרוב", "תפוחי אדמה", "סלרי"]]) {
    let d = await doc(await context.get(state.created.preview));
    assert.match(text(d), /נסיונות מותרים\s*:\s*2/);
    assert.equal(d.querySelectorAll(".answeroptions [draggable='true']").length, 6);
    fill(d, answers);
    d = await click(d.querySelector("[name$='_-submit']"));
    assert.match(text(d), /תשובתכם נכונה/);
  }
  report.anyOrderInEachColumn = true;
  let d = await doc(await context.get(state.created.preview));
  fill(d, ["אפונה", "כרוב", "אפונה", "כרוב", "אפונה", "כרוב"]);
  d = await click(d.querySelector("[name$='_-submit']"));
  assert.doesNotMatch(text(d), /תשובתכם נכונה/);
  report.duplicateAnswersRejected = true;
  d = await doc(await context.get(state.created.preview));
  for (let n = 0; n < 2; n++) {
    fill(d, ["כרוב", "אפונה", "סלרי", "עגבניות", "חסה", "תפוחי אדמה"]);
    d = await click(d.querySelector("[name$='_-submit']"));
    if (!n) d = await click(d.querySelector("[name$='_-tryagain']"));
  }
  assert.equal(d.querySelectorAll("[name$='_-tryagain']:not([disabled]),[name$='_-submit']:not([disabled])").length, 0);
  report.twoAttemptsOnly = true;
} finally { await context.dispose(); }
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const c = await browser.newContext({ storageState: "output/qa/live/moodle-storage-state.json", viewport: { width: 1366, height: 1000 } });
  const p = await c.newPage();
  await p.goto(state.created.preview, { waitUntil: "networkidle" });
  await p.locator(".que table").screenshot({ path: path.join(root, "vegetable-drag-table.png") });
  const option = p.locator(".answeroptions [draggable='true']").filter({ hasText: /^אפונה\s*$/ });
  const target = p.locator("input.droptarget").first();
  await option.dragTo(target);
  assert.equal((await target.inputValue()).trim(), "אפונה");
  report.realDragDropWorks = true;
} finally { await browser.close(); }
report.passed = true;
fs.writeFileSync(path.join(root, "vegetable-preview-qa.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
