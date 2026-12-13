import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize, editQuestionUrl } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN is required");
const out = path.resolve(process.env.BERAKHOT_LESSON2_AUDIT_DIR ?? "output/qa/live/berakhot-lesson2-september17-2026-09-22");
const before = JSON.parse(fs.readFileSync(path.join(out, "before.json"), "utf8"));
assert.equal(before.cmid, 1843919);
const cmid = before.cmid;
const apply = process.argv.includes("--apply");
const title = "משנה ברכות פרק ו, משנה ב";
const normalize = s => s.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const text = html => new JSDOM(html).window.document.body.textContent.replace(/\s+/gu, " ").trim();
const fieldMap = values => Object.fromEntries(values.map(f => [f.name, f.checked ?? normalize(f.value)]));
const valueOf = (q, name) => q.fields.find(f => f.name === name)?.value;

// Apply changes at parsed node boundaries without reserializing unrelated markup.
function patchHtml(html, replacements) {
  for (const { start, end, value } of replacements.sort((a, b) => b.start - a.start)) {
    html = html.slice(0, start) + value + html.slice(end);
  }
  return html;
}
function fixContent(html) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const d = dom.window.document;
  const heading = d.querySelector(".word-toshba-segment-title h2");
  assert.equal(heading.textContent, "משנה ברכות, ו,ב");
  const logo = d.querySelector("img[alt='משנת רפאל']");
  const anchor = logo?.closest("a");
  assert.equal(anchor?.href, "https://www.mishnayot.co.il/");
  const wrapper = d.createElement("div");
  for (const a of anchor.attributes) {
    if (!["href", "target", "rel"].includes(a.name)) wrapper.setAttribute(a.name, a.value);
  }
  const h = dom.nodeLocation(heading), a = dom.nodeLocation(anchor);
  const updated = patchHtml(html, [
    { start: h.startTag.endOffset, end: h.endTag.startOffset, value: `<strong>${title}</strong>` },
    { start: a.startTag.startOffset, end: a.startTag.endOffset, value: wrapper.outerHTML.replace(/<\/div>$/, "") },
    { start: a.endTag.startOffset, end: a.endTag.endOffset, value: "</div>" },
  ]);
  const after = new JSDOM(updated).window.document;
  assert.equal(after.querySelector("img[alt='משנת רפאל']").src, logo.src);
  assert.equal(after.querySelector("img[alt='משנת רפאל']").closest("a"), null);
  assert.equal(text(updated), text(html).replace(heading.textContent, title));
  return updated;
}
function fixMarker(html) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const source = dom.window.document.querySelector(".word-moemarker-source");
  assert.ok(source && !html.includes(title));
  const at = dom.nodeLocation(source).startOffset;
  const heading = `<h3 dir="rtl" style="font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.5rem;line-height:1.5;color:#B26224;text-align:right;max-width:700px;margin:0 auto 16px;">${title}</h3>\n`;
  const updated = html.slice(0, at) + heading + html.slice(at);
  assert.equal(new JSDOM(updated).window.document.querySelector(".word-moemarker-source").outerHTML, source.outerHTML);
  return updated;
}

const content = before.content.find(p => p.id === "71050");
assert.ok(content);
const plans = [{ kind: "content", id: content.id, url: content.url,
  changes: { "html_editor[text]": fixContent(content.html) }, reasons: ["Full Mishna heading", "Keep logo without external link"] }];
const marker = before.slots.find(q => q.type === "qtype_moemarker");
plans.push({ kind: "question", id: marker.qid, slot: marker.slot,
  changes: { "questiontext[text]": fixMarker(valueOf(marker, "questiontext[text]")) }, reasons: ["Full Mishna heading outside selectable text"] });
const matching = before.slots.find(q => q.qid === "3426668");
const reference = before.slots.find(q => q.qid === "3421311");
assert.ok(matching && reference);
const feedbackNames = ["correctfeedback[text]", "partiallycorrectfeedback[text]", "incorrectfeedback[text]", "hint[0][text]"];
const feedback = Object.fromEntries(feedbackNames.map(name => {
  assert.equal(valueOf(matching, name), "");
  assert.ok(valueOf(reference, name));
  return [name, valueOf(reference, name)];
}));
plans.push({ kind: "question", id: matching.qid, slot: matching.slot, changes: feedback,
  reasons: ["Restore visible feedback and retry guidance without changing answers or penalty"] });

const context = await contextForMoodle();
const results = [];
async function getDoc(url) {
  const r = await context.get(url, { timeout: 120000 });
  assert.ok(r.ok());
  assert.equal(new URL(r.url()).origin, origin);
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
try {
  for (const plan of plans) {
    const url = plan.kind === "content" ? plan.url : editQuestionUrl(cmid, plan.id);
    const form = plan.kind === "content"
      ? (await getDoc(url)).querySelector("textarea[name='html_editor[text]']").closest("form")
      : await readForm(context, url);
    assert.equal(new URL(form.action).origin, origin);
    if (plan.kind === "content") {
      assert.equal(normalize(form.querySelector("[name='html_editor[text]']").value), normalize(content.html));
    } else {
      const baseline = before.slots.find(q => q.slot === plan.slot);
      assert.deepEqual(fieldMap(fields(form)), fieldMap(baseline.fields), "Question changed since snapshot; stop rather than overwrite edits");
    }
    if (apply) {
      const params = serialize(form);
      for (const [name, value] of Object.entries(plan.changes)) params.set(name, value);
      const r = await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
      assert.ok(r.ok());
      assert.equal(new URL(r.url()).origin, origin);
      const doc = new JSDOM(await r.text()).window.document;
      const errors = [...doc.querySelectorAll(".invalid-feedback,.error,.alert-danger")].map(e => e.textContent.trim()).filter(Boolean);
      assert.deepEqual(errors, []);
      assert.ok(!doc.querySelector("textarea[name='questiontext[text]'],textarea[name='html_editor[text]']"), "Save returned the editor form");
    }
    const result = { ...plan, changes: Object.keys(plan.changes), applied: apply };
    results.push(result);
    console.log(JSON.stringify(result));
    fs.writeFileSync(path.join(out, apply ? "applied.json" : "plan.json"), JSON.stringify(results, null, 2));
  }
  fs.writeFileSync(path.join(out, "expected-changes.json"), JSON.stringify(plans, null, 2));
} finally { await context.dispose(); }
