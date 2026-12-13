import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize, editQuestionUrl } from "./audit-berakhot-review.mjs";
const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const context = await contextForMoodle();
const results = [];
try {
  for (const [cmid, slot] of [[1843923, "slot-188473"], [1843920, "slot-188519"]]) {
    const r = await context.get(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
    const doc = new JSDOM(await r.text(), { url: r.url() }).window.document;
    const qid = new URL(doc.querySelector(`#${slot} .activityinstance a`).href).searchParams.get("id");
    const f = await readForm(context, editQuestionUrl(cmid, qid));
    assert.equal(f.querySelector("[name='responseformat']").value, "plain");
    assert.ok([...f.querySelector("[name='responseformat']").options].some(o => o.value === "editor"));
    const p = serialize(f);
    p.set("responseformat", "editor");
    const response = await context.post(f.action, { data: p.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
    assert.ok(response.ok() && new URL(response.url()).origin === origin);
    assert.ok(!new JSDOM(await response.text()).window.document.querySelector("textarea[name='questiontext[text]']"));
    results.push({ cmid, slot, qid, before: fields(f), changes: { responseformat: "editor" } });
    fs.writeFileSync(path.join(root, "qa-followup-applied.json"), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ cmid, slot, responseformat: "editor" }));
  }
} finally { await context.dispose(); }
