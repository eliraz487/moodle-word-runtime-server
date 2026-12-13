import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const beforeRoot = path.resolve("output/qa/live/berakhot-default-categories-2026-10-12");
const root = path.resolve("output/qa/live/berakhot-unused-questions-2026-10-12");
const inventory = JSON.parse(fs.readFileSync(path.join(beforeRoot, "category-inventory-before.json")));
const deleted = JSON.parse(fs.readFileSync(path.join(root, "deletions.json")));
const lookups = JSON.parse(fs.readFileSync(path.join(root, "deleted-lookups.json")));
assert.deepEqual(deleted.map(q => q.qid), ["3421358", "3379631", "3379663"]);
assert.equal(lookups.length, 4);
for (const l of lookups) {
  assert.equal(l.status, 404);
  assert.equal(l.editorExists, false);
  assert.match(l.message, /שאלה זו לא קיימת/);
}
const norm = s => String(s).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const fields = f => Object.fromEntries(f.map(v => [v.name, v.checked ?? norm(v.value)]));
function settings(f) {
  const values = fields(f);
  return Object.fromEntries(Object.entries(values).filter(([key]) => {
    const match = key.match(/^(timeopen|timeclose|completionexpected)\[(day|month|year|hour|minute)\]$/);
    return !match || values[`${match[1]}[enabled]`] !== false;
  }));
}
const report = { deletedEntries: deleted, deletedVersions: lookups.map(l => l.qid), lessons: [], discrepancies: [] };
for (const item of inventory) {
  const before = JSON.parse(fs.readFileSync(path.join(beforeRoot, String(item.cmid), "before.json")));
  const after = JSON.parse(fs.readFileSync(path.join(root, String(item.cmid), "after.json")));
  assert.deepEqual(settings(after.settings), settings(before.settings));
  assert.deepEqual(after.connections, before.connections);
  assert.equal(after.slots.length, before.slots.length);
  assert.equal(after.content.length, before.content.length);
  for (const [i, old] of before.slots.entries()) {
    const current = after.slots[i];
    for (const key of ["slot", "qid", "name", "type", "maxmark", "page"]) assert.equal(current[key], old[key]);
    const expected = fields(old.fields), actual = fields(current.fields);
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (expected[key] !== actual[key]) report.discrepancies.push({ cmid: item.cmid, slot: old.slot, field: key });
    }
  }
  for (const old of before.content) {
    const current = after.content.find(c => c.id === old.id);
    assert.ok(current);
    assert.equal(current.name, old.name);
    if (norm(current.html) !== norm(old.html)) report.discrepancies.push({ cmid: item.cmid, contentId: old.id, field: "html" });
  }
  report.lessons.push({ cmid: item.cmid, questions: after.slots.length, contentPages: after.content.length, settingsPreserved: true, gradesPreserved: true, connectionsPreserved: true });
}
const c = await contextForMoodle();
try {
  for (const item of inventory) {
    const u = new URL("/question/edit.php", origin);
    u.search = new URLSearchParams({ cmid: String(item.cmid), cat: `${item.categoryId},${item.contextId}`, qpage: "0", qperpage: "1000", filter: JSON.stringify({ category: { jointype: 1, values: [item.categoryId], filteroptions: { includesubcategories: "0" } }, hidden: { jointype: 1, values: [0] } }) }).toString();
    const r = await c.get(u.href);
    assert.ok(r.ok() && new URL(r.url()).origin === origin);
    const html = await r.text();
    fs.writeFileSync(path.join(root, `bank-${item.cmid}-final.html`), html);
    const d = new JSDOM(html).window.document;
    const filter = JSON.parse(d.querySelector("[data-filtercondition]").getAttribute("data-filtercondition"));
    assert.deepEqual(filter.filter.category.values, [item.categoryId]);
    assert.equal(filter.filter.category.filteroptions.includesubcategories, "0");
    const ids = [...d.querySelectorAll("input[type='checkbox'][name^='q']")].filter(e => /^q\d+$/.test(e.name)).map(e => e.name.slice(1));
    assert.deepEqual(ids.sort(), item.slots.map(q => q.qid).sort(), "Bank and worksheet must contain exactly the same current questions");
    Object.assign(report.lessons.find(l => l.cmid === item.cmid), { defaultCategoryId: item.categoryId, bankCount: ids.length, exactlyMatchesWorksheet: true });
  }
} finally { await c.dispose(); }
report.checkedAt = new Date().toISOString();
fs.writeFileSync(path.join(root, "final-verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
assert.equal(report.discrepancies.length, 0);
