import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const expected = JSON.parse(fs.readFileSync(path.join(root, "slide-fix-expected.json")));
const applied = JSON.parse(fs.readFileSync(path.join(root, "slide-fix-applied.json")));
assert.equal(expected.length, applied.length, "Finish content updates before changing pagination");
const context = await contextForMoodle();
const journalFile = path.join(root, "structure-applied.json");
const journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile)) : [];
const save = entry => { journal.push(entry); fs.writeFileSync(journalFile, JSON.stringify(journal, null, 2)); console.log(JSON.stringify(entry)); };
async function get(url) {
  const r = await context.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
function slots(d) {
  let page = "";
  return [...d.querySelectorAll("li.page,li.slot")].flatMap(e => {
    if (e.classList.contains("page")) { page = e.id; return []; }
    return [{ id: e.id, page, name: e.querySelector(".questionname")?.textContent.trim() }];
  });
}
try {
  if (!journal.some(e => e.kind === "poll")) {
    const d = await get(`${origin}/mod/choice/report.php?id=1844156`);
    const counts = [...d.querySelectorAll("table tr")].map(tr => [...tr.children].map(td => td.textContent.trim())).find(row => row[0] === "מספר המשתתפים");
    assert.ok(counts && counts.length === 4);
    assert.equal(counts[3], "0", "Do not remove an option with learner responses");
    const f = await readForm(context, `${origin}/course/modedit.php?update=1844156&return=1`);
    const before = fields(f);
    const params = serialize(f);
    assert.equal(params.get("option[2]"), "בואו נלמד את המשנה, ונראה מה דעתם של חכמים בשאלה הזאת.");
    params.set("option[2]", "");
    const r = await context.post(f.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
    assert.ok(r.ok() && new URL(r.url()).origin === origin);
    const afterForm = await readForm(context, `${origin}/course/modedit.php?update=1844156&return=1`);
    const after = fields(afterForm);
    const remaining = after.filter(f => /^option\[\d+\]$/.test(f.name) && f.value).map(f => f.value);
    assert.deepEqual(remaining, before.filter(f => /^option\[[01]\]$/.test(f.name)).map(f => f.value));
    fs.writeFileSync(path.join(root, "choice-1844156-after.json"), JSON.stringify({ cmid: 1844156, fields: after }, null, 2));
    const report = await get(`${origin}/mod/choice/report.php?id=1844156`);
    const finalCounts = [...report.querySelectorAll("table tr")].map(tr => [...tr.children].map(td => td.textContent.trim())).find(row => row[0] === "מספר המשתתפים");
    assert.deepEqual(finalCounts, counts.slice(0, 3));
    save({ kind: "poll", cmid: 1844156, removedUnusedTransitionOption: true, answersPreserved: true });
  }
  for (const [cmid, previous, last, oldPage, newPage] of [[1843923, "slot-188495", "slot-188496", "page-10", "page-11"], [1843920, "slot-188539", "slot-188540", "page-8", "page-9"]]) {
    if (journal.some(e => e.kind === "page" && e.cmid === cmid)) continue;
    const url = `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`;
    const doc = await get(url), before = slots(doc);
    assert.equal(before.at(-1).id, last);
    if (before.at(-1).page === newPage) { save({ kind: "page", cmid, alreadyApplied: true }); continue; }
    assert.equal(before.at(-1).page, oldPage);
    const link = doc.querySelector(`#${previous} a[data-action='addpagebreak']`);
    assert.ok(link && new URL(link.href).origin === origin && new URL(link.href).pathname === "/mod/moeworksheets/repaginate.php");
    await get(link.href);
    const after = slots(await get(url));
    assert.deepEqual(after.slice(0, -1), before.slice(0, -1));
    assert.deepEqual(after.at(-1), { ...before.at(-1), page: newPage });
    save({ kind: "page", cmid, summarySlot: last, page: newPage, otherPagesUnchanged: true });
  }
} finally { await context.dispose(); }
