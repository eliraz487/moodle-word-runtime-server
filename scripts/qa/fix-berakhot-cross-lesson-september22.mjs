import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize, editQuestionUrl } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-cross-lesson-review-2026-09-22");
const ids = [1843923, 1843919, 1843920, 1843921, 1843922, 1844144];
const snapshots = ids.map(id => JSON.parse(fs.readFileSync(path.join(root, String(id), "before.json"))));
const plans = new Map();
const value = (q, name) => q.fields.find(f => f.name === name)?.value;
const norm = s => String(s).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const fieldMap = values => Object.fromEntries(values.map(f => [f.name, f.checked ?? norm(f.value)]));
const bodyStyle = "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;text-align:right;direction:rtl;";
const flat = html => new JSDOM(html).window.document.body.textContent.replace(/\s+/gu, " ").trim();
function patch(html, changes) {
  let upper = html.length;
  for (const c of changes.sort((a, b) => b.start - a.start)) {
    assert.ok(c.end <= upper && c.start <= c.end);
    html = html.slice(0, c.start) + c.value + html.slice(c.end);
    upper = c.start;
  }
  return html;
}
function editNodes(html, selector, transform) {
  const dom = new JSDOM(html, { includeNodeLocations: true }), changes = [];
  for (const e of dom.window.document.querySelectorAll(selector)) {
    const replacement = transform(e);
    if (replacement == null) continue;
    const loc = dom.nodeLocation(e);
    changes.push({ start: loc.startOffset, end: loc.endOffset, value: replacement });
  }
  return patch(html, changes);
}
function update(cmid, kind, item, changes, reason) {
  const id = kind === "question" ? item.qid : item.id, key = `${cmid}:${kind}:${id}`;
  const p = plans.get(key) ?? { cmid, kind, id, slot: item.slot, url: item.url, changes: {}, reasons: [] };
  Object.assign(p.changes, changes);
  p.reasons.push(reason);
  plans.set(key, p);
}
function question(cmid, slot, transform, changes, reason) {
  const q = snapshots.find(s => s.cmid === cmid).slots.find(q => q.slot === slot);
  assert.ok(q);
  update(cmid, "question", q, { "questiontext[text]": transform(value(q, "questiontext[text]")), ...changes }, reason);
  return q;
}
function content(cmid, id, transform, reason) {
  const c = snapshots.find(s => s.cmid === cmid).content.find(c => c.id === id);
  const previous = plans.get(`${cmid}:content:${id}`)?.changes["html_editor[text]"] ?? c.html;
  update(cmid, "content", c, { "html_editor[text]": transform(previous) }, reason);
}

for (const [cmid, slot] of [[1843921, "slot-188560"], [1843922, "slot-188592"]]) {
  question(cmid, slot, html => {
    const d = new JSDOM(html, { includeNodeLocations: true });
    const prompt = d.window.document.querySelector("p");
    assert.ok(prompt && !prompt.closest(".word-gapfill-completion-box"));
    const at = d.nodeLocation(prompt).endTag.startOffset;
    html = html.slice(0, at) + " אפשר להשתמש באותה מילה יותר מפעם אחת." + html.slice(at);
    if (cmid === 1843921) {
      assert.equal(html.split("[עיקר וטפ]ל").length, 2);
      html = html.replace("[עיקר וטפ]ל", "[עיקר וטפל]");
    }
    return html;
  }, { singleuse: "0" }, "Allow required repeated drag words; retain two attempts and scoring");
}

const labels = ["לפי תנא קמא -", "לפי רבי יהודה -"];
let removedLabels = 0;
const labelQuestion = question(1844144, "slot-188613", html => editNodes(html, "p", e => {
  if (!labels.includes(e.textContent.trim())) return null;
  removedLabels++;
  return "";
}), {
  "responsetemplate[text]": `<div dir="rtl" style="${bodyStyle}">${labels.map(label => `<p><strong>${label}</strong></p><p><br></p>`).join("")}</div>`,
  responseformat: "editor", responsefieldlines: "25",
}, "Move blank answer labels into rich response editor, without supplying answers");
assert.equal(value(labelQuestion, "responsetemplate[text]"), "");
assert.equal(removedLabels, 2);

