import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const api = process.env.QA_BASE_API ?? "http://127.0.0.1:3013";
const origin = process.env.MOODLE_ORIGIN ?? "https://artzi.lms.education.gov.il";
export const output = path.resolve(process.env.BERAKHOT_REVIEW_OUTPUT ?? "output/qa/live/berakhot-review-2026-09-10");
export const targets = [1843923, 1843919, 1843920, 1843921, 1843922, 1844144];
export function save(name, value) {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2));
}
export async function post(endpoint, value) {
  const response = await fetch(`${api}/render/${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value), signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) throw new Error(`API ${endpoint}: HTTP ${response.status}`);
  return response.json();
}
export const worksheetUrl = cmid => `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`;
export async function contextForMoodle() {
  return request.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json" });
}
export async function readForm(context, url) {
  const response = await context.get(url, { timeout: 120_000 });
  if (!response.ok() || new URL(response.url()).origin !== origin) throw new Error(`Moodle form unavailable: HTTP ${response.status()}`);
  const doc = new JSDOM(await response.text(), { url: response.url() }).window.document;
  const form = doc.querySelector("textarea[name='questiontext[text]']")?.closest("form")
    ?? Array.from(doc.querySelectorAll("form")).find(f => f.querySelector("input[name='name']") && f.querySelector("input[name='update']"));
  if (!form) throw new Error(`Editable form missing: ${new URL(url).pathname}`);
  return form;
}
export function fields(form) {
  return Array.from(form.querySelectorAll("input[name],textarea[name],select[name]"))
    .filter(e => !["hidden", "file", "password", "submit", "button", "reset"].includes(e.type))
    .map(e => ({ name: e.name, type: e.type, value: e.value, ...(["checkbox", "radio"].includes(e.type) ? { checked: e.checked } : {}), ...(e.tagName === "SELECT" ? { options: Array.from(e.options).map(o => ({ value: o.value, label: o.textContent })) } : {}) }));
}
export function serialize(form) {
  const params = new URLSearchParams();
  for (const e of form.querySelectorAll("input[name],textarea[name],select[name]")) {
    if (!e.name || e.disabled || ["button", "file", "reset"].includes(e.type)) continue;
    if (["checkbox", "radio"].includes(e.type) && !e.checked) continue;
    if (e.type === "submit" && e.name !== "submitbutton") continue;
    if (e.tagName === "SELECT" && e.multiple) {
      for (const o of e.selectedOptions) params.append(e.name, o.value);
    } else params.append(e.name, e.value);
  }
  if (!params.has("submitbutton")) params.set("submitbutton", "שמירת שינויים");
  return params;
}
export const editQuestionUrl = (cmid, id) => `${origin}/question/bank/editquestion/question.php?cmid=${cmid}&id=${id}&returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${cmid}`)}`;

async function audit() {
  for (const [index, cmid] of targets.entries()) {
    const n = index + 1;
    const questions = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
    save(`lesson-${n}-questions-current.json`, questions);
    const content = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(cmid) });
    save(`lesson-${n}-content-current.json`, content);
    const context = await contextForMoodle();
    try {
      const form = await readForm(context, `${origin}/course/modedit.php?update=${cmid}&return=1`);
      save(`lesson-${n}-settings-current.json`, fields(form));
      for (const q of questions.questions) {
        const qform = await readForm(context, editQuestionUrl(cmid, q.questionId));
        save(`question-${q.questionId}-current.json`, { ...q, cmid, lessonNumber: n, fields: fields(qform) });
        console.log(`lesson ${n}: question ${q.order}/${questions.questionCount} audited`);
      }
    } finally { await context.dispose(); }
  }
}
if (process.argv.includes("--audit")) await audit();
if (process.argv.includes("--summary")) {
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const contentFile = path.join(output, `lesson-${n}-content-current.json`);
    if (!fs.existsSync(contentFile)) continue;
    for (const p of JSON.parse(fs.readFileSync(contentFile)).contentPages) {
      const doc = new JSDOM(p.contentHtml).window.document;
      console.log(JSON.stringify({ lesson: n, contentId: p.contentId, name: p.contentName,
        text: doc.body.textContent.replace(/\s+/g, " ").slice(0, 220),
        media: Array.from(doc.querySelectorAll("img,iframe")).map(e => ({ tag: e.tagName, alt: e.getAttribute("alt"), src: e.getAttribute("src")?.slice(0, 140) })),
      }));
    }
    const settings = JSON.parse(fs.readFileSync(path.join(output, `lesson-${n}-settings-current.json`)));
    console.log("SETTINGS", n, settings.filter(f => /behav|redo|^attempts$|rightanswer|correctness|feedback/.test(f.name)).map(({options,...f}) => f));
    const parsed = JSON.parse(fs.readFileSync(`output/qa/live/berakhot-moe-marker-separated-2026-09-02/live/lesson-${n}-migrated.json`));
    for (const p of parsed.pages) for (const q of p.questions) {
      if (q.raw?.responseTemplateHtml?.includes("<table")) console.log("SOURCE TABLE", n, p.pageNumber, q.questionNumber, q.questionText, q.raw.responseTemplateHtml);
    }
  }
  for (const file of fs.readdirSync(output).filter(f => /^question.*current.json$/.test(f))) {
    const q = JSON.parse(fs.readFileSync(path.join(output, file)));
    if (q.lessonNumber === 2 && /שאלה (5|7|13)\b/.test(q.questionName)) {
      console.log("REVIEW QUESTION", q.questionId, q.questionName, q.fields.filter(f => /questiontext|subquestion|subanswer|answer\[|fraction\[|responsetemplate/.test(f.name)).map(({options,...f}) => f));
    }
  }
}
