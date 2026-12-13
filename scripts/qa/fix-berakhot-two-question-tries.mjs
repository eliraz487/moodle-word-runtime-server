import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize, targets, editQuestionUrl } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN is required");
const out = path.resolve(process.env.MOODLE_TRIES_AUDIT_DIR ?? "output/qa/live/berakhot-two-question-tries-2026-09-14");
fs.mkdirSync(out, { recursive: true });
const apply = process.argv.includes("--apply");
const save = (name, value) => fs.writeFileSync(path.join(out, name), JSON.stringify(value, null, 2));
const norm = value => value.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clean = node => node?.textContent?.replace(/\s+/gu, " ").trim() ?? "";
const closed = type => /^qtype_(match|gapfill|multichoice|ordering|wordselect|ddwtos|truefalse|shortanswer|numerical)$/.test(type);
const hintField = name => /^hint\[\d+\]|^hint(clearwrong|shownumcorrect|options)\[\d+\]/.test(name);
const normalizedFields = (form, except = () => false) => fields(form).filter(f => !except(f.name) && !/passw|secret|token/i.test(f.name))
  .map(f => [f.name, f.checked ?? norm(f.value)]);
function hints(form) {
  const all = fields(form);
  return all.filter(f => /^hint\[\d+\]\[text\]$/.test(f.name)).filter(f => {
    const i = f.name.match(/\d+/)[0];
    const html = new JSDOM(f.value).window.document;
    return clean(html.body) || html.querySelector("img,iframe,video,audio")
      || all.some(option => new RegExp(`^hint(clearwrong|shownumcorrect|options)\\[${i}\\]$`).test(option.name) && option.checked);
  });
}
const context = await contextForMoodle();
async function getDoc(url) {
  const r = await context.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
async function structure(cmid) {
  const d = await getDoc(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  let page;
  const slots = [];
  for (const node of d.querySelectorAll("li.page,li.slot")) {
    if (node.classList.contains("page")) { page = node.id; continue; }
    const qid = new URL(node.querySelector(".activityinstance a[href]").href).searchParams.get("id");
    slots.push({ slot: node.id, qid, page, name: clean(node.querySelector(".questionname")),
      type: [...node.classList].find(c => c.startsWith("qtype_")),
      maxmark: new URL(node.querySelector("a.preview").href).searchParams.get("maxmark"),
      previewUrl: node.querySelector("a.preview").href });
  }
  assert.ok(slots.length);
  return slots;
}
const layout = slots => slots.map(({ qid, previewUrl, ...s }) => s);
async function content(cmid) {
  const d = await getDoc(`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  const pages = [];
  for (const a of d.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")) {
    const id = new URL(a.href).searchParams.get("id");
    if (pages.some(p => p.id === id)) continue;
    const e = await getDoc(a.href);
    pages.push({ id, name: e.querySelector("[name='additionalcontentname']").value,
      html: norm(e.querySelector("[name='html_editor[text]']").value) });
  }
  const edit = await getDoc(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  const connections = [];
  for (const a of edit.querySelectorAll("a[href*='connect.php']")) {
    const page = new URL(a.href).searchParams.get("page");
    if (connections.some(p => p.page === page)) continue;
    const e = await getDoc(a.href);
    connections.push({ page, contentId: e.querySelector("[name='contents']").value });
  }
  return { pages, connections };
}
async function submit(form, params) {
  assert.equal(new URL(form.action).origin, origin);
  const r = await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  const d = new JSDOM(await r.text()).window.document;
  const errors = [...d.querySelectorAll(".invalid-feedback,.error,.alert-danger")].map(clean).filter(Boolean);
  assert.deepEqual(errors, [], "Moodle rejected the settings");
  assert.ok(!d.querySelector("textarea[name='questiontext[text]'],form [name='update']"), "Moodle returned the unsaved form");
}
const reports = [];
try {
  for (const cmid of targets) {
    console.log(`${cmid}: audit all question retry settings`);
    const beforeSlots = await structure(cmid);
    const beforeContent = await content(cmid);
    save(`${cmid}-structure-before.json`, beforeSlots);
    save(`${cmid}-content-before.json`, beforeContent);
    const questions = [];
    for (const q of beforeSlots.filter(q => closed(q.type))) {
      const form = await readForm(context, editQuestionUrl(cmid, q.qid));
      const before = normalizedFields(form);
      const activeHints = hints(form);
      assert.ok(activeHints.length >= 1, `Question ${q.qid} has no retry hint; review before adding content`);
      save(`question-${q.qid}-before.json`, before);
      let current = q;
      if (activeHints.length > 1 && apply) {
        const keepIndex = activeHints[0].name.match(/\d+/)[0];
        const params = serialize(form);
        for (const f of fields(form).filter(f => hintField(f.name))) {
          if (f.name.match(/\d+/)[0] !== keepIndex) params.set(f.name, typeof f.checked === "boolean" ? "0" : "");
        }
        await submit(form, params);
        const updated = await structure(cmid);
        assert.deepEqual(layout(updated), layout(beforeSlots));
        current = updated.find(s => s.slot === q.slot);
        const after = await readForm(context, editQuestionUrl(cmid, current.qid));
        assert.deepEqual(normalizedFields(after, hintField), normalizedFields(form, hintField), "Question content/answers changed");
        assert.equal(hints(after).length, 1);
        save(`question-${q.qid}-after.json`, { currentId: current.qid, fields: normalizedFields(after) });
        console.log(`${cmid}/${q.qid}: removed extra retry hint; question and answers preserved`);
      }
      questions.push({ ...current, beforeHints: activeHints.length, hints: apply ? 1 : activeHints.length, questionContentHash: hash(normalizedFields(form, hintField)) });
    }
    const settingsUrl = `${origin}/course/modedit.php?update=${cmid}&return=1`;
    const form = await readForm(context, settingsUrl);
    assert.equal(form.querySelector("[name='course']").value, "16845");
    save(`${cmid}-settings-before.json`, normalizedFields(form));
    if (apply) {
      const protectedSettings = f => normalizedFields(f, name => ["preferredbehaviour", "canredoquestions"].includes(name) || /^(timeopen|timeclose)\[(?!enabled)/.test(name));
      const params = serialize(form);
      params.set("preferredbehaviour", "interactive");
      params.set("canredoquestions", "0");
      params.delete("repaginatenow");
      await submit(form, params);
      const after = await readForm(context, settingsUrl);
      assert.equal(after.querySelector("[name='preferredbehaviour']").value, "interactive");
      assert.equal(after.querySelector("[name='canredoquestions']").value, "0");
      assert.deepEqual(protectedSettings(after), protectedSettings(form), "Unrelated worksheet settings changed");
      save(`${cmid}-settings-after.json`, normalizedFields(after));
      assert.equal(hash(await content(cmid)), hash(beforeContent), "Content pages/assignments changed");
      const afterSlots = await structure(cmid);
      assert.deepEqual(layout(afterSlots), layout(beforeSlots));
      for (const q of questions) {
        const current = afterSlots.find(s => s.slot === q.slot);
        const f = await readForm(context, editQuestionUrl(cmid, current.qid));
        assert.equal(hints(f).length, 1, `${current.qid}: expected two attempts`);
        assert.equal(hash(normalizedFields(f, hintField)), q.questionContentHash);
        q.qid = current.qid;
        q.previewUrl = current.previewUrl;
      }
    }
    const report = { cmid, questions, closedQuestionCount: questions.length,
      ungradedTypes: [...new Set(beforeSlots.filter(q => !closed(q.type)).map(q => q.type))],
      preservedWorksheetAttempts: form.querySelector("[name='attempts']").value,
      contentPreserved: apply, verified: apply };
    reports.push(report);
    save("report.json", reports);
    console.log(JSON.stringify({ cmid, closedQuestions: questions.length, verified: apply }));
  }
} finally { await context.dispose(); }