const answers = ["קצפת עיקר", "ביסקוויט טפל"];
let removedAnswers = 0;
const answerQuestion = question(1843921, "slot-188561", html => editNodes(html, "ul", e => {
  if (!answers.includes(e.textContent.trim())) return null;
  removedAnswers++;
  return "";
}), {
  "graderinfo[text]": `<div dir="rtl" style="${bodyStyle}"><p>קצפת: עיקר.</p><p>ביסקוויט: טפל.</p></div>`,
}, "Move leaked answers to teacher-only grading information; no student answer key");
assert.equal(value(answerQuestion, "graderinfo[text]"), "");
assert.equal(removedAnswers, 2);

// Retain the original HTML (including tooltips and references) while moving author instructions outside quotation boxes.
function separateIntroduction(html, startsWith, splitAtBreak = false) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const paragraphs = [...dom.window.document.querySelectorAll(".word-toshba-early-commentary p,.word-toshba-late-commentary p")];
  const p = paragraphs.find(p => p.textContent.trim().startsWith(startsWith));
  assert.ok(p, `Missing introduction: ${startsWith}`);
  const section = p.closest("section"), pLoc = dom.nodeLocation(p), sectionLoc = dom.nodeLocation(section);
  let intro, paragraphReplacement = "";
  if (splitAtBreak) {
    const br = p.querySelector("br"), loc = dom.nodeLocation(br);
    assert.ok(br);
    intro = html.slice(pLoc.startTag.endOffset, loc.startOffset);
    paragraphReplacement = "<p>" + html.slice(loc.endOffset, pLoc.endTag.startOffset) + "</p>";
  } else intro = html.slice(pLoc.startTag.endOffset, pLoc.endTag.startOffset);
  const result = patch(html, [
    { start: pLoc.startOffset, end: pLoc.endOffset, value: paragraphReplacement },
    { start: sectionLoc.startOffset, end: sectionLoc.startOffset, value: `<div class="word-toshba-body" dir="rtl" style="${bodyStyle}margin:16px 0;"><p>${intro}</p></div>\n` },
  ]);
  const withoutDecoration = text => text.replace(/[“”\s]/gu, "");
  assert.equal(withoutDecoration(flat(result)), withoutDecoration(flat(html)), "Do not lose instruction/source text");
  return result;
}
for (const [cmid, id, prefix, split] of [
  [1843923, "71034", "הגמרא מתייחסת לאדם", false],
  [1843923, "71035", 'רמב"ם הלכות ברכות', true],
  [1843923, "71035", "את נוסח הברכות", false],
  [1843923, "71039", 'גם הראי"ה קוק', false],
  [1844144, "71095", "קראו את דבריו של", false],
]) content(cmid, id, html => separateIntroduction(html, prefix, split), "Separate author introduction from primary-source quotation; preserve all text");

let figure;
content(1843922, "71082", html => editNodes(html, "figure", e => {
  assert.ok(!figure);
  figure = e.outerHTML;
  return "";
}), "Move summary infographic to last summary page; leave source passages next to questions");
assert.ok(figure && !figure.includes("/draftfile.php/"), "Only portable embedded image may move between editors");
question(1843922, "slot-188599", html => html + `<h3 dir="rtl" style="${bodyStyle}font-size:1.5rem;">תרשים מסכם</h3>` + figure, {}, "Existing teaching summary infographic, not a new answer key");

