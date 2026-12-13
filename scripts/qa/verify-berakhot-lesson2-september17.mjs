import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";
import { contextForMoodle } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN is required");
const out = path.resolve(process.env.BERAKHOT_LESSON2_AUDIT_DIR ?? "output/qa/live/berakhot-lesson2-september17-2026-09-22");
const read = name => JSON.parse(fs.readFileSync(path.join(out, `${name}.json`), "utf8"));
const before = read("before"), after = read("after"), plans = read("expected-changes");
const norm = s => s.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const fieldMap = fields => Object.fromEntries(fields.map(f => [f.name, f.checked ?? norm(f.value)]));
const clean = html => new JSDOM(html).window.document.body.textContent.replace(/\s+/gu, " ").trim();
const report = {};
const settings = fields => {
  const all = fieldMap(fields);
  // Disabled date selectors default to the current time on every form read.
  return Object.fromEntries(Object.entries(all).filter(([name]) => {
    const match = name.match(/^(timeopen|timeclose)\[(?!enabled)/);
    return !match || all[`${match[1]}[enabled]`] !== false;
  }));
};
assert.deepEqual(after.connections, before.connections);
assert.deepEqual(settings(after.settings), settings(before.settings));
const layout = s => s.map(({ qid, preview, fields, ...q }) => q);
assert.deepEqual(layout(after.slots), layout(before.slots));
for (const old of before.slots) {
  const current = after.slots.find(q => q.slot === old.slot);
  const plan = plans.find(p => p.kind === "question" && p.slot === old.slot);
  assert.deepEqual(fieldMap(current.fields), { ...fieldMap(old.fields), ...plan?.changes }, `Unexpected changes to ${old.qid}`);
}
for (const old of before.content) {
  const current = after.content.find(p => p.id === old.id);
  const plan = plans.find(p => p.kind === "content" && p.id === old.id);
  assert.equal(current.name, old.name);
  assert.equal(norm(current.html), norm(plan?.changes["html_editor[text]"] ?? old.html));
}
Object.assign(report, { questionsVerified: after.slots.length, contentPagesVerified: after.content.length,
  connectionsPreserved: true, settingsPreserved: true, unexpectedChanges: 0 });
fs.writeFileSync(path.join(out, "preservation-verification.json"), JSON.stringify(report, null, 2));

const question = after.slots.find(q => q.slot === "slot-188502");
const answers = question.fields.filter(f => /^subquestions\[\d+\]\[text\]$/.test(f.name) && clean(f.value)).map(f => ({
  prompt: clean(f.value), answer: question.fields.find(a => a.name === `subanswers[${f.name.match(/\d+/)[0]}]`).value,
}));
const context = await contextForMoodle();
async function previewDoc(response) {
  assert.ok(response.ok());
  assert.equal(new URL(response.url()).origin, origin);
  assert.equal(new URL(response.url()).pathname, "/question/bank/previewquestion/preview.php");
  return new JSDOM(await response.text(), { url: response.url() }).window.document;
}
async function submit(button) {
  assert.ok(button && !button.disabled);
  const form = button.closest("form");
  assert.equal(new URL(form.action).pathname, "/question/bank/previewquestion/preview.php");
  assert.equal(new URL(form.action).origin, origin);
  const params = new URLSearchParams();
  for (const e of form.querySelectorAll("input[name],select[name],textarea[name]")) {
    if (e.disabled || ["submit", "button", "reset", "file"].includes(e.type)) continue;
    if (["checkbox", "radio"].includes(e.type) && !e.checked) continue;
    params.append(e.name, e.value);
  }
  params.set(button.name, button.value);
  return previewDoc(await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }));
}
function answer(doc, correct) {
  const selects = [...doc.querySelectorAll(".que select")];
  assert.equal(selects.length, answers.length);
  for (const s of selects) {
    const prompt = clean(s.closest("tr").querySelector("td").innerHTML);
    const expected = answers.find(a => a.prompt === prompt)?.answer;
    assert.ok(expected);
    const option = [...s.options].find(o => o.value !== "0" && o.value && (clean(o.textContent) === expected) === correct);
    assert.ok(option);
    s.value = option.value;
  }
}
try {
  let doc = await previewDoc(await context.get(question.preview));
  assert.match(clean(doc.querySelector(".que .info").innerHTML), /נסיונות מותרים\s*:\s*2/u);
  answer(doc, false);
  doc = await submit(doc.querySelector(".que [name$='_-submit']"));
  assert.match(clean(doc.querySelector(".que").innerHTML), /נסו שוב/u);
  doc = await submit(doc.querySelector(".que [name$='_-tryagain']"));
  answer(doc, false);
  doc = await submit(doc.querySelector(".que [name$='_-submit']"));
  assert.match(clean(doc.querySelector(".que").innerHTML), /לא נורא/u);
  assert.equal(doc.querySelectorAll(".que [name$='_-tryagain']:not([disabled]),.que [name$='_-submit']:not([disabled])").length, 0);
  report.matchingTwoAttempts = true;
  report.thirdAttemptBlocked = true;
  doc = await previewDoc(await context.get(question.preview));
  answer(doc, true);
  doc = await submit(doc.querySelector(".que [name$='_-submit']"));
  assert.match(clean(doc.querySelector(".que").innerHTML), /תשובתכם נכונה/u);
  report.correctAnswerFeedback = true;
} finally { await context.dispose(); }

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const c = await browser.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json", locale: "he-IL", viewport: { width: 1440, height: 1000 } });
  const p = await c.newPage();
  await p.goto(`${origin}/mod/moeworksheets/view.php?id=${after.cmid}`, { waitUntil: "domcontentloaded" });
  await p.getByRole("button", { name: "המשך בצפיה המוקדמת האחרונה", exact: true }).click();
  await p.waitForLoadState("domcontentloaded");
  await p.getByRole("button", { name: "צפיה־מקדימה חדשה", exact: true }).click();
  await p.waitForLoadState("domcontentloaded");
  assert.equal(new URL(p.url()).pathname, "/mod/moeworksheets/attempt.php");
  const attemptUrl = new URL(p.url());
  report.previewAttempt = attemptUrl.searchParams.get("attempt");
  for (const pageNumber of [1, 2]) {
    const url = new URL(attemptUrl);
    url.searchParams.set("page", String(pageNumber));
    await p.goto(url.href, { waitUntil: "networkidle" });
    const title = p.getByRole("heading", { name: "משנה ברכות פרק ו, משנה ב", exact: true });
    await title.waitFor({ state: "visible" });
    if (pageNumber === 2) {
      const logo = p.locator("img[alt='משנת רפאל']");
      assert.ok(await logo.evaluate(img => img.complete && img.naturalWidth > 0 && !img.closest("a")));
      const matching = p.locator(".que.match").filter({ hasText: "שחר בירך" });
      assert.ok(await matching.getByRole("button", { name: /בדיקת תשובה/u }).isVisible());
      report.checkButtonVisibleInWorksheet = true;
    }
    await p.screenshot({ path: path.join(out, `worksheet-page-${pageNumber + 1}-after.png`), fullPage: true });
  }
  report.nativeTitlesVisible = true;
  report.logoVisibleWithoutLink = true;
} finally { await browser.close(); }
fs.writeFileSync(path.join(out, "verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
