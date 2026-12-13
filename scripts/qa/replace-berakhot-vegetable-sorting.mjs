import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, serialize, fields } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const cmid = 1843923, oldSlot = "slot-188484";
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const baseline = JSON.parse(fs.readFileSync(path.join(root, String(cmid), "before.json")));
const old = baseline.slots.find(q => q.slot === oldSlot);
const stateFile = path.join(root, "vegetable-replacement.json");
const url = `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`;
const context = await contextForMoodle();
async function get(url) {
  const r = await context.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  const html = await r.text();
  return { html, d: new JSDOM(html, { url: r.url() }).window.document };
}
function slots(d) {
  let page;
  return [...d.querySelectorAll("li.page,li.slot")].flatMap(e => {
    if (e.classList.contains("page")) { page = e.id; return []; }
    const edit = e.querySelector(".activityinstance a[href*='question.php']");
    return [{ slot: e.id, page, qid: edit ? new URL(edit.href).searchParams.get("id") : null,
      preview: e.querySelector("a.preview")?.href, maxmark: e.querySelector(".maxmark")?.textContent.trim() }];
  });
}
try {
  const report = (await get(`${origin}/mod/moeworksheets/report.php?id=${cmid}&mode=overview`)).d;
  assert.ok(/ניסיונות מענה:\s*0/.test(report.querySelector("#region-main").textContent), "Existing learner attempts prevent replacing a question safely");
  const edit = await get(url), before = slots(edit.d);
  if (process.argv.includes("--create")) {
    assert.ok(!fs.existsSync(stateFile), "Replacement already created");
    assert.ok(before.some(q => q.slot === oldSlot));
    const add = edit.d.querySelector("a.addquestion[href*='category=']");
    assert.ok(add);
    const category = new URL(add.href).searchParams.get("category");
    const editor = new URL("/question/bank/editquestion/question.php", origin);
    for (const [name, value] of Object.entries({ courseid: "16845", category, cmid: String(cmid), returnurl: `/mod/moeworksheets/edit.php?cmid=${cmid}&addonpage=6`, appendqnumstring: "addquestion", qtype: "gapfill" })) editor.searchParams.set(name, value);
    const f = await readForm(context, editor.href), params = serialize(f);
    fs.writeFileSync(path.join(root, "vegetable-create-form.json"), JSON.stringify(fields(f), null, 2));
    const style = "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;direction:rtl;text-align:right;";
    const cell = "border:1px solid #b8d4e5;padding:16px;width:50%;";
    const row = `<tr><td style="${cell}">[אפונה|תפוחי אדמה|עגבניות]</td><td style="${cell}">[כרוב|סלרי|חסה]</td></tr>`;
    const question = `<div dir="rtl" style="${style}"><p><strong>18.</strong> מיינו את הפרטים הבאים לפי החלוקה של פירות הארץ וירקות. גררו כל פריט פעם אחת לעמודה המתאימה. סדר הפריטים בתוך כל עמודה אינו משנה.</p><table style="border-collapse:collapse;table-layout:fixed;width:100%;"><thead><tr><th scope="col" style="${cell}background:#f4f8fa;">פירות הארץ</th><th scope="col" style="${cell}background:#f4f8fa;">ירקות</th></tr></thead><tbody>${row.repeat(3)}</tbody></table></div>`;
    const values = {
      name: "עמוד 6 | שאלה 18 (מיון בגרירה)", "questiontext[text]": question,
      defaultmark: old.maxmark, delimitchars: "[]", answerdisplay: "dragdrop", fixedgapsize: "1", singleuse: "1", optionsaftertext: "1", noduplicates: "1", disableregex: "0",
      penalty: "0", "hint[0][text]": "<p>נסו שוב.</p>", "hint[1][text]": "", "hintclearwrong[0]": "1", "hintshownumcorrect[0]": "1",
    };
    for (const feedback of ["correctfeedback[text]", "partiallycorrectfeedback[text]", "incorrectfeedback[text]"]) values[feedback] = old.fields.find(f => f.name === feedback).value;
    for (const [name, value] of Object.entries(values)) params.set(name, value);
    const r = await context.post(f.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
    assert.ok(r.ok() && new URL(r.url()).origin === origin);
    const d = new JSDOM(await r.text()).window.document;
    assert.deepEqual([...d.querySelectorAll(".invalid-feedback,.error,.alert-danger")].map(e => e.textContent.trim()).filter(Boolean), []);
    assert.ok(!d.querySelector("textarea[name='questiontext[text]']"));
    const after = slots((await get(url)).d), created = after.filter(q => !before.some(old => old.slot === q.slot));
    assert.equal(created.length, 1);
    assert.equal(created[0].page, "page-6");
    fs.writeFileSync(stateFile, JSON.stringify({ cmid, oldSlot, oldQid: old.qid, expectedMaxmark: old.maxmark, before, created: created[0] }, null, 2));
    console.log(JSON.stringify({ created: created[0], oldPreservedUntilTest: true }));
  } else if (process.argv.includes("--finalize")) {
    const state = JSON.parse(fs.readFileSync(stateFile));
    const qa = JSON.parse(fs.readFileSync(path.join(root, "vegetable-preview-qa.json")));
    assert.ok(qa.passed && qa.qid === state.created.qid, "Pass native preview tests before removing old worksheet slot");
    assert.ok(!state.finalized);
    const ajax = new URL(edit.html.match(/"ajaxurl":"([^"]+)"/)[1].replaceAll("\\/", "/"), origin);
    assert.equal(ajax.origin, origin);
    const moeworksheetsid = edit.html.match(/"moeworksheetsid":"(\d+)"/)[1];
    const sesskey = edit.d.querySelector("input[name='sesskey']")?.value ?? edit.html.match(/[?&]sesskey=([a-zA-Z0-9]+)/)?.[1];
    assert.ok(sesskey);
    const mark = await context.post(ajax.href, { form: { sesskey, courseid: "16845", moeworksheetsid, class: "resource", field: "updatemaxmark", id: state.created.slot.replace("slot-", ""), maxmark: state.expectedMaxmark } });
    assert.ok(mark.ok() && Object.hasOwn(await mark.json(), "instancemaxmark"));
    const marked = slots((await get(url)).d).find(q => q.slot === state.created.slot);
    assert.equal(new URL(marked.preview).searchParams.get("maxmark"), state.expectedMaxmark);
    if (before.some(q => q.slot === oldSlot)) {
      const r = await context.post(ajax.href, { form: { sesskey, courseid: "16845", moeworksheetsid, class: "resource", field: "deletemultiple", ids: oldSlot.replace("slot-", "") } });
      assert.ok(r.ok());
    }
    // Same payload as Moodle's native resource drag/drop handler.
    const node = edit.d.getElementById(state.created.slot);
    const sectionId = node.closest("li.section")?.id?.replace(/^section-/, "");
    assert.ok(sectionId && /^\d+$/.test(sectionId));
    const index = state.before.findIndex(q => q.slot === oldSlot);
    const previousid = state.before[index - 1].slot.replace("slot-", "");
    const move = await context.post(ajax.href, { form: { sesskey, courseid: "16845", moeworksheetsid, class: "resource", field: "move", id: state.created.slot.replace("slot-", ""), previousid, page: "6", sectionId } });
    assert.ok(move.ok());
    const after = slots((await get(url)).d);
    assert.ok(!after.some(q => q.slot === oldSlot));
    assert.equal(after.length, baseline.slots.length);
    assert.deepEqual(after.map(q => [q.slot, q.page]), state.before.map(q => q.slot === oldSlot ? [state.created.slot, q.page] : [q.slot, q.page]));
    state.finalized = true;
    state.after = after;
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    console.log(JSON.stringify({ replaced: oldSlot, with: state.created.slot, oldQuestionRemainsInBank: true, positionPreserved: true }));
  } else throw new Error("Specify --create or --finalize");
} finally { await context.dispose(); }
