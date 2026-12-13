import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { buildModuleArtifactsFromParsedLesson } from "../../src/word-lesson/lessonModuleArtifacts.ts";
import { contextForMoodle, fields, readForm, editQuestionUrl, serialize, post, worksheetUrl, targets } from "./audit-berakhot-review.mjs";

const output = path.resolve("output/qa/live/berakhot-answer-tables-2026-09-10");
const read = name => JSON.parse(fs.readFileSync(path.join(output, name)));
const save = (name, value) => fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2));
const get = (entries, name) => entries.find(f => f.name === name)?.value ?? "";
const normalizeDraft = value => value.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const protectedFields = entries => entries.filter(f => !["responsetemplate[text]", "responseformat"].includes(f.name))
  .map(f => ({ name: f.name, value: ["checkbox", "radio"].includes(f.type) ? f.checked : normalizeDraft(f.value) }));
const layout = snapshot => snapshot.questions.map(({ questionId, ...q }) => q);
const summary = read("audit-summary.json");
assert.equal(summary.length, 59, "Audit every open question before editing");
const plans = [];
for (const [i, cmid] of targets.entries()) {
  const source = JSON.parse(fs.readFileSync(`output/qa/live/berakhot-moe-marker-separated-2026-09-02/live/lesson-${i + 1}-migrated.json`));
  const rendered = buildModuleArtifactsFromParsedLesson(source, { designProfile: "toshba", contentPlacementMode: "questionAdjacent" });
  const xml = new JSDOM(rendered.moduleXml, { contentType: "text/xml" }).window.document;
  for (const item of summary.filter(q => q.lesson === i + 1 && q.templateText && !q.table)) {
    const before = read(`question-${item.id}-before.json`);
    const question = [...xml.querySelectorAll('question[type="essayautograde"]')].filter(q => q.querySelector("name text").textContent === item.name);
    assert.equal(question.length, 1, "Match the source to exactly one live question");
    const html = question[0].querySelector("responsetemplate text").textContent;
    const doc = new JSDOM(html).window.document;
    const headings = [...doc.querySelectorAll("th")].map(h => h.textContent.trim());
    const oldLabels = get(before.fields, "responsetemplate[text]").split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
    const numbered = oldLabels.every(s => /^(?:[•●▪]|\d+)[.:]?$/u.test(s));
    assert.deepEqual(headings, numbered ? oldLabels.map((s, index) => `${index + 1}.`) : oldLabels, "Do not overwrite manual answer-template wording with source content");
    assert.equal(doc.querySelectorAll("table").length, 1);
    assert.ok(doc.querySelectorAll("td").length > 0);
    assert.ok([...doc.querySelectorAll("td")].every(e => !e.textContent.trim()), "All answer cells must be empty");
    assert.equal(get(before.fields, "responseformat"), "plain");
    plans.push({ ...item, cmid, templateHtml: html, blanks: doc.querySelectorAll("td").length });
  }
}
save("plan.json", plans);
console.log(JSON.stringify(plans.map(p => ({ lesson: p.lesson, id: p.id, name: p.name, blanks: p.blanks }))));

if (process.argv.includes("--apply")) {
  const results = [];
  const context = await contextForMoodle();
  try {
    for (const plan of plans) {
      const before = read(`question-${plan.id}-before.json`);
      const current = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(plan.cmid) });
      const q = current.questions.find(q => q.slotId === before.slotId);
      assert.ok(q && q.questionName === before.questionName);
      const form = await readForm(context, editQuestionUrl(plan.cmid, q.questionId));
      const beforeFields = fields(form);
      assert.deepEqual(protectedFields(beforeFields), protectedFields(before.fields), "An unrelated field was edited since the audit");
      const alreadyApplied = get(beforeFields, "responsetemplate[text]") === plan.templateHtml && get(beforeFields, "responseformat") === "editor";
      if (!alreadyApplied) {
        assert.equal(get(beforeFields, "responsetemplate[text]"), get(before.fields, "responsetemplate[text]"));
        assert.equal(get(beforeFields, "responseformat"), get(before.fields, "responseformat"));
        form.querySelector("[name='responsetemplate[text]']").value = plan.templateHtml;
        form.querySelector("[name='responseformat']").value = "editor";
        const response = await context.post(form.action, { data: serialize(form).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120_000 });
        assert.ok(response.ok());
        const doc = new JSDOM(await response.text()).window.document;
        assert.ok(!doc.querySelector("textarea[name='questiontext[text]']"), "Moodle rejected the question update");
      }
      const updated = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(plan.cmid) });
      const active = updated.questions.find(q => q.slotId === before.slotId);
      assert.deepEqual(layout(updated), layout(current));
      const after = fields(await readForm(context, editQuestionUrl(plan.cmid, active.questionId)));
      assert.deepEqual(protectedFields(after), protectedFields(beforeFields));
      assert.equal(get(after, "responsetemplate[text]"), plan.templateHtml);
      assert.equal(get(after, "responseformat"), "editor");
      save(`question-${plan.id}-after.json`, { ...active, fields: after });
      results.push({ lesson: plan.lesson, originalQuestionId: plan.id, questionId: active.questionId, slotId: active.slotId, blankCells: plan.blanks, protectedFieldsPreserved: true, alreadyApplied });
      save("applied.json", results);
      console.log(`lesson ${plan.lesson}: answer table saved for question ${active.questionId}`);
    }
    const verified = [];
    for (const [i, cmid] of targets.entries()) {
      const baseline = read(`lesson-${i + 1}-before.json`);
      const questions = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
      const content = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(cmid) });
      assert.deepEqual(layout(questions), layout(baseline.questions));
      assert.deepEqual(content.contentPages, baseline.content.contentPages);
      save(`lesson-${i + 1}-after.json`, { questions, content });
      verified.push({ lesson: i + 1, cmid, questions: questions.questionCount, contentPages: content.contentCount, associationsPreserved: true,
        contentHash: createHash("sha256").update(JSON.stringify(content.contentPages)).digest("hex") });
    }
    save("verified.json", { updated: results, worksheets: verified });
  } finally { await context.dispose(); }
}
