import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize, targets, editQuestionUrl } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
const courseUrl = process.env.MOODLE_SETTINGS_COURSE_URL;
const referenceUrl = process.env.MOODLE_SETTINGS_REFERENCE_URL;
const out = path.resolve(process.env.MOODLE_SETTINGS_AUDIT_DIR ?? "output/qa/live/berakhot-worksheet-settings");
assert.ok(origin && courseUrl && referenceUrl, "Moodle origin, course URL and reference URL are required");
assert.equal(new URL(courseUrl).origin, origin);
assert.equal(new URL(referenceUrl).origin, origin);
const courseId = new URL(courseUrl).searchParams.get("id");
const section = new URL(courseUrl).searchParams.get("section");
const referenceId = new URL(referenceUrl).searchParams.get("update");
assert.ok(courseId && section && referenceId);
assert.ok(!targets.map(String).includes(referenceId), "Never edit the reference");
const apply = process.argv.includes("--apply");
const verifyOnly = process.argv.includes("--verify");
fs.mkdirSync(out, { recursive: true });
const save = (name, data) => fs.writeFileSync(path.join(out, name), JSON.stringify(data, null, 2));
const load = name => JSON.parse(fs.readFileSync(path.join(out, name), "utf8"));
const normalize = value => String(value).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = node => node?.textContent?.replace(/\s+/gu, " ").trim() ?? "";
const effective = f => f.checked ?? normalize(f.value);
const fixedNames = new Set([
  "showdescription", "overduehandling", "attempts", "grademethod", "navmethod", "questionside",
  "shuffleanswers", "preferredbehaviour", "canredoquestions", "attemptonlast", "showuserpicture",
  "decimalpoints", "questiondecimalpoints", "showblocks", "browsersecurity", "subnet",
  "honestycheckrequired", "allowofflineattempts", "enablewizard",
]);
const isFixed = name => fixedNames.has(name)
  || /^(attempt|correctness|maxmarks|marks|specificfeedback|generalfeedback|rightanswer|overallfeedback)(during|immediately|open|closed)$/.test(name)
  || /^(timelimit|graceperiod|delay1|delay2)\[(number|timeunit|enabled)\]$/.test(name)
  || /^(timeopen|timeclose)\[enabled\]$/.test(name);
const isFeedback = name => /^feedbacktext\[\d+\]\[text\]$|^feedbackboundaries\[\d+\]$/.test(name);
const safeFields = form => fields(form).filter(f => !/passw|secret|token/i.test(f.name)).map(({ options, ...f }) => ({ ...f, value: normalize(f.value) }));
const compact = list => list.map(f => [f.name, effective(f)]);