const list = [...plans.values()], planFile = path.join(root, "expected.json");
if (!process.argv.includes("--apply")) {
  assert.ok(!fs.existsSync(path.join(root, "applied.json")), "Do not replace plan after applying it");
  fs.writeFileSync(planFile, JSON.stringify(list, null, 2));
  console.log(JSON.stringify(list.map(p => ({ cmid: p.cmid, kind: p.kind, id: p.id, fields: Object.keys(p.changes), reasons: p.reasons })), null, 2));
} else {
  assert.ok(JSON.stringify(list) === JSON.stringify(JSON.parse(fs.readFileSync(planFile))), "Reviewed plan changed");
  const context = await contextForMoodle();
  const journalFile = path.join(root, "applied.json");
  const journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile)) : [];
  try {
    for (const plan of list) {
      if (journal.some(p => p.cmid === plan.cmid && p.kind === plan.kind && p.id === plan.id)) continue;
      const b = snapshots.find(s => s.cmid === plan.cmid);
      let form;
      if (plan.kind === "question") form = await readForm(context, editQuestionUrl(plan.cmid, plan.id));
      else {
        const r = await context.get(plan.url, { timeout: 120000 });
        assert.ok(r.ok() && new URL(r.url()).origin === origin);
        form = new JSDOM(await r.text(), { url: r.url() }).window.document.querySelector("textarea[name='html_editor[text]']")?.closest("form");
      }
      assert.ok(form);
      const baseline = plan.kind === "question" ? b.slots.find(q => q.slot === plan.slot) : b.content.find(c => c.id === plan.id);
      if (plan.kind === "question") assert.deepEqual(fieldMap(fields(form)), fieldMap(baseline.fields), "Question changed since backup");
      else assert.equal(norm(form.querySelector("[name='html_editor[text]']").value), norm(baseline.html));
      const params = serialize(form);
      for (const [name, planned] of Object.entries(plan.changes)) {
        let text = planned;
        const old = plan.kind === "question" ? value(baseline, name) ?? "" : baseline.html;
        const current = params.get(name) ?? "";
        const urls = new Map([...current.matchAll(/https?:[^\s"'<>]*\/draftfile\.php\/[^\s"'<>]+/g)].map(m => [norm(m[0]), m[0]]));
        for (const m of old.matchAll(/https?:[^\s"'<>]*\/draftfile\.php\/[^\s"'<>]+/g)) {
          assert.ok(urls.has(norm(m[0])), "Cannot remap attachment draft URL");
          text = text.split(m[0]).join(urls.get(norm(m[0])));
        }
        params.set(name, text);
      }
      assert.equal(new URL(form.action).origin, origin);
      const r = await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
      assert.ok(r.ok() && new URL(r.url()).origin === origin);
      const d = new JSDOM(await r.text()).window.document;
      assert.deepEqual([...d.querySelectorAll(".invalid-feedback,.error,.alert-danger")].map(e => e.textContent.trim()).filter(Boolean), []);
      assert.ok(!d.querySelector("textarea[name='questiontext[text]'],textarea[name='html_editor[text]']"), "Save returned editor");
      journal.push({ cmid: plan.cmid, kind: plan.kind, id: plan.id, slot: plan.slot, fields: Object.keys(plan.changes), appliedAt: new Date().toISOString() });
      fs.writeFileSync(journalFile, JSON.stringify(journal, null, 2));
      console.log(JSON.stringify(journal.at(-1)));
    }
    const pageLog = path.join(root, "pagination.json");
    if (!fs.existsSync(pageLog)) {
      const url = `${origin}/mod/moeworksheets/edit.php?cmid=1843922`;
      const get = async u => { const r = await context.get(u); assert.ok(r.ok() && new URL(r.url()).origin === origin); return new JSDOM(await r.text(), { url: r.url() }).window.document; };
      const slots = d => {
        let page;
        return [...d.querySelectorAll("li.page,li.slot")].flatMap(e => {
          if (e.classList.contains("page")) { page = e.id; return []; }
          return [{ id: e.id, page }];
        });
      };
      const d = await get(url), before = slots(d);
      assert.equal(before.at(-1).id, "slot-188599");
      if (before.at(-1).page === "page-9") {
        const link = d.querySelector("#slot-188598 a[data-action='addpagebreak']");
        assert.ok(link && new URL(link.href).origin === origin && new URL(link.href).pathname === "/mod/moeworksheets/repaginate.php");
        await get(link.href);
      } else assert.equal(before.at(-1).page, "page-10");
      const after = slots(await get(url));
      assert.deepEqual(after.slice(0, -1), before.slice(0, -1));
      assert.equal(after.at(-1).page, "page-10");
      fs.writeFileSync(pageLog, JSON.stringify({ cmid: 1843922, slot: "slot-188599", page: "page-10", before, after }, null, 2));
      console.log("Verified lesson 5 summary page; all other slots unchanged");
    }
  } finally { await context.dispose(); }
}
