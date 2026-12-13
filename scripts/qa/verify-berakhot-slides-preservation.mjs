import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const ids = [1843923, 1843919, 1843920, 1843921, 1843922, 1844144];
const plans = JSON.parse(fs.readFileSync(path.join(root, "slide-fix-expected.json")));
const replacement = JSON.parse(fs.readFileSync(path.join(root, "vegetable-replacement.json")));
const followups = JSON.parse(fs.readFileSync(path.join(root, "qa-followup-applied.json")));
const underlinePath = path.join(root, "underline-followup.json");
const underline = fs.existsSync(underlinePath) ? JSON.parse(fs.readFileSync(underlinePath)) : null;
assert.ok(replacement.finalized);
const norm = s => String(s).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const map = fields => Object.fromEntries(fields.map(f => [f.name, f.checked ?? norm(f.value)]));
function settings(fields) {
  const all = map(fields);
  return Object.fromEntries(Object.entries(all).filter(([name]) => {
    const match = name.match(/^(timeopen|timeclose)\[(?!enabled)/);
    return !match || all[`${match[1]}[enabled]`] !== false;
  }));
}
const report = { lessons: [], discrepancies: [] };
function compare(cmid, id, name, expected, actual) {
  if (actual !== expected) report.discrepancies.push({ cmid, id, field: name, expectedType: typeof expected, actualType: typeof actual });
}
for (const cmid of ids) {
  const before = JSON.parse(fs.readFileSync(path.join(root, String(cmid), "before.json")));
  const finalPath = path.join(root, String(cmid), "final", "after.json");
  const after = JSON.parse(fs.readFileSync(fs.existsSync(finalPath) ? finalPath : path.join(root, String(cmid), "after.json")));
  assert.deepEqual(settings(after.settings), settings(before.settings));
  const extra = [1843923, 1843920].includes(cmid) ? [{ page: String(cmid === 1843923 ? 11 : 9), contentId: "0" }] : [];
  assert.deepEqual(after.connections, [...before.connections, ...extra]);
  assert.equal(after.slots.length, before.slots.length);
  assert.equal(after.content.length, before.content.length);
  for (const [index, old] of before.slots.entries()) {
    const current = after.slots[index];
    const isReplaced = old.slot === replacement.oldSlot;
    const expectedSlot = isReplaced ? replacement.created.slot : old.slot;
    assert.equal(current.slot, expectedSlot);
    const summary = (cmid === 1843923 && old.slot === "slot-188496") || (cmid === 1843920 && old.slot === "slot-188540");
    assert.equal(current.page, summary ? `page-${cmid === 1843923 ? 11 : 9}` : old.page);
    assert.equal(current.maxmark, old.maxmark);
    if (isReplaced) {
      assert.equal(current.type, "qtype_gapfill");
      const m = map(current.fields);
      assert.equal(m.noduplicates, true);
      assert.equal(m.singleuse, true);
      assert.equal(m.answerdisplay, "dragdrop");
      assert.equal(current.fields.filter(f => /^hint\[\d+\]\[text\]$/.test(f.name) && new JSDOM(f.value).window.document.body.textContent.trim()).length, 1);
      continue;
    }
    assert.equal(current.type, old.type);
    assert.equal(current.name, old.name);
    const plan = plans.find(p => p.cmid === cmid && p.slot === old.slot);
    const expected = { ...map(old.fields) };
    for (const [name, value] of Object.entries(plan?.changes ?? {})) expected[name] = typeof expected[name] === "boolean" ? value === "1" : norm(value);
    const followup = followups.find(p => p.cmid === cmid && p.slot === old.slot);
    if (followup) {
      assert.ok(fs.existsSync(finalPath), "Read final live state after followup");
      Object.assign(expected, followup.changes);
    }
    const actual = map(current.fields);
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) compare(cmid, old.qid, key, expected[key], actual[key]);
  }
  for (const p of before.content) {
    const current = after.content.find(c => c.id === p.id);
    assert.ok(current);
    assert.equal(current.name, p.name);
    const plan = plans.find(p1 => p1.cmid === cmid && p1.kind === "content" && p1.id === p.id);
    const contentFollowup = underline?.cmid === cmid && underline?.id === p.id ? underline : null;
    if (contentFollowup) assert.equal(norm(contentFollowup.before), norm(plan?.changes["html_editor[text]"] ?? p.html));
    compare(cmid, p.id, "html", norm(contentFollowup?.html ?? plan?.changes["html_editor[text]"] ?? p.html), norm(current.html));
  }
  report.lessons.push({ cmid, questions: after.slots.length, contents: after.content.length, pages: after.connections.length, settingsPreserved: true, marksPreserved: true, connectionsPreserved: true });
}
fs.writeFileSync(path.join(root, "preservation-verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
assert.equal(report.discrepancies.length, 0);
