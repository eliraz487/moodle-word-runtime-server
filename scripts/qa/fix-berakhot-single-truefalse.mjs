import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { contextForMoodle, editQuestionUrl, fields, post, readForm, worksheetUrl } from "./audit-berakhot-review.mjs";

const output = path.resolve("output/qa/live/berakhot-review-remaining-2026-09-10");
const cmid = 1843921;
const oldId = 3379663;
const get = (entries, name) => entries.find(f => f.name === name)?.value ?? "";
const save = (name, data) => {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, name), JSON.stringify(data, null, 2));
};
const read = name => JSON.parse(fs.readFileSync(path.join(output, name)));
const layout = q => ({ name: q.questionName, page: q.pageLabel, order: q.order });
const list = () => post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
const content = () => post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(cmid) });
const context = await contextForMoodle();
try {
  const current = await list();
  const old = current.questions.find(q => q.questionId === oldId);
  const baselinePath = path.join(output, "single-truefalse-before.json");
  if (!fs.existsSync(baselinePath)) {
    assert.ok(old, "Original question is not on the worksheet; stop for inspection");
    const originalFields = fields(await readForm(context, editQuestionUrl(cmid, oldId)));
    save("single-truefalse-before.json", { questions: current, content: await content(), fields: originalFields });
  }
  const baseline = read("single-truefalse-before.json");
  const original = baseline.questions.questions.find(q => q.questionId === oldId);
  assert.ok(original);
  assert.equal(get(baseline.fields, "subanswers[0]"), "לא נכון");
  assert.equal(baseline.fields.filter(f => /^subquestions\[\d+\]\[text\]$/.test(f.name) && f.value).length, 1);
  const promptDoc = new JSDOM(get(baseline.fields, "questiontext[text]"));
  const instruction = promptDoc.window.document.querySelector("strong")?.nextElementSibling;
  assert.ok(instruction && instruction.tagName === "DIV");
  const statement = promptDoc.window.document.createElement("p");
  statement.innerHTML = get(baseline.fields, "subquestions[0][text]");
  instruction.append(statement);
  const questionText = promptDoc.window.document.body.innerHTML;
  const expectedMark = Number(get(baseline.fields, "defaultmark"));
  assert.ok(expectedMark > 0);
  const replacements = current.questions.filter(q => q.questionName === original.questionName && q.questionType === "qtype_multichoice");
  assert.ok(replacements.length <= 1, "More than one replacement exists");
  let replacement = replacements[0];
  if (!process.argv.includes("--apply")) {
    console.log(JSON.stringify({ action: "replace-single-statement-matching-with-binary-choice", cmid, oldId, name: original.questionName, page: original.pageLabel, defaultMark: expectedMark, existingReplacement: replacement?.questionId }));
  } else {
    if (!replacement) {
      assert.ok(old);
      const originalNow = fields(await readForm(context, editQuestionUrl(cmid, oldId)));
      assert.deepEqual(originalNow, baseline.fields, "The original question was edited since the backup");
      const fieldValues = {
        idnumber: `${get(baseline.fields, "idnumber")}_binary`,
        single: "1", shuffleanswers: "0", answernumbering: "none", showstandardinstruction: "0",
        "answer[0][text]": "נכון", "fraction[0]": "0.0",
        "answer[1][text]": "לא נכון", "fraction[1]": "1.0",
        "incorrectfeedback[text]": "<p>לא נורא, תצליח יותר בשאלה הבאה.</p>",
      };
      for (const name of ["generalfeedback[text]", "correctfeedback[text]", "partiallycorrectfeedback[text]", "penalty", "hint[0][text]", "hint[1][text]"]) {
        fieldValues[name] = get(baseline.fields, name);
      }
      const created = await post("moodle-worksheet-questions/create", {
        worksheetUrl: worksheetUrl(cmid), addonPage: 3, questionType: "multichoice",
        questionName: original.questionName, questionText, defaultMark: expectedMark, fieldValues,
      });
      assert.equal(created.createdQuestions.length, 1);
      replacement = created.createdQuestions[0];
      save("single-truefalse-created.json", replacement);
    }
    const newFields = fields(await readForm(context, editQuestionUrl(cmid, replacement.questionId)));
    assert.equal(get(newFields, "questiontext[text]"), questionText);
    assert.equal(get(newFields, "single"), "1");
    assert.equal(Number(get(newFields, "defaultmark")), expectedMark);
    assert.equal(get(newFields, "answer[0][text]"), "נכון");
    assert.equal(get(newFields, "answer[1][text]"), "לא נכון");
    assert.equal(Number(get(newFields, "fraction[0]")), 0);
    assert.equal(Number(get(newFields, "fraction[1]")), 1);
    assert.equal(newFields.filter(f => /^hint\[\d+\]\[text\]$/.test(f.name) && f.value).length, 1);
    for (const name of ["generalfeedback[text]", "correctfeedback[text]", "partiallycorrectfeedback[text]", "penalty", "hint[0][text]"]) {
      assert.equal(get(newFields, name), get(baseline.fields, name));
    }
    if (old) {
      const editResponse = await context.get(worksheetUrl(cmid));
      const html = await editResponse.text();
      const doc = new JSDOM(html, { url: editResponse.url() }).window.document;
      const oldNode = doc.getElementById(`slot-${original.slotId}`);
      const removeUrl = oldNode?.querySelector("a[data-action='delete']")?.href;
      assert.ok(removeUrl);
      const config = JSON.parse(html.match(/init_resource_toolbox\((\{.*?\})\);/)[1]);
      const sectionId = oldNode.closest("li.section")?.id.replace("section-", "");
      assert.ok(sectionId);
      const moveResponse = await context.post(new URL(config.ajaxurl, editResponse.url()).href, { form: {
        sesskey: new URL(removeUrl).searchParams.get("sesskey"), courseid: config.courseid,
        moeworksheetsid: config.moeworksheetsid, class: "resource", field: "move",
        id: String(replacement.slotId), previousid: String(original.slotId), page: "3", sectionId,
      } });
      assert.ok(moveResponse.ok());
      const moveResult = await moveResponse.json();
      assert.ok(!moveResult.error);
      const moved = await list();
      const oldIndex = moved.questions.findIndex(q => q.slotId === original.slotId);
      assert.equal(moved.questions[oldIndex + 1]?.slotId, replacement.slotId, "The replacement is not next to its original");
      assert.equal(moved.questions[oldIndex + 1].pageLabel, original.pageLabel);
      // Remove only the worksheet reference; retain the old bank question and its attempt history.
      await post("moodle-worksheet-questions/delete", { worksheetUrl: worksheetUrl(cmid), slotIds: [original.slotId] });
    }
    const after = await list();
    assert.deepEqual(after.questions.map(layout), baseline.questions.questions.map(layout));
    for (const q of baseline.questions.questions.filter(q => q.questionId !== oldId)) {
      assert.deepEqual(after.questions.find(a => a.slotId === q.slotId), q, "An unrelated question changed");
    }
    const afterContent = await content();
    assert.deepEqual(afterContent.contentPages, baseline.content.contentPages);
    const active = after.questions.find(q => q.questionName === original.questionName);
    assert.equal(active.questionId, replacement.questionId);
    save("single-truefalse-verified.json", { cmid, original, replacement: active, fields: newFields, questions: after, content: afterContent,
      preserved: { instruction: true, statement: true, correctAnswer: true, grade: true, page: true, order: true, contentPages: true, otherQuestions: true } });
    console.log(JSON.stringify({ cmid, oldId, questionId: active.questionId, slotId: active.slotId, count: after.questionCount, preserved: "page, order, content, statement, correct answer, grade and other questions" }));
  }
} finally { await context.dispose(); }
