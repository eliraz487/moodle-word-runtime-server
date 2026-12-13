import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-unused-questions-2026-10-12");
const inventory = JSON.parse(fs.readFileSync("output/qa/live/berakhot-default-categories-2026-10-12/category-inventory-before.json"));
const versions = JSON.parse(fs.readFileSync(path.join(root, "versions-before.json")));
const references = JSON.parse(fs.readFileSync(path.join(root, "course-references-before.json")));
const usage = JSON.parse(fs.readFileSync(path.join(root, "usage-checks.json")));
const allowed = ["3421358", "3379631", "3379663"];
assert.deepEqual(versions.map(v => v.qid), allowed);
const versionIds = versions.flatMap(v => v.versions.map(q => q.qid));
assert.deepEqual(versionIds, ["3379601", "3421358", "3379631", "3379663"]);
assert.equal(references.activities.length, 13);
for (const v of versions.flatMap(v => v.versions)) {
  assert.equal(v.usage, "0");
  assert.ok(usage.find(u => u.qid === v.qid)?.text.endsWith("אין כלום להציג"));
  assert.ok(fs.readFileSync(path.join(root, `question-${v.qid}.xml`), "utf8").includes("<quiz>"));
}
const journalFile = path.join(root, "deletions.json");
const journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile)) : [];
const context = await contextForMoodle();
async function get(url) {
  const r = await context.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  return { html: await r.text(), url: r.url() };
}
const document = p => new JSDOM(p.html, { url: p.url }).window.document;
function slots(doc) {
  return [...doc.querySelectorAll("li.slot")].map(e => ({
    slot: e.id, qid: new URL(e.querySelector(".activityinstance a").href).searchParams.get("id"),
  }));
}
function bankUrl(item) {
  const u = new URL("/question/edit.php", origin);
  u.search = new URLSearchParams({ cmid: String(item.cmid), cat: `${item.categoryId},${item.contextId}`, qpage: "0", qperpage: "1000" }).toString();
  return u.href;
}
function bankIds(doc) {
  return [...doc.querySelectorAll("input[type='checkbox'][name^='q']")].filter(e => /^q\d+$/.test(e.name)).map(e => e.name.slice(1));
}
try {
  // The custom worksheet module is audited directly as well as Moodle's question-usage report.
  for (const a of references.activities) {
    assert.deepEqual(a.references, []);
    const doc = document(await get(`${origin}/mod/${a.type}/edit.php?cmid=${a.id}`));
    assert.deepEqual(slots(doc), a.questions, `Activity ${a.id} changed since audit`);
    assert.equal(doc.querySelectorAll("li.slot.qtype_random,li.slot .randomquestion").length, 0, "Check random-question pools before deleting");
    assert.ok(!slots(doc).some(s => versionIds.includes(s.qid)));
  }
  for (const item of versions) {
    if (journal.some(j => j.qid === item.qid)) continue;
    const category = inventory.find(i => i.cmid === item.cmid);
    const bank = document(await get(bankUrl(category)));
    const row = bank.querySelector(`input[name='q${item.qid}']`)?.closest("tr");
    assert.ok(row);
    assert.equal(row.querySelector(".questionusage").textContent.trim(), "0");
    const history = document(await get(row.querySelector("a[href*='/history/history.php']").href));
    assert.deepEqual(bankIds(history).sort(), item.versions.map(v => v.qid).sort());
    for (const v of item.versions) assert.equal(history.querySelector(`input[name='q${v.qid}']`).closest("tr").querySelector(".questionusage").textContent.trim(), "0");
    const link = row.querySelector("a[href*='/deletequestion/delete.php']");
    const url = new URL(link.href);
    assert.equal(url.origin, origin);
    assert.equal(url.searchParams.get("deleteselected"), item.qid);
    assert.equal(url.searchParams.get("confirm"), null);
    const confirmation = await get(link.href);
    const doc = document(confirmation);
    const text = doc.querySelector("#region-main").textContent.replace(/\s+/gu, " ").trim();
    assert.match(text, /האם הינך בטוח כי ברצונך למחוק/);
    assert.doesNotMatch(text, /בשימוש|in use|cannot|will be hidden|לא ניתן|מוסתר/iu, "Moodle reports protected usage");
    const form = [...doc.querySelectorAll("form")].find(f => f.method === "post" && f.querySelector("input[name='confirm']"));
    assert.ok(form && new URL(form.action).pathname === "/question/bank/deletequestion/delete.php");
    const params = new URLSearchParams();
    for (const e of form.querySelectorAll("input[name]")) {
      if (!e.disabled && !["button", "submit", "reset", "file"].includes(e.type)) params.append(e.name, e.value);
    }
    assert.equal(params.get("deleteselected"), item.qid);
    assert.equal(params.get("courseid"), "16845");
    assert.equal(params.get("cmid"), String(item.cmid));
    assert.equal(params.get("deleteall"), "1");
    if (!process.argv.includes("--apply")) {
      console.log(JSON.stringify({ qid: item.qid, versions: item.versions.map(v => v.qid), ready: true }));
      continue;
    }
    fs.writeFileSync(path.join(root, `confirmed-${item.qid}.html`), confirmation.html);
    const response = await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
    assert.ok(response.ok() && new URL(response.url()).origin === origin);
    const html = await response.text();
    fs.writeFileSync(path.join(root, `deleted-${item.qid}.html`), html);
    const result = new JSDOM(html).window.document;
    assert.deepEqual([...result.querySelectorAll(".alert-danger,.errorbox")].map(e => e.textContent.trim()).filter(Boolean), []);
    const fresh = await get(bankUrl(category));
    fs.writeFileSync(path.join(root, `bank-${item.cmid}-after.html`), fresh.html);
    assert.deepEqual(bankIds(document(fresh)).sort(), category.rows.map(q => q.qid).filter(qid => qid !== item.qid).sort(), "Only the approved bank entry may be removed");
    journal.push({ cmid: item.cmid, qid: item.qid, entryId: item.entryId, versions: item.versions.map(v => v.qid), deletedAt: new Date().toISOString() });
    fs.writeFileSync(journalFile, JSON.stringify(journal, null, 2));
    console.log(JSON.stringify({ qid: item.qid, deleted: true }));
  }
  if (process.argv.includes("--apply")) {
    for (const a of references.activities) {
      const doc = document(await get(`${origin}/mod/${a.type}/edit.php?cmid=${a.id}`));
      assert.deepEqual(slots(doc), a.questions, `Preserve all question assignments in activity ${a.id}`);
    }
    console.log("All 13 activity question assignments preserved");
  }
} finally { await context.dispose(); }
