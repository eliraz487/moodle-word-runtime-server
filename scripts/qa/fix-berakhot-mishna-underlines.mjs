import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, serialize } from "./audit-berakhot-review.mjs";
const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const finalFile = path.join(root, "1843923/final/after.json");
const snapshot = JSON.parse(fs.readFileSync(finalFile));
const content = snapshot.content.find(p => p.id === "71037");
const context = await contextForMoodle();
const norm = s => s.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
async function form() {
  const r = await context.get(content.url);
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  return new JSDOM(await r.text(), { url: r.url() }).window.document.querySelector("[name='html_editor[text]']").closest("form");
}
try {
  const f = await form(), html = f.querySelector("[name='html_editor[text]']").value;
  assert.equal(norm(html), norm(content.html));
  const dom = new JSDOM(html, { includeNodeLocations: true }), edits = [];
  for (const p of dom.window.document.querySelectorAll(".word-toshba-mishna p")) {
    if (!p.querySelector("u")) continue;
    const text = p.textContent, match = ["פֵּרוֹת הָאָרֶץ", "הַיְרָקוֹת"].find(t => text.includes(t));
    assert.ok(match);
    const at = text.indexOf(match), strong = dom.window.document.createElement("strong");
    strong.style.cssText = "text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:3px;";
    strong.textContent = match;
    const clone = p.cloneNode(false);
    clone.append(text.slice(0, at), strong, text.slice(at + match.length));
    assert.equal(clone.textContent, text);
    const loc = dom.nodeLocation(p);
    edits.push({ start: loc.startOffset, end: loc.endOffset, value: clone.outerHTML });
  }
  assert.equal(edits.length, 2);
  let updated = html;
  for (const e of edits.sort((a, b) => b.start - a.start)) updated = updated.slice(0, e.start) + e.value + updated.slice(e.end);
  const params = serialize(f);
  params.set("html_editor[text]", updated);
  const r = await context.post(f.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  const current = (await form()).querySelector("[name='html_editor[text]']").value;
  assert.equal(norm(current), norm(updated));
  fs.writeFileSync(path.join(root, "underline-followup.json"), JSON.stringify({ cmid: 1843923, id: "71037", before: content.html, html: current, textUnchanged: true }, null, 2));
  content.html = current;
  fs.writeFileSync(finalFile, JSON.stringify(snapshot, null, 2));
  console.log(JSON.stringify({ contentId: "71037", continuousUnderlines: 2, textUnchanged: true }));
} finally { await context.dispose(); }
