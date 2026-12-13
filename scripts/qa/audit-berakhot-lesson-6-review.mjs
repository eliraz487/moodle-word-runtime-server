import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, post, worksheetUrl, fields, readForm, editQuestionUrl } from "./audit-berakhot-review.mjs";

export const output = path.resolve("output/qa/live/berakhot-lesson-6-review-2026-09-10");
export const cmid = 1844144;
export const origin = "https://artzi.lms.education.gov.il";
export const read = name => JSON.parse(fs.readFileSync(path.join(output, name)));
export const save = (name, value) => {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2));
};

if (process.argv.includes("--audit-lesson6")) {
  const questions = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
  const content = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(cmid) });
  assert.equal(questions.questionCount, 26);
  save("before.json", { questions, content });
  const context = await contextForMoodle();
  try {
    const associations = [];
    for (let page = 1; page <= 9; page++) {
      const response = await context.get(`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${page}`);
      assert.equal(new URL(response.url()).origin, origin);
      const doc = new JSDOM(await response.text(), { url: response.url() }).window.document;
      const form = doc.querySelector("select[name='contents']")?.closest("form");
      assert.ok(form, `Connect form missing for page ${page}`);
      associations.push({ page, fields: fields(form) });
    }
    save("associations-before.json", associations);
    for (const q of questions.questions) {
      const form = await readForm(context, editQuestionUrl(cmid, q.questionId));
      save(`question-${q.questionId}-before.json`, { ...q, fields: fields(form) });
      console.log(`Backed up lesson 6 question ${q.order}/26`);
    }
    const response = await context.get(worksheetUrl(cmid));
    fs.writeFileSync(path.join(output, "edit-before.html"), await response.text());
  } finally { await context.dispose(); }
}

if (process.argv.includes("--summary-lesson6")) {
  console.log(JSON.stringify(read("associations-before.json")));
  const before = read("before.json");
  for (const p of before.content.contentPages) {
    const doc = new JSDOM(p.contentHtml).window.document;
    console.log(JSON.stringify({ id: p.contentId, name: p.contentName, nodes: [...doc.body.children].map(e => ({ tag: e.tagName, class: e.className, text: e.textContent.trim().slice(0,160), length: e.outerHTML.length })), media: [...doc.querySelectorAll("iframe,img,a")].map(e=>({tag:e.tagName,src:e.getAttribute("src"),href:e.getAttribute("href"),text:e.textContent,alt:e.getAttribute("alt")})) }));
  }
  for (const q of before.questions.questions) {
    const data = read(`question-${q.questionId}-before.json`);
    const html = data.fields.find(f=>f.name==="questiontext[text]")?.value ?? "";
    console.log(JSON.stringify({ id:q.questionId, name:q.questionName, text:new JSDOM(html).window.document.body.textContent, template:data.fields.find(f=>f.name==="responsetemplate[text]")?.value, markerFields:q.questionType.includes("moemarker") ? data.fields.filter(f=>!f.name.includes("questiontext")) : undefined }));
  }
}
