import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, editQuestionUrl, post, worksheetUrl, targets } from "./audit-berakhot-review.mjs";

const output = path.resolve("output/qa/live/berakhot-answer-tables-2026-09-10");
fs.mkdirSync(output, { recursive: true });
const save = (name, data) => fs.writeFileSync(path.join(output, name), JSON.stringify(data, null, 2));
const clean = value => new JSDOM(value).window.document.body.textContent.replace(/\s+/gu, " ").trim();
const summary = [];
for (const [i, cmid] of targets.entries()) {
  const questions = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
  const content = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(cmid) });
  save(`lesson-${i + 1}-before.json`, { questions, content });
  const context = await contextForMoodle();
  try {
    const response = await context.get(worksheetUrl(cmid));
    const doc = new JSDOM(await response.text(), { url: response.url() }).window.document;
    for (const question of questions.questions.filter(q => /qtype_essay/.test(q.questionType))) {
      const form = await readForm(context, editQuestionUrl(cmid, question.questionId));
      const current = fields(form);
      const get = name => current.find(f => f.name === name)?.value ?? "";
      const template = get("responsetemplate[text]");
      const entry = { ...question, cmid, lesson: i + 1, fields: current };
      if (template.trim()) {
        const previewUrl = doc.getElementById(`slot-${question.slotId}`).querySelector("a.preview").href;
        const previewResponse = await context.get(previewUrl);
        const preview = new JSDOM(await previewResponse.text()).window.document;
        entry.preview = [...preview.querySelectorAll(".que textarea")].map(e => ({ name: e.name, value: e.value, rows: e.rows }));
        entry.previewText = clean(preview.querySelector(".que")?.innerHTML ?? "");
      }
      save(`question-${question.questionId}-before.json`, entry);
      const item = { lesson: i + 1, id: question.questionId, name: question.questionName, format: get("responseformat"),
        templateText: clean(template), table: /<table\b/iu.test(template), previewTable: entry.preview?.some(t => /<table\b/iu.test(t.value)),
        instruction: clean(get("questiontext[text]")).slice(0, 400) };
      summary.push(item);
      if (template.trim()) console.log(JSON.stringify(item));
    }
  } finally { await context.dispose(); }
  save("audit-summary.json", summary);
  console.log(`lesson ${i + 1}: essay forms audited`);
}
