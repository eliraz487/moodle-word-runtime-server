import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, serialize } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.ok(origin, "MOODLE_ORIGIN is required");
const apply = process.argv.includes("--apply");
const out = path.resolve(process.env.MOODLE_CATEGORY_RENAME_OUTPUT ?? `output/qa/live/berakhot-category-names-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const targets = [[1843923, "295136"], [1843919, "295125"], [1843920, "295128"], [1843921, "295131"], [1843922, "295134"], [1844144, "295336"]];
const formClass = "qbank_managecategories\\form\\question_category_edit_form";
fs.mkdirSync(out, { recursive: true });
const context = await contextForMoodle();
const report = [];
const save = (name, value) => fs.writeFileSync(path.join(out, name), typeof value === "string" ? value : JSON.stringify(value, null, 2), { flag: "wx" });

async function page(url, artifact) {
  const response = await context.get(url, { timeout: 120000 });
  assert.ok(response.ok());
  assert.equal(new URL(response.url()).origin, origin);
  const html = await response.text();
  if (artifact) save(artifact, html);
  return new JSDOM(html, { url: response.url() }).window.document;
}

function metadata(doc, categoryId) {
  const node = doc.querySelector(`#category-${categoryId}`);
  assert.ok(node);
  const edit = node.querySelector("a[data-action='addeditcategory'][data-actiontype='edit']");
  assert.ok(edit);
  return { categoryid: categoryId, contextid: node.dataset.contextid, parent: `${node.dataset.parent},${node.dataset.contextid}`,
    sortorder: node.dataset.sortorder, cmid: edit.dataset.cmid, courseid: edit.dataset.courseid,
    questioncount: edit.dataset.questioncount, name: node.dataset.categoryname,
    description: node.querySelector(".qbank_managecategories-description")?.innerHTML };
}

async function dynamicForm(sesskey, data) {
  const url = new URL("/lib/ajax/service.php", origin);
  url.search = new URLSearchParams({ sesskey, info: "core_form_dynamic_form" }).toString();
  const response = await context.post(url.href, { timeout: 120000, data: [{ index: 0, methodname: "core_form_dynamic_form", args: { form: formClass, formdata: data.toString() } }] });
  assert.ok(response.ok());
  assert.equal(new URL(response.url()).origin, origin);
  const result = (await response.json())[0];
  assert.ok(result && !result.error && !result.exception, "Category form request failed");
  return result.data;
}

function slots(doc) {
  let pageId;
  const result = [];
  for (const node of doc.querySelectorAll("li.page, li.slot")) {
    if (node.classList.contains("page")) { pageId = node.id; continue; }
    const link = node.querySelector(".activityinstance a");
    const preview = node.querySelector("a.preview");
    result.push({ slot: node.id, page: pageId, qid: new URL(link.href).searchParams.get("id"),
      name: node.querySelector(".questionname")?.textContent, type: [...node.classList].find(c => c.startsWith("qtype_")),
      maxmark: new URL(preview.href).searchParams.get("maxmark") });
  }
  assert.ok(result.length);
  return result;
}

async function bank(cmid, meta, stage) {
  const url = new URL("/question/edit.php", origin);
  url.search = new URLSearchParams({ cmid: String(cmid), cat: `${meta.categoryid},${meta.contextid}`, qperpage: "1000", qpage: "0",
    filter: JSON.stringify({ category: { jointype: 1, values: [meta.categoryid], filteroptions: { includesubcategories: "0" } }, hidden: { jointype: 1, values: [0] } }) }).toString();
  const doc = await page(url.href, `${cmid}-bank-${stage}.html`);
  const filter = JSON.parse(doc.querySelector("[data-filtercondition]").dataset.filtercondition).filter;
  assert.deepEqual(filter.category.values, [meta.categoryid]);
  assert.equal(filter.category.filteroptions.includesubcategories, "0");
  return [...doc.querySelectorAll("input[type='checkbox'][name^='q']")].filter(n => /^q\d+$/.test(n.name)).map(n => n.name.slice(1)).sort();
}

try {
  for (const [cmid, categoryId] of targets) {
    const settings = await readForm(context, `${origin}/course/modedit.php?update=${cmid}&return=1`);
    assert.equal(settings.querySelector("[name='course']").value, "16845");
    const worksheetName = settings.querySelector("[name='name']").value.trim();
    assert.ok(worksheetName);
    const desiredName = `בררת־מחדל של ${worksheetName}`;
    const editUrl = `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`;
    const edit = await page(editUrl, `${cmid}-worksheet-before.html`);
    assert.equal(edit.querySelector(".addnewquestion input[name='category']").value.split(",")[0], categoryId);
    const beforeSlots = slots(edit);
    const manageUrl = `${origin}/question/bank/managecategories/category.php?cmid=${cmid}`;
    const manage = await page(manageUrl, `${cmid}-categories-before.html`);
    const before = metadata(manage, categoryId);
    assert.equal(before.cmid, String(cmid));
    const beforeBank = await bank(cmid, before, "before");
    assert.deepEqual(beforeBank, beforeSlots.map(s => s.qid).sort());
    const sesskey = manage.querySelector("input[name='sesskey']")?.value
      ?? manage.documentElement.innerHTML.match(/[?&]sesskey=([a-zA-Z0-9]+)/)?.[1];
    assert.ok(sesskey);
    const { name, description, ...launch } = before;
    const loaded = await dynamicForm(sesskey, new URLSearchParams(launch));
    assert.ok(!loaded.submitted && loaded.html);
    save(`${cmid}-category-form-before.html`, loaded.html);
    const form = new JSDOM(loaded.html).window.document.querySelector("form");
    assert.ok(form);
    const data = serialize(form);
    data.delete("submitbutton");
    assert.equal(data.get("name"), before.name);
    const changed = before.name !== desiredName;
    if (apply && changed) {
      // Submit Moodle's original category form with only its name changed.
      const original = Object.fromEntries(data);
      data.set("name", desiredName);
      assert.deepEqual(Object.fromEntries([...data].filter(([k]) => k !== "name")), Object.fromEntries(Object.entries(original).filter(([k]) => k !== "name")));
      const saved = await dynamicForm(sesskey, data);
      assert.ok(saved.submitted, "Category rename did not submit");
    }
    const after = metadata(await page(manageUrl, `${cmid}-categories-after.html`), categoryId);
    assert.equal(after.name, apply ? desiredName : before.name);
    assert.deepEqual({ ...after, name: before.name }, before, "Only the category name may change");
    assert.deepEqual(slots(await page(editUrl, `${cmid}-worksheet-after.html`)), beforeSlots);
    assert.deepEqual(await bank(cmid, after, "after"), beforeBank);
    const entry = { cmid, categoryId, worksheetName, beforeName: before.name, desiredName, afterName: after.name,
      changed: apply && changed, needsChange: changed, questions: beforeSlots.length, questionAssignmentsPreserved: true };
    report.push(entry);
    save(`${cmid}-verified.json`, entry);
    console.log(JSON.stringify(entry));
  }
  save("report.json", { mode: apply ? "apply" : "dry-run", checkedAt: new Date().toISOString(), report });
} finally { await context.dispose(); }
