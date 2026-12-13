import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, editQuestionUrl } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN is required");
const cmid = Number(process.env.BERAKHOT_AUDIT_CMID ?? 1843919);
assert.ok([1843923, 1843919, 1843920, 1843921, 1843922, 1844144].includes(cmid), "Audit is restricted to the six Berakhot worksheets");
const out = path.resolve(process.env.BERAKHOT_LESSON2_AUDIT_DIR ?? "output/qa/live/berakhot-lesson2-september17-2026-09-22");
fs.mkdirSync(out, { recursive: true });
const stage = process.argv.includes("--after") ? "after" : "before";
const snapshotPath = path.join(out, `${stage}.json`);
assert.ok(!fs.existsSync(snapshotPath), "Do not overwrite an existing audit snapshot");
const clean = node => node?.textContent?.replace(/\s+/gu, " ").trim();
const summarizeFields = form => fields(form).filter(f => !/passw|secret/i.test(f.name)).map(({ options, ...f }) => f);
const context = await contextForMoodle();
async function getDoc(url) {
  const response = await context.get(url, { timeout: 120000 });
  assert.ok(response.ok());
  assert.equal(new URL(response.url()).origin, origin);
  return new JSDOM(await response.text(), { url: response.url() }).window.document;
}
try {
  const edit = await getDoc(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  const slots = [];
  let page;
  for (const node of edit.querySelectorAll("li.page,li.slot")) {
    if (node.classList.contains("page")) { page = node.id; continue; }
    const qid = new URL(node.querySelector(".activityinstance a").href).searchParams.get("id");
    const preview = node.querySelector("a.preview").href;
    const question = { slot: node.id, page, qid, name: clean(node.querySelector(".questionname")),
      type: [...node.classList].find(c => c.startsWith("qtype_")), preview,
      maxmark: new URL(preview).searchParams.get("maxmark"),
      fields: summarizeFields(await readForm(context, editQuestionUrl(cmid, qid))) };
    slots.push(question);
    console.log(JSON.stringify({ ...question, fields: undefined }));
  }
  const content = [];
  const list = await getDoc(`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  for (const a of list.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")) {
    const id = new URL(a.href).searchParams.get("id");
    if (content.some(p => p.id === id)) continue;
    const doc = await getDoc(a.href);
    const html = doc.querySelector("[name='html_editor[text]']").value;
    const name = doc.querySelector("[name='additionalcontentname']").value;
    content.push({ id, url: a.href, name, html });
    console.log(JSON.stringify({ contentId: id, name, text: clean(new JSDOM(html).window.document.body) }));
  }
  const connections = [];
  for (const a of edit.querySelectorAll("a[href*='connect.php']")) {
    const page = new URL(a.href).searchParams.get("page");
    if (connections.some(p => p.page === page)) continue;
    const doc = await getDoc(a.href);
    connections.push({ page, contentId: doc.querySelector("[name='contents']").value });
  }
  const form = await readForm(context, `${origin}/course/modedit.php?update=${cmid}&return=1`);
  assert.equal(form.querySelector("[name='course']").value, "16845");
  const settings = summarizeFields(form);
  fs.writeFileSync(snapshotPath, JSON.stringify({ cmid, slots, content, connections, settings }, null, 2));
  console.log(JSON.stringify({ stage, questions: slots.length, contentPages: content.length, connections,
    settings: settings.filter(f => /behav|redo|^attempts$|correctness|feedback/.test(f.name)) }));
} finally { await context.dispose(); }