const ctx = await contextForMoodle();
async function getDoc(url) {
  const r = await ctx.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin, `Read failed: ${new URL(url).pathname}`);
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
async function settings(cmid) {
  const form = await readForm(ctx, `${origin}/course/modedit.php?update=${cmid}&return=1`);
  assert.equal(form.querySelector('[name="update"]').value, String(cmid));
  if (String(cmid) !== referenceId) assert.equal(form.querySelector('[name="course"]').value, courseId);
  return form;
}
async function activities() {
  const d = await getDoc(courseUrl);
  const root = d.querySelector(`#section-${section}`) ?? d.querySelector(`[data-section="${section}"]`);
  assert.ok(root, "Target section not found");
  const items = [...root.querySelectorAll("li.activity")].map(li => {
    const a = li.querySelector(".activityname a[href*='/mod/'],.activityinstance a[href*='/mod/']");
    if (!a) return null;
    const u = new URL(a.href);
    return { id: u.searchParams.get("id"), type: u.pathname.split("/")[2], name: text(li.querySelector(".instancename")) || text(a) };
  }).filter(Boolean);
  assert.deepEqual(items.filter(i => i.type === "moeworksheets").map(i => Number(i.id)).sort(), [...targets].sort());
  return items;
}
async function contentSnapshot(cmid) {
  const edit = await getDoc(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  const slots = [];
  let page = null;
  for (const node of edit.querySelectorAll("li.page,li.slot")) {
    if (node.classList.contains("page")) { page = node.id; continue; }
    const a = node.querySelector(".activityinstance a[href]");
    assert.ok(a, `Missing question link ${cmid}/${node.id}`);
    const qid = new URL(a.href).searchParams.get("id");
    assert.ok(qid);
    const qform = await readForm(ctx, editQuestionUrl(cmid, qid));
    const qfields = compact(safeFields(qform).filter(f => !/^hint\[\d+\]\[itemid\]$/.test(f.name)));
    const preview = node.querySelector("a.preview[href]");
    slots.push({ id: node.id, page, qid, type: [...node.classList].find(c => c.startsWith("qtype_")),
      name: text(node.querySelector(".questionname")), maxmark: preview ? new URL(preview.href).searchParams.get("maxmark") : text(node.querySelector(".instancemaxmark")),
      versions: [...node.querySelectorAll("select.version-selection option")].map(o => [o.value, o.selected, text(o)]), fields: qfields });
  }
  assert.ok(slots.length, `${cmid}: no questions`);
  const connections = [];
  for (const a of edit.querySelectorAll("a[href*='connect.php']")) {
    const u = new URL(a.href);
    if (connections.some(c => c.page === u.searchParams.get("page"))) continue;
    const d = await getDoc(u.href);
    const select = d.querySelector("select[name='contents']");
    assert.ok(select, `Missing connection form ${cmid}`);
    connections.push({ page: u.searchParams.get("page"), contentId: select.value });
  }
  const list = await getDoc(`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  const contents = [];
  for (const a of list.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")) {
    const id = new URL(a.href).searchParams.get("id");
    if (contents.some(c => c.id === id)) continue;
    const d = await getDoc(a.href);
    assert.ok(d.querySelector("textarea[name='html_editor[text]']"));
    contents.push({ id, name: d.querySelector("[name='additionalcontentname']")?.value,
      type: d.querySelector("[name='contenttype']:checked")?.value,
      html: normalize(d.querySelector("textarea[name='html_editor[text]']").value) });
  }
  assert.ok(connections.length, `${cmid}: no worksheet pages`);
  return { slots, connections, contents };
}
function desiredFields(source, target) {
  const targetFields = fields(target);
  const result = fields(source).filter(f => isFixed(f.name) && targetFields.some(t => t.name === f.name))
    // Berakhot's two-try question policy overrides the exemplar's unlimited adaptive mode.
    .map(f => f.name === "preferredbehaviour" ? { ...f, value: "interactive" }
      : f.name === "canredoquestions" ? { ...f, value: "0" } : f);
  for (const f of result) {
    const t = targetFields.find(t => t.name === f.name);
    if (t.options) assert.ok(t.options.some(o => o.value === f.value), `Unsupported ${f.name}=${f.value}`);
  }
  return result;
}
function feedbackFields(form) { return safeFields(form).filter(f => isFeedback(f.name)); }
function preservedSettings(form) {
  return compact(safeFields(form).filter(f => !isFixed(f.name) && !isFeedback(f.name)
    && !/^(timeopen|timeclose|completionexpected)\[/.test(f.name)));
}
function planFor(source, target) {
  const current = fields(target);
  return desiredFields(source, target).filter(f => effective(f) !== effective(current.find(t => t.name === f.name)))
    .map(f => ({ name: f.name, before: effective(current.find(t => t.name === f.name)), after: effective(f) }));
}
function checkSettings(source, target) {
  const current = fields(target);
  for (const f of desiredFields(source, target)) assert.equal(effective(current.find(t => t.name === f.name)), effective(f), `Settings mismatch: ${f.name}`);
  assert.deepEqual(compact(feedbackFields(target)), compact(feedbackFields(source)), "Overall feedback mismatch");
}
async function applySettings(source, target) {
  const params = serialize(target);
  for (const f of desiredFields(source, target)) params.set(f.name, String(typeof f.checked === "boolean" ? Number(f.checked) : f.value));
  const repeat = source.querySelector("[name='boundary_repeats']")?.value;
  assert.ok(repeat !== undefined);
  for (const f of feedbackFields(source)) assert.ok(!/draftfile\.php|@@PLUGINFILE@@/.test(f.value), "Feedback attachments need a separate migration");
  // Moodle rebuilds its repeatable feedback fields from this submitted count.
  for (const name of [...params.keys()]) if (/^feedback(text|boundaries)\[/.test(name)) params.delete(name);
  params.set("boundary_repeats", repeat);
  for (const f of feedbackFields(source)) {
    params.set(f.name, f.value);
    const match = /^feedbacktext\[(\d+)\]/.exec(f.name);
    if (match) {
      const base = `feedbacktext[${match[1]}]`;
      params.set(`${base}[format]`, "1");
      params.set(`${base}[itemid]`, target.querySelector(`[name='${base}[itemid]']`)?.value ?? "0");
    }
  }
  params.delete("repaginatenow");
  const action = new URL(target.action);
  assert.equal(action.origin, origin);
  assert.equal(action.pathname, "/course/modedit.php");
  const response = await ctx.post(action.href, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
  assert.ok(response.ok() && new URL(response.url()).origin === origin, "Settings save failed");
  const d = new JSDOM(await response.text()).window.document;
  const errors = [...d.querySelectorAll(".alert-danger,.invalid-feedback,.error")].map(text).filter(Boolean);
  assert.equal(errors.length, 0, `Moodle validation: ${errors.join("; ")}`);
  assert.ok(!d.querySelector("form [name='update']"), "Moodle returned the settings form instead of saving");
}

try {
  const source = await settings(referenceId);
  const sourceFields = safeFields(source);
  const activityBefore = await activities();
  if (!fs.existsSync(path.join(out, "activities.json"))) save("activities.json", activityBefore);
  else assert.deepEqual(activityBefore, load("activities.json"), "Activity list changed since audit");
  if (!fs.existsSync(path.join(out, "reference.json"))) save("reference.json", sourceFields);
  else assert.deepEqual(compact(sourceFields.filter(f => isFixed(f.name) || isFeedback(f.name))), compact(load("reference.json").filter(f => isFixed(f.name) || isFeedback(f.name))), "Reference settings changed");
  const reports = [];
  for (const cmid of targets) {
    let form = await settings(cmid);
    console.log(`${cmid}: reading settings and complete question/content snapshot`);
    const before = await contentSnapshot(cmid);
    const baselineFile = `baseline-${cmid}.json`;
    const exists = fs.existsSync(path.join(out, baselineFile));
    if (!exists) {
      assert.ok(!verifyOnly, "Verification requires an existing baseline");
      save(baselineFile, { protectedSettings: preservedSettings(form), settings: safeFields(form), content: before });
    }
    const baseline = load(baselineFile);
    assert.deepEqual(preservedSettings(form), baseline.protectedSettings, "Protected settings changed since audit");
    assert.deepEqual(before, baseline.content, "Content changed since audit; stop without overwriting manual changes");
    const changes = planFor(source, form);
    const feedbackChanged = hash(compact(feedbackFields(source))) !== hash(compact(feedbackFields(form)));
    const report = { cmid, name: form.querySelector("[name='name']").value, changes, feedbackChanged,
      unavailable: sourceFields.filter(f => /^(completion|enable_classification|text$)/.test(f.name) && !fields(form).some(t => t.name === f.name)).map(f => f.name),
      questionCount: before.slots.length, worksheetPages: before.connections.length, contentPages: before.contents.length };
    save(`plan-${cmid}.json`, report);
    if (apply && (changes.length || feedbackChanged)) {
      form = await settings(cmid);
      assert.deepEqual(preservedSettings(form), baseline.protectedSettings);
      save(`pending-${cmid}.json`, { started: new Date().toISOString(), cmid });
      await applySettings(source, form);
      const after = await contentSnapshot(cmid);
      assert.deepEqual(after, baseline.content, `Content/assignments changed after save: ${cmid}`);
      save(`verified-content-${cmid}.json`, { hash: hash(after), questions: after.slots.length, pages: after.connections.length, contents: after.contents.length });
      console.log(`${cmid}: saved; all question, answer, content and assignment checks passed`);
    }
    if (apply || verifyOnly) {
      const afterForm = await settings(cmid);
      checkSettings(source, afterForm);
      assert.deepEqual(preservedSettings(afterForm), baseline.protectedSettings, "Protected settings changed after save");
      save(`settings-${cmid}-after.json`, safeFields(afterForm));
      report.verified = true;
    }
    save(`result-${cmid}.json`, report);
    reports.push(report);
    console.log(JSON.stringify({ cmid, changes: changes.length, feedbackChanged, questionCount: report.questionCount, worksheetPages: report.worksheetPages, verified: report.verified ?? false }));
  }
  assert.deepEqual(await activities(), activityBefore, "Course activity order or names changed");
  save("report.json", { mode: apply ? "apply" : verifyOnly ? "verify" : "audit", referenceId, courseId, section, reports });
} finally { await ctx.dispose(); }
