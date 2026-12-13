import "reflect-metadata";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { contextForMoodle, fields, readForm } from "./audit-berakhot-review.mjs";
import { MoodleQuestionSyncService } from "../../src/render/moodle-question-sync.service.ts";

assert.ok(process.argv.includes("--apply"), "Explicit --apply required");
const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN required");
const root = path.resolve(process.env.BERAKHOT_DESIGN_SAMPLE_DIR ?? "output/qa/live/berakhot-design-sample-2026-10-12");
const read = name => fs.readFileSync(path.join(root, "prepared", name), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const live = path.join(root, "live");
fs.mkdirSync(live, { recursive: true });
const save = (name, data) => fs.writeFileSync(path.join(live, name), typeof data === "string" ? data : JSON.stringify(data, null, 2));
assert.ok(!fs.existsSync(path.join(live, "started.json")), "Previous attempt exists. Inspect its result before resuming; never create a duplicate.");
const existingIds = [1843923,1843919,1843920,1843921,1843922,1844144];
const c = await contextForMoodle();
const normalized = s => String(s).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const hash = s => createHash("sha256").update(normalized(s)).digest("hex");
async function getDoc(url) {
  const r = await c.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
async function snapshot() {
  const result = [];
  for (const cmid of existingIds) {
    const settings = await readForm(c, `${origin}/course/modedit.php?update=${cmid}&return=1`);
    assert.equal(settings.querySelector("[name='course']").value, "16845");
    const sf = Object.fromEntries(fields(settings).filter(f => !/password|secret/i.test(f.name)).map(f => [f.name, f.checked ?? normalized(f.value)]));
    for (const prefix of ["timeopen", "timeclose", "completionexpected"]) if (sf[`${prefix}[enabled]`] === false) for (const k of ["day", "month", "year", "hour", "minute"]) delete sf[`${prefix}[${k}]`];
    const d = await getDoc(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
    let page;
    const slots = [];
    for (const el of d.querySelectorAll("li.page, li.slot")) {
      if (el.classList.contains("page")) { page = el.id; continue; }
      slots.push({ slot: el.id, page, qid: new URL(el.querySelector(".activityinstance a").href).searchParams.get("id"), name: el.querySelector(".questionname")?.textContent,
        maxmark: new URL(el.querySelector("a.preview").href).searchParams.get("maxmark") });
    }
    const list = await getDoc(`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
    const content = [];
    for (const a of list.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")) {
      const id = new URL(a.href).searchParams.get("id");
      if (content.some(p => p.id === id)) continue;
      const doc = await getDoc(a.href);
      content.push({ id, name: doc.querySelector("[name='additionalcontentname']").value, hash: hash(doc.querySelector("[name='html_editor[text]']").value) });
    }
    const connections = [];
    for (const a of d.querySelectorAll("a[href*='connect.php']")) {
      const page = new URL(a.href).searchParams.get("page");
      if (connections.some(p => p.page === page)) continue;
      const doc = await getDoc(a.href);
      connections.push({ page, contentId: doc.querySelector("[name='contents']").value });
    }
    result.push({ cmid, settings: sf, slots, content, connections });
    console.log(JSON.stringify({ snapshot: cmid, slots: slots.length, content: content.length }));
  }
  return result;
}

const hiddenTemplate = sourceUrl => ({ sourceUrl, dynamicValues: [], sections: [{ title: "visibility", fields: [{ name: "visible", kind: "select", overrideValue: "0" }] }] });
// An isolated adapter previews the new design without writing any stored production template.
const service = new MoodleQuestionSyncService({
  getWorksheetTemplate: async () => hiddenTemplate(`${origin}/course/modedit.php?update=1843923&return=1`),
  renderWorksheetInstructions: async () => read("intro.html"),
  getMoodleModuleTemplate: async (_profile, type) => hiddenTemplate({
    stickynotes: `${origin}/course/modedit.php?update=1844149&return=1`,
    choice: `${origin}/course/modedit.php?update=1844150&return=1`,
    wordcloud: `${origin}/course/modedit.php?update=1844151&return=1`,
  }[type] ?? null),
});
try {
  const course = await getDoc(`${origin}/course/view.php?id=16845&section=1`);
  const section = course.querySelector("#section-1");
  assert.ok(section && !section.textContent.includes(manifest.name), "Sample may already exist");
  const before = await snapshot(); save("originals-before.json", before);
  save("started.json", { startedAt: new Date().toISOString(), name: manifest.name, createOnly: true });
  const createUrl = `${origin}/course/modedit.php?add=moeworksheets&type&course=16845&section=1&return=0&beforemod=0`;
  const result = await service.syncWorksheet({
    worksheetUrl: createUrl, worksheetName: manifest.name,
    templateWorksheetUrl: `${origin}/course/modedit.php?update=1843923&return=1`, templateProfile: "toshba",
    authStorageState: await c.storageState(), moduleXml: read("module.xml"), contentPages: JSON.parse(read("content.json")),
    clearWorksheetQuestionBankCategory: true, normalizePageNumbers: false, respectPageNumbers: true, prepareExternalActivities: true,
    worksheetExaminerInstructions: { numbering: "0", unitName: "ברכות", workTitle: "ברכות - דוגמת עיצוב", description: "בדיקת רכיבי העיצוב", lessonType: "הדגמה" },
  });
  save("sync.json", result);
  assert.ok(result.worksheetCreatedFromTemplate && result.worksheetCreatedUrl && !existingIds.includes(Number(result.cmid)));
  assert.equal(result.finalQuestionCount, manifest.questionCount);
  assert.equal(result.finalContentCount, manifest.contentCount);
  assert.equal(result.missingQuestionCount, 0);
  assert.equal(result.createdExternalActivities.length, 3);
  assert.ok(result.createdExternalActivities.every(a => a.created && a.activityName.includes("דוגמת עיצוב")));
  const questions = await service.listQuestions({ worksheetUrl: result.worksheetCreatedUrl });
  save("questions.json", questions);
  const sourceIds = new Set(before.flatMap(s => s.slots.map(q => q.qid)));
  assert.ok(questions.questions.every(q => !sourceIds.has(String(q.questionId))));
  const after = await snapshot(); save("originals-after.json", after);
  assert.deepEqual(after, before, "Existing worksheets must remain unchanged");
  save("verified.json", { url: result.worksheetCreatedUrl, cmid: result.cmid, originalWorksheetsUnchanged: true,
    originalQuestionSlots: before.reduce((n,s)=>n+s.slots.length,0), originalContentPages: before.reduce((n,s)=>n+s.content.length,0),
    createdQuestions: result.finalQuestionCount, createdContentPages: result.finalContentCount, activities: result.createdExternalActivities,
    hiddenFromStudents: true, verifiedAt: new Date().toISOString() });
  console.log(JSON.stringify({ url: result.worksheetCreatedUrl, verified: true }));
} finally { await c.dispose(); }
