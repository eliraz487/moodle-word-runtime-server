import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { contextForMoodle, fields, readForm, editQuestionUrl, post, worksheetUrl, targets } from "./audit-berakhot-review.mjs";

const output = path.resolve("output/qa/live/berakhot-review-remaining-2026-09-10");
const save = (name, value) => fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2));
const read = name => JSON.parse(fs.readFileSync(path.join(output, name)));
const repaired = [
  ...read("matching-verified.json").map(q => ({ cmid: q.cmid, questionId: q.questionId, slotId: q.slotId })),
  { cmid: 1843921, ...read("single-truefalse-verified.json").replacement },
];
const context = await contextForMoodle();
const clean = value => new JSDOM(value).window.document.body.textContent.replace(/\s+/gu, " ").trim();
const results = [];
async function responseDoc(response) {
  assert.ok(response.ok());
  assert.equal(new URL(response.url()).origin, new URL(worksheetUrl(1)).origin);
  return new JSDOM(await response.text(), { url: response.url() }).window.document;
}
async function submitPreview(button) {
  assert.ok(button && !button.disabled, "Expected a usable preview action");
  const form = button.closest("form");
  assert.ok(form);
  assert.equal(new URL(form.action).pathname, "/question/bank/previewquestion/preview.php", "Never submit a real student attempt");
  const values = new URLSearchParams();
  for (const input of form.querySelectorAll("input[name],select[name],textarea[name]")) {
    if (input.disabled || ["submit", "button", "reset", "file"].includes(input.type)) continue;
    if (["radio", "checkbox"].includes(input.type) && !input.checked) continue;
    values.append(input.name, input.value);
  }
  values.set(button.name, button.value);
  return responseDoc(await context.post(form.action, { form: Object.fromEntries(values) }));
}
try {
  for (const q of repaired) {
    const edit = await responseDoc(await context.get(worksheetUrl(q.cmid)));
    const url = new URL(edit.getElementById(`slot-${q.slotId}`).querySelector("a.preview").href);
    url.searchParams.set("feedback", "1");
    url.searchParams.set("rightanswer", "1");
    let preview = await responseDoc(await context.get(url.href));
    const original = preview.querySelector(".que");
    assert.ok(original);
    assert.match(clean(original.innerHTML), /נסיונות מותרים\s*:\s*2/u);
    const questionFields = fields(await readForm(context, editQuestionUrl(q.cmid, q.questionId)));
    const expectedAnswers = questionFields.filter(f => /^subquestions\[\d+\]\[text\]$/.test(f.name) && f.value)
      .map(f => questionFields.find(a => a.name === `subanswers[${f.name.match(/\d+/u)[0]}]`).value);
    const selectCount = preview.querySelectorAll(".que select").length;
    assert.equal(selectCount, expectedAnswers.length, "No hidden compatibility row should appear to students");
    const selectOptions = [...preview.querySelectorAll(".que select")].map(s => [...s.options].filter(o => o.value !== "0").map(o => o.textContent));
    for (const choices of selectOptions) assert.equal(choices.length, new Set(choices).size, "No duplicate choice should appear");
    const wrong = doc => {
      if (expectedAnswers.length) {
        [...doc.querySelectorAll(".que select")].forEach((select, index) => {
          const option = [...select.options].find(o => o.value !== "0" && clean(o.textContent) !== clean(expectedAnswers[index]));
          assert.ok(option, "Every statement must allow an incorrect response");
          select.value = option.value;
        });
      } else {
        const radio = doc.querySelector(".que input[type='radio'][value='0']");
        assert.ok(radio);
        radio.checked = true;
      }
    };
    wrong(preview);
    preview = await submitPreview(preview.querySelector(".que [name$='_-submit']"));
    save(`preview-${q.questionId}-first.json`, { text: clean(preview.querySelector(".que").innerHTML) });
    assert.match(preview.querySelector(".que").textContent, /נסו שוב/u);
    preview = await submitPreview(preview.querySelector(".que [name$='_-tryagain']"));
    wrong(preview);
    preview = await submitPreview(preview.querySelector(".que [name$='_-submit']"));
    const finalText = clean(preview.querySelector(".que").innerHTML);
    save(`preview-${q.questionId}-final.json`, { text: finalText });
    assert.match(finalText, /לא נורא, תצליח יותר בשאלה הבאה/u);
    assert.equal(preview.querySelectorAll(".que [name$='_-tryagain']:not([disabled]),.que [name$='_-submit']:not([disabled])").length, 0);
    const result = { ...q, visibleMatchingRows: selectCount, choices: selectOptions, allowedAttempts: 2, retryAfterFirstWrong: true, finalFeedback: true, noThirdAttempt: true };
    results.push(result);
    save("native-preview-verified.json", results);
    console.log(JSON.stringify(result));
  }
  const worksheets = [];
  for (const [index, cmid] of targets.entries()) {
    const prefix = `output/qa/live/berakhot-review-2026-09-10/lesson-${index + 1}`;
    const before = JSON.parse(fs.readFileSync(`${prefix}-questions-verified.json`));
    const contentBefore = JSON.parse(fs.readFileSync(`${prefix}-content-verified.json`));
    const after = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
    const contentAfter = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(cmid) });
    assert.equal(after.questionCount, before.questionCount);
    for (const [i, old] of before.questions.entries()) {
      const updated = after.questions[i];
      assert.equal(updated.questionName, old.questionName);
      assert.equal(updated.order, old.order);
      assert.equal(updated.pageLabel, old.pageLabel);
      if (old.questionId !== 3379663) {
        assert.equal(updated.slotId, old.slotId);
        assert.equal(updated.questionType, old.questionType);
      }
    }
    assert.deepEqual(contentAfter.contentPages, contentBefore.contentPages);
    save(`lesson-${index + 1}-questions-verified.json`, after);
    save(`lesson-${index + 1}-content-verified.json`, contentAfter);
    worksheets.push({ lesson: index + 1, cmid, questions: after.questionCount, contentPages: contentAfter.contentCount, orderAndPagesPreserved: true, contentPreserved: true });
  }
  save("final-verification.json", { previews: results, worksheets });
  console.log(JSON.stringify(worksheets));
} finally { await context.dispose(); }
