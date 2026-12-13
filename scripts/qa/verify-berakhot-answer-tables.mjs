import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, editQuestionUrl, post, worksheetUrl, targets } from "./audit-berakhot-review.mjs";

const output = path.resolve("output/qa/live/berakhot-answer-tables-2026-09-10");
const read = name => JSON.parse(fs.readFileSync(path.join(output, name)));
const save = (name, data) => fs.writeFileSync(path.join(output, name), JSON.stringify(data, null, 2));
const templates = read("audit-summary.json").filter(q => q.templateText);
const applied = read("verified.json").updated;
assert.equal(applied.length, 8);
assert.equal(templates.length, 15);
const context = await contextForMoodle();
const results = [];
try {
  for (const [i, cmid] of targets.entries()) {
    const live = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
    const response = await context.get(worksheetUrl(cmid));
    const doc = new JSDOM(await response.text(), { url: response.url() }).window.document;
    for (const original of templates.filter(q => q.lesson === i + 1)) {
      const matches = live.questions.filter(q => q.questionName === original.name);
      assert.equal(matches.length, 1);
      const question = matches[0];
      const form = await readForm(context, editQuestionUrl(cmid, question.questionId));
      const current = fields(form);
      const html = current.find(f => f.name === "responsetemplate[text]").value;
      assert.equal(current.find(f => f.name === "responseformat").value, "editor");
      const previewUrl = doc.getElementById(`slot-${question.slotId}`).querySelector("a.preview").href;
      const previewResponse = await context.get(previewUrl);
      assert.ok(previewResponse.ok());
      const preview = new JSDOM(await previewResponse.text()).window.document;
      const answer = [...preview.querySelectorAll(".que textarea")].find(t => /_answer$/.test(t.name));
      assert.ok(answer, "The student answer area must exist");
      assert.equal(answer.value, html, "The real Moodle preview must receive the full answer table");
      const tableDoc = new JSDOM(answer.value).window.document;
      const table = tableDoc.querySelector("table");
      assert.ok(table);
      assert.equal(table.getAttribute("dir"), "rtl");
      const blankCells = [...table.querySelectorAll("td")].filter(td => !td.textContent.trim()).length;
      const update = applied.find(a => a.questionId === question.questionId);
      if (update) {
        assert.equal(blankCells, update.blankCells);
        assert.equal(table.querySelectorAll("td").length, blankCells, "New answer fields cannot include teacher answers");
      } else {
        const before = read(`question-${original.id}-before.json`);
        assert.equal(html, before.fields.find(f => f.name === "responsetemplate[text]").value, "Keep already corrected tables unchanged");
      }
      results.push({ lesson: i + 1, questionId: question.questionId, name: question.questionName, slotId: question.slotId,
        answerFormat: "editor", nativePreviewTemplateMatches: true, rows: table.querySelectorAll("tr").length, blankCells, newlyConverted: Boolean(update) });
      save("native-preview-tables-verified.json", results);
      console.log(`lesson ${i + 1}: question ${question.questionId} has its table in the student answer area`);
    }
  }
  assert.equal(results.length, 15);
  console.log(JSON.stringify({ verifiedTables: results.length, newlyConverted: results.filter(r => r.newlyConverted).length, previouslyCorrected: results.filter(r => !r.newlyConverted).length }));
} finally { await context.dispose(); }
