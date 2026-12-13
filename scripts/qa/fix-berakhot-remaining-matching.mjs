import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { contextForMoodle, editQuestionUrl, fields, post, readForm, serialize, worksheetUrl } from "./audit-berakhot-review.mjs";

const output = path.resolve("output/qa/live/berakhot-review-remaining-2026-09-10");
const targets = [
  { cmid: 1843923, id: 3379601 },
  { cmid: 1843923, id: 3379606, addFalse: true },
  { cmid: 1843920, id: 3379647 },
];
const feedback = "<p>לא נורא, תצליח יותר בשאלה הבאה.</p>";
const save = (name, value) => {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2));
};
const value = (entries, name) => entries.find(f => f.name === name)?.value ?? "";
const normalized = text => text.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const protectedFields = entries => entries.filter(f => !/^subquestions\[|^subanswers\[|^incorrectfeedback\[/.test(f.name))
  .map(f => ({ name: f.name, value: ["radio", "checkbox"].includes(f.type) ? f.checked : normalized(f.value) }));
const pairs = entries => entries.filter(f => /^subquestions\[\d+\]\[text\]$/.test(f.name) && f.value)
  .map(f => ({ prompt: normalized(f.value), answer: value(entries, `subanswers[${f.name.match(/\d+/)[0]}]`) }));
const choices = entries => [...new Set(entries.filter(f => /^subanswers\[\d+\]$/.test(f.name) && f.value).map(f => f.value))].sort();
const layout = snapshot => snapshot.questions.map(q => ({ slot: q.slotId, name: q.questionName, page: q.pageLabel, order: q.order, type: q.questionType }));
const context = await contextForMoodle();
const results = [];
try {
  for (const target of targets) {
    const source = JSON.parse(fs.readFileSync(`output/qa/live/berakhot-review-2026-09-10/question-${target.id}-current.json`));
    const initial = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(target.cmid) });
    const question = initial.questions.filter(q => q.questionName === source.questionName);
    assert.equal(question.length, 1);
    let form = await readForm(context, editQuestionUrl(target.cmid, question[0].questionId));
    const before = fields(form);
    const beforeContent = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(target.cmid) });
    assert.deepEqual(pairs(before), pairs(source.fields), "The matching prompts or correct answers changed since the audit");
    assert.deepEqual(protectedFields(before), protectedFields(source.fields), "Untargeted question settings changed since the audit");
    const expectedChoices = [...new Set([...choices(source.fields), ...(target.addFalse ? ["לא נכון"] : [])])].sort();
    if (value(before, "incorrectfeedback[text]") === feedback && value(before, "subanswers[2]") && choices(before).join() === expectedChoices.join()) {
      results.push({ ...target, questionId: question[0].questionId, slotId: question[0].slotId, alreadyApplied: true, choices: expectedChoices });
      save("matching-verified.json", results);
      continue;
    }
    save(`question-${target.id}-before.json`, { question: question[0], fields: before });
    save(`worksheet-${target.cmid}-before.json`, { questions: initial, content: beforeContent });
    if (!process.argv.includes("--apply")) {
      console.log(JSON.stringify({ ...target, action: target.addFalse ? "add-opposite-choice" : "blank-duplicate-answer-compatibility-row", pairs: pairs(before).length }));
      continue;
    }
    // Ask Moodle to expand its own form, keeping its editor draft IDs and hidden fields.
    const expand = serialize(form);
    expand.delete("submitbutton");
    const add = form.querySelector("[name='addanswers']");
    assert.ok(add);
    expand.set("addanswers", add.value);
    const expandedResponse = await context.post(form.action, { data: expand.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    assert.ok(expandedResponse.ok());
    const expandedDoc = new JSDOM(await expandedResponse.text(), { url: expandedResponse.url() }).window.document;
    form = expandedDoc.querySelector("textarea[name='questiontext[text]']")?.closest("form");
    assert.ok(form);
    assert.deepEqual(pairs(fields(form)), pairs(before));
    const thirdAnswer = form.querySelector("[name='subanswers[2]']");
    const thirdPrompt = form.querySelector("[name='subquestions[2][text]']");
    assert.ok(thirdAnswer && thirdPrompt && !thirdPrompt.value && !thirdAnswer.value);
    // Moodle deduplicates answer-only rows; a repeated answer adds no student-visible item.
    thirdAnswer.value = target.addFalse ? "לא נכון" : value(before, "subanswers[0]");
    form.querySelector("[name='incorrectfeedback[text]']").value = feedback;
    const response = await context.post(form.action, { data: serialize(form).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120_000 });
    assert.ok(response.ok());
    const doc = new JSDOM(await response.text()).window.document;
    assert.ok(!doc.querySelector("textarea[name='questiontext[text]']"), "Moodle rejected the expanded matching form");
    const current = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(target.cmid) });
    assert.deepEqual(layout(current), layout(initial));
    const updated = current.questions.find(q => q.slotId === question[0].slotId);
    const after = fields(await readForm(context, editQuestionUrl(target.cmid, updated.questionId)));
    assert.deepEqual(pairs(after), pairs(before));
    assert.deepEqual(choices(after), expectedChoices);
    assert.deepEqual(protectedFields(after), protectedFields(before));
    assert.equal(value(after, "incorrectfeedback[text]"), feedback);
    const afterContent = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(target.cmid) });
    assert.deepEqual(afterContent.contentPages, beforeContent.contentPages);
    save(`question-${target.id}-after.json`, { question: updated, fields: after });
    results.push({ ...target, questionId: updated.questionId, slotId: updated.slotId, promptsAndCorrectAnswersPreserved: true, contentPreserved: true, choices: expectedChoices });
    save("matching-verified.json", results);
    console.log(JSON.stringify(results.at(-1)));
  }
} finally { await context.dispose(); }
