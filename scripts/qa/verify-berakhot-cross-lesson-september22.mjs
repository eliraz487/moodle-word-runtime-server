import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const root = path.resolve("output/qa/live/berakhot-cross-lesson-review-2026-09-22");
const ids = [1843923, 1843919, 1843920, 1843921, 1843922, 1844144];
const plans = JSON.parse(fs.readFileSync(path.join(root, "expected.json")));
assert.equal(JSON.parse(fs.readFileSync(path.join(root, "applied.json"))).length, plans.length);
const norm = s => String(s).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const map = fields => Object.fromEntries(fields.map(f => [f.name, f.checked ?? norm(f.value)]));
const text = html => new JSDOM(html ?? "").window.document.body.textContent.trim();
function settings(fields) {
  const all = map(fields);
  return Object.fromEntries(Object.entries(all).filter(([name]) => {
    const match = name.match(/^(timeopen|timeclose)\[(?!enabled)/);
    return !match || all[`${match[1]}[enabled]`] !== false;
  }));
}
const report = { lessons: [], discrepancies: [], checks: { essays: 0, closedQuestions: 0, markingQuestions: 0, gapfill: 0 } };
for (const cmid of ids) {
  const before = JSON.parse(fs.readFileSync(path.join(root, String(cmid), "before.json")));
  const after = JSON.parse(fs.readFileSync(path.join(root, String(cmid), "after.json")));
  assert.deepEqual(settings(after.settings), settings(before.settings), `Settings changed: ${cmid}`);
  assert.deepEqual(after.connections, cmid === 1843922 ? [...before.connections, { page: "10", contentId: "0" }] : before.connections);
  assert.equal(after.slots.length, before.slots.length);
  assert.equal(after.content.length, before.content.length);
  for (const [i, old] of before.slots.entries()) {
    const current = after.slots[i], plan = plans.find(p => p.cmid === cmid && p.slot === old.slot);
    for (const key of ["slot", "maxmark", "type", "name"]) assert.equal(current[key], old[key]);
    assert.equal(current.page, old.slot === "slot-188599" ? "page-10" : old.page);
    const expected = map(old.fields), actual = map(current.fields);
    for (const [name, val] of Object.entries(plan?.changes ?? {})) expected[name] = typeof expected[name] === "boolean" ? val === "1" : norm(val);
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (expected[key] !== actual[key]) report.discrepancies.push({ cmid, slot: old.slot, field: key });
    }
    if (current.type === "qtype_essayautograde") {
      report.checks.essays++;
      assert.equal(actual.enableautograde, "0", `Automatic essay grading: ${current.slot}`);
      if (/<(?:table|p|div)[\s>]/i.test(actual["responsetemplate[text]"])) assert.equal(actual.responseformat, "editor");
      assert.ok(Number(actual.responsefieldlines) >= 15);
    }
    if (["qtype_multichoice", "qtype_truefalse", "qtype_match", "qtype_gapfill", "qtype_wordselect"].includes(current.type)) {
      report.checks.closedQuestions++;
      assert.equal(current.fields.filter(f => /^hint\[\d+\]\[text\]$/.test(f.name) && text(f.value)).length, 1, `Expected two attempts: ${current.slot}`);
    }
    if (current.type === "qtype_moemarker") {
      report.checks.markingQuestions++;
      const d = new JSDOM(actual["questiontext[text]"]).window.document;
      assert.ok(d.querySelector(".word-moemarker-source"));
      assert.ok([...d.querySelectorAll("h2,h3")].some(e => e.textContent.includes("משנה")));
    }
    if (current.type === "qtype_gapfill") {
      report.checks.gapfill++;
      const words = [...text(actual["questiontext[text]"]).matchAll(/\[([^\]]+)\]/g)].map(m => m[1]);
      const repeated = words.some((word, i) => words.indexOf(word) !== i && !word.includes("|"));
      if (repeated) assert.equal(actual.singleuse, false, `Repeated drag words unavailable: ${current.slot}`);
    }
  }
  for (const old of before.content) {
    const current = after.content.find(c => c.id === old.id);
    assert.ok(current);
    assert.equal(current.name, old.name);
    const plan = plans.find(p => p.cmid === cmid && p.kind === "content" && p.id === old.id);
    if (norm(current.html) !== norm(plan?.changes["html_editor[text]"] ?? old.html)) report.discrepancies.push({ cmid, content: old.id, field: "html" });
    assert.equal(new JSDOM(current.html).window.document.querySelectorAll("a[href*='mishnayot.co.il']").length, 0);
  }
  report.lessons.push({ cmid, items: after.slots.length, contentPages: after.content.length, pages: after.connections.length, settingsAndMarksPreserved: true });
}
fs.writeFileSync(path.join(root, "preservation-verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
assert.equal(report.discrepancies.length, 0);
