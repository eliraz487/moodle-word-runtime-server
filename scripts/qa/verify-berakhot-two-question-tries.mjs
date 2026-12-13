import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, editQuestionUrl } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN is required");
const out = path.resolve(process.env.MOODLE_TRIES_AUDIT_DIR ?? "output/qa/live/berakhot-two-question-tries-2026-09-14");
const reports = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
assert.equal(reports.length, 6);
assert.ok(reports.every(r => r.verified));
const context = await contextForMoodle();
const clean = value => new JSDOM(value).window.document.body.textContent.replace(/\s+/gu, " ").trim();
const results = [];
const sampled = new Set();
async function responseDoc(response) {
  assert.ok(response.ok());
  assert.equal(new URL(response.url()).origin, origin);
  assert.equal(new URL(response.url()).pathname, "/question/bank/previewquestion/preview.php");
  return new JSDOM(await response.text(), { url: response.url() }).window.document;
}
async function submitPreview(button) {
  assert.ok(button && !button.disabled, "Expected a usable preview action");
  const form = button.closest("form");
  assert.equal(new URL(form.action).origin, origin);
  assert.equal(new URL(form.action).pathname, "/question/bank/previewquestion/preview.php", "Never submit a real student attempt");
  const values = new URLSearchParams();
  for (const input of form.querySelectorAll("input[name],select[name],textarea[name]")) {
    if (input.disabled || ["submit", "button", "reset", "file"].includes(input.type)) continue;
    if (["radio", "checkbox"].includes(input.type) && !input.checked) continue;
    values.append(input.name, input.value);
  }
  values.set(button.name, button.value);
  return responseDoc(await context.post(form.action, { data: values.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }));
}
try {
  for (const report of reports) {
    for (const q of report.questions) {
      const url = new URL(q.previewUrl);
      assert.equal(url.origin, origin);
      assert.equal(url.searchParams.get("behaviour"), "interactive");
      let doc = await responseDoc(await context.get(url.href));
      assert.match(clean(doc.querySelector(".que .info").innerHTML), /נסיונות מותרים\s*:\s*2/u, `${q.qid}: runtime must allow two attempts`);
      const result = { cmid: report.cmid, questionId: q.qid, type: q.type, allowedAttempts: 2 };
      const sample = /qtype_(gapfill|match|multichoice)$/.test(q.type)
        && (!sampled.has(q.type) || report.cmid === 1843919 && /שאלה (3|5) \(/u.test(q.name));
      if (sample) {
        sampled.add(q.type);
        const qfields = fields(await readForm(context, editQuestionUrl(report.cmid, q.qid)));
        const answer = name => qfields.find(f => f.name === name)?.value ?? "";
        const matchAnswers = qfields.filter(f => /^subquestions\[\d+\]\[text\]$/.test(f.name) && clean(f.value))
          .map(f => ({ prompt: clean(f.value), answer: clean(answer(`subanswers[${f.name.match(/\d+/)[0]}]`)) }));
        const incorrectChoice = qfields.find(f => /^answer\[\d+\]\[text\]$/.test(f.name)
          && clean(f.value) && Number(answer(`fraction[${f.name.match(/\d+/)[0]}]`)) <= 0);
        const wrong = d => {
          const question = d.querySelector(".que");
          if (q.type === "qtype_match") {
            const selects = [...question.querySelectorAll("select")];
            assert.equal(selects.length, matchAnswers.length);
            selects.forEach(s => {
              const prompt = clean(s.closest("tr").querySelector("td").innerHTML);
              const correct = matchAnswers.find(a => a.prompt === prompt)?.answer;
              assert.ok(correct, "Match the visible prompt, not its shuffled row index");
              const o = [...s.options].find(o => o.value !== "0" && o.value && clean(o.textContent) !== correct);
              assert.ok(o);
              s.value = o.value;
            });
          } else if (q.type === "qtype_gapfill") {
            const inputs = [...question.querySelectorAll("input[type='text']")];
            const selects = [...question.querySelectorAll("select")];
            assert.ok(inputs.length || selects.length);
            for (const input of inputs) input.value = "QA incorrect response";
            for (const select of selects) select.value = [...select.options].find(o => o.value)?.value;
          } else {
            assert.ok(incorrectChoice);
            const expected = clean(incorrectChoice.value);
            const control = [...question.querySelectorAll("input[type='radio'],input[type='checkbox']")]
              .find(i => {
                const label = d.getElementById(i.getAttribute("aria-labelledby"))
                  ?? [...question.querySelectorAll("label")].find(l => l.htmlFor === i.id);
                return label && clean(label.innerHTML).endsWith(expected);
              });
            assert.ok(control, "Could not identify an incorrect choice from its visible label");
            control.checked = true;
          }
        };
        wrong(doc);
        doc = await submitPreview(doc.querySelector(".que [name$='_-submit']"));
        assert.ok(doc.querySelector(".que [name$='_-tryagain']:not([disabled])"), "Expected exactly one retry after a wrong answer");
        const firstText = clean(doc.querySelector(".que").innerHTML);
        doc = await submitPreview(doc.querySelector(".que [name$='_-tryagain']"));
        wrong(doc);
        doc = await submitPreview(doc.querySelector(".que [name$='_-submit']"));
        const finalText = clean(doc.querySelector(".que").innerHTML);
        assert.equal(doc.querySelectorAll(".que [name$='_-tryagain']:not([disabled]),.que [name$='_-submit']:not([disabled])").length, 0, "A third response must not be possible");
        result.secondAttemptAllowed = true;
        result.thirdAttemptBlocked = true;
        fs.writeFileSync(path.join(out, `preview-${q.qid}.json`), JSON.stringify({ ...result, firstText, finalText }, null, 2));
        console.log(JSON.stringify(result));
      }
      results.push(result);
      fs.writeFileSync(path.join(out, "native-preview-verification.json"), JSON.stringify(results, null, 2));
    }
    console.log(`${report.cmid}: all ${report.questions.length} native previews show two tries`);
  }
  console.log(JSON.stringify({ checked: results.length, endToEndSamples: results.filter(r => r.thirdAttemptBlocked).length }));
} finally { await context.dispose(); }
