import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const root = process.env.WORD_TRANSFER_OUTPUT_DIR;
const api = process.env.QA_BASE_API;
const target = process.env.WORD_TRANSFER_CREATE_URL;
const template = process.env.WORD_TRANSFER_TEMPLATE_URL;
assert.ok(root && api && target && template, "Missing transfer environment variables");
assert.equal(process.env.WORD_TRANSFER_APPLY, "true", "Explicit live-write flag required");
const createUrl = new URL(target);
assert.equal(createUrl.pathname, "/course/modedit.php");
assert.equal(createUrl.searchParams.get("add"), "moeworksheets");
const courseId = createUrl.searchParams.get("course");
const sectionNumber = createUrl.searchParams.get("section");
assert.ok(courseId && sectionNumber);
const courseUrl = new URL(`/course/view.php?id=${courseId}&section=${sectionNumber}`, createUrl.origin).href;
const dir = path.join(root, "live");
fs.mkdirSync(dir, { recursive: true });
const read = name => JSON.parse(fs.readFileSync(path.join(root, "prepared", name), "utf8"));
const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2));
const manifest = read("preparation-report.json");
const storageState = process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json";
const context = await request.newContext({ storageState, timeout: 120000 });
const cookies = (await context.storageState()).cookies.filter(c => c.domain.replace(/^\./u, "") === createUrl.hostname);
const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join("; ");
const clean = text => (text ?? "").replace(/\s+/gu, " ").trim();
async function snapshot() {
  const response = await context.get(courseUrl);
  assert.ok(response.ok());
  const doc = new JSDOM(await response.text(), { url: response.url() }).window.document;
  const section = doc.querySelector(`#section-${sectionNumber}`);
  assert.ok(section, "Target section absent or session expired");
  const activities = [...section.querySelectorAll("[id^=module-]")].map(node => {
    const a = node.querySelector("a[href*='/mod/'][href*='view.php?id=']");
    return { cmid: node.id.replace("module-", ""), name: clean(node.querySelector(".activity-item")?.getAttribute("data-activityname") || node.querySelector(".activityname,.instancename")?.textContent), url: a?.href ?? null, type: a?.href.match(/\/mod\/([^/]+)\/view.php/u)?.[1] ?? null };
  });
  return { title: clean(section.querySelector(".sectionname")?.textContent), activities };
}
async function post(route, payload) {
  const response = await fetch(`${api}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(1200000) });
  const body = await response.json();
  assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}
try {
  const initial = await snapshot();
  write("initial-section.json", initial);
  console.log(JSON.stringify({ target: courseUrl, section: initial.title, existing: initial.activities.length }));
  for (const lesson of manifest) {
    const n = lesson.lessonNumber;
    const ledgerPath = path.join(dir, `lesson-${n}.ledger.json`);
    if (fs.existsSync(ledgerPath)) {
      const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
      assert.equal(ledger.status, "verified", `Lesson ${n} has an incomplete attempt; inspect live state before resuming`);
      console.log(JSON.stringify({ lesson: n, skippedVerified: true, url: ledger.url }));
      continue;
    }
    const before = await snapshot();
    assert.ok(!before.activities.some(a => a.type === "moeworksheets" && a.name.includes(lesson.name)), `Duplicate lesson ${n}`);
    const parsed = read(`lesson-${n}.parsed.json`);
    const render = read(`lesson-${n}.render.json`);
    const contentPages = read(`lesson-${n}.content.json`);
    const ledger = { status: "started", started: new Date().toISOString(), name: lesson.name, target, before: before.activities.map(a => a.cmid) };
    write(`lesson-${n}.ledger.json`, ledger);
    const sync = await post("/render/moodle-worksheet/full-sync", {
      worksheetUrl: target, worksheetName: lesson.name, templateWorksheetUrl: template, templateProfile: "toshba",
      cookieHeader, moduleXml: render.moduleXml, contentPages, clearWorksheetQuestionBankCategory: true,
      normalizePageNumbers: true, respectPageNumbers: true, prepareExternalActivities: true,
      worksheetExaminerInstructions: { cluster: parsed.meta.cluster, description: parsed.meta.description, lessonType: parsed.meta.lessonType, mishnaReference: parsed.meta.mishnaReference, numbering: String(n), pair: parsed.meta.pair, unitName: parsed.meta.unitName, workTitle: parsed.meta.unitName },
    });
    write(`lesson-${n}.sync.json`, sync);
    ledger.status = "created";
    ledger.cmid = sync.cmid;
    ledger.url = sync.worksheetCreatedUrl;
    write(`lesson-${n}.ledger.json`, ledger);
    assert.ok(sync.cmid && sync.worksheetCreatedFromTemplate && sync.worksheetCreatedUrl);
    assert.equal(sync.finalQuestionCount, lesson.renderedQuestions);
    assert.equal(sync.finalContentCount, contentPages.length);
    assert.equal(sync.missingQuestionCount, 0);
    const expectedExternal = (render.moduleXml.match(/data-word-external-activity=/gu) ?? []).length;
    assert.equal(sync.createdExternalActivities.length, expectedExternal);
    const questions = await post("/render/moodle-worksheet-questions", { worksheetUrl: ledger.url, cookieHeader });
    write(`lesson-${n}.questions.json`, questions);
    const content = await post("/render/moodle-worksheet-content-pages", { worksheetUrl: ledger.url, cookieHeader });
    write(`lesson-${n}.content.json`, content);
    assert.equal(questions.questionCount, lesson.renderedQuestions);
    assert.equal(content.contentCount, contentPages.length);
    assert.ok(questions.questions.every(q => clean(q.questionText).length > 2));
    const after = await snapshot();
    write(`lesson-${n}.section.json`, after);
    assert.ok(after.activities.some(a => String(a.cmid) === String(sync.cmid)), "Worksheet not found in target section");
    assert.ok(before.activities.every(a => after.activities.some(b => a.cmid === b.cmid)), "Existing activity removed");
    ledger.status = "verified";
    ledger.finished = new Date().toISOString();
    ledger.questions = questions.questionCount;
    ledger.contentPages = content.contentCount;
    ledger.externalActivities = sync.createdExternalActivities;
    write(`lesson-${n}.ledger.json`, ledger);
    console.log(JSON.stringify({ lesson: n, name: lesson.name, url: ledger.url, questions: ledger.questions, contentPages: ledger.contentPages, activities: expectedExternal, status: ledger.status }));
  }
  write("final-section.json", await snapshot());
} finally { await context.dispose(); }
