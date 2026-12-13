import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN ?? "https://artzi.lms.education.gov.il";
const courseId = "16845";
const root = path.resolve(process.env.MISHNA_RESPONSE_OUTPUT ?? "output/qa/live/mishna-open-response-2026-10-22");
const selectedId = process.env.MISHNA_RESPONSE_ONLY_QID;
const selectedWorksheets = new Set((process.env.MISHNA_RESPONSE_ONLY_CMIDS ?? "").split(",").map(value => value.trim()).filter(Boolean));
const save = (name, data) => {
  const target = path.join(root, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(data, null, 2));
};
const load = name => JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
const normalize = value => String(value ?? "").replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const compactFields = form => fields(form).map(({ options, ...field }) => field);
const fieldMap = values => Object.fromEntries(values.map(field => [field.name, field.checked ?? normalize(field.value)]));
const value = (values, name) => values.find(field => field.name === name)?.value;
const matches = (values, changes) => Object.entries(changes).every(([name, next]) => {
  const field = values.find(field => field.name === name);
  return (field?.checked ?? field?.value) === next;
});
const hash = text => createHash("sha256").update(normalize(text)).digest("hex");
const mutable = new Set(["responsefieldlines", "minwordenabled", "minwordlimit", "correctfeedback[text]", "itemcount", "allowsimilarity"]);
function hasResponseTemplate(values) {
  const document = new JSDOM(value(values, "responsetemplate[text]") ?? "").window.document;
  const structured = document.body.textContent.trim().length > 0 || Boolean(document.querySelector("table,img,iframe,video,audio"));
  document.defaultView.close();
  return structured;
}
const protectedFields = values => {
  const preserveHeight = hasResponseTemplate(values);
  return Object.fromEntries(Object.entries(fieldMap(values)).filter(([key]) => !mutable.has(key) || (key === "responsefieldlines" && preserveHeight)));
};
function worksheetSettings(values) {
  const result = fieldMap(values);
  for (const setting of ["timeopen", "timeclose", "completionexpected"]) {
    if (result[`${setting}[enabled]`] === false) {
      for (const part of ["day", "month", "year", "hour", "minute"]) delete result[`${setting}[${part}]`];
    }
  }
  return result;
}

async function forEachLimited(items, callback, concurrency = 3) {
  let cursor = 0;
  let failure;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (!failure && cursor < items.length) {
      const item = items[cursor++];
      try { await callback(item); } catch (error) { failure ??= error; }
    }
  }));
  if (failure) throw failure;
}

async function getDoc(context, url) {
  const response = await context.get(url, { timeout: 60_000 });
  assert.ok(response.ok() && new URL(response.url()).origin === origin, "Authenticated Moodle request failed");
  const document = new JSDOM(await response.text(), { url: response.url() }).window.document;
  assert.ok(!document.querySelector("input[name='SAMLRequest'],input[name='userName']"), "Moodle session expired");
  return document;
}

function slots(document) {
  let page;
  return [...document.querySelectorAll("li.page,li.slot")].flatMap(element => {
    if (element.classList.contains("page")) { page = element.id; return []; }
    const link = element.querySelector(".activityinstance a");
    assert.ok(link, "Question edit link missing");
    return [{
      slot: element.id, page, qid: new URL(link.href).searchParams.get("id"), url: link.href,
      name: element.querySelector(".questionname")?.textContent,
      type: [...element.classList].find(name => name.startsWith("qtype_")),
      maxmark: new URL(element.querySelector("a.preview").href).searchParams.get("maxmark"),
      previewUrl: element.querySelector("a.preview").href,
    }];
  });
}

async function currentSlot(context, before) {
  const document = await getDoc(context, `${origin}/mod/moeworksheets/edit.php?cmid=${before.cmid}`);
  const current = slots(document).find(slot => slot.slot === before.slot);
  document.defaultView.close();
  assert.ok(current, `Question slot disappeared: ${before.slot}`);
  for (const key of ["page", "name", "type", "maxmark"]) assert.equal(current[key], before[key], `Question assignment changed: ${before.slot} ${key}`);
  return current;
}

const slotAssignments = values => values.map(({ qid, url, previewUrl, ...slot }) => slot);

function moodleWordCount(html) {
  const document = new JSDOM(html).window.document;
  const inline = new Set(["A", "B", "DEL", "EM", "I", "INS", "S", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "U"]);
  const voidTags = new Set(["AREA", "BASE", "BR", "COL", "EMBED", "HR", "IMG", "INPUT", "LINK", "META", "PARAM", "SOURCE", "TRACK", "WBR"]);
  // Match Moodle count_words(), including block boundaries and Unicode separators, not the TinyMCE status counter.
  for (const element of document.body.querySelectorAll("*")) {
    if (element.tagName === "BR" || (!inline.has(element.tagName) && !voidTags.has(element.tagName))) {
      element.append(document.createTextNode(" "));
    }
  }
  const count = document.body.textContent.split(/[\p{Z}\p{Cc}\u2013\u2014]+/u).filter(Boolean).length;
  document.defaultView.close();
  return count;
}

async function layout(context, cmid) {
  const document = await getDoc(context, `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  const result = { cmid, slots: slots(document), connections: [], content: [] };
  const settings = await readForm(context, `${origin}/course/modedit.php?update=${cmid}&return=1`);
  assert.equal(settings.querySelector("[name='course']").value, courseId);
  result.settings = compactFields(settings);
  for (const link of document.querySelectorAll("a[href*='connect.php']")) {
    const page = new URL(link.href).searchParams.get("page");
    if (result.connections.some(item => item.page === page)) continue;
    const connection = await getDoc(context, link.href);
    result.connections.push({ page, contentId: connection.querySelector("[name='contents']")?.value });
    connection.defaultView.close();
  }
  document.defaultView.close();
  const list = await getDoc(context, `${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  for (const link of list.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")) {
    const id = new URL(link.href).searchParams.get("id");
    if (result.content.some(item => item.id === id)) continue;
    const content = await getDoc(context, link.href);
    const html = content.querySelector("[name='html_editor[text]']")?.value;
    assert.notEqual(html, undefined, "Content editor missing");
    result.content.push({ id, name: content.querySelector("[name='additionalcontentname']").value, hash: hash(html) });
    content.defaultView.close();
  }
  list.defaultView.close();
  return result;
}

async function audit(context) {
  const main = await getDoc(context, `${origin}/course/view.php?id=${courseId}`);
  assert.ok(main.title.includes("משנה"), "Wrong course");
  const sections = [...main.querySelectorAll("li.section[id^='section-']")].map(element => Number(element.id.split("-")[1]));
  main.defaultView.close();
  const targets = new Map();
  for (const section of sections) {
    const document = await getDoc(context, `${origin}/course/view.php?id=${courseId}&section=${section}`);
    for (const link of document.querySelectorAll("a[href*='/mod/moeworksheets/view.php']")) {
      const cmid = new URL(link.href).searchParams.get("id");
      targets.set(cmid, { cmid, section, name: link.textContent.trim() });
    }
    document.defaultView.close();
  }
  const report = { courseId, auditedAt: new Date().toISOString(), worksheets: [], questions: [] };
  for (const target of targets.values()) {
    const before = await layout(context, target.cmid);
    save(`before/worksheet-${target.cmid}.json`, { ...target, ...before });
    const open = before.slots.filter(slot => /qtype_essay(?:autograde)?$/.test(slot.type));
    for (const slot of open) {
      const form = await readForm(context, slot.url);
      const data = { ...slot, cmid: target.cmid, worksheetName: target.name, fields: compactFields(form) };
      data.hasTable = /<table\b/i.test(value(data.fields, "responsetemplate[text]") ?? "");
      save(`before/question-${slot.qid}.json`, data);
      report.questions.push({ qid: slot.qid, cmid: target.cmid, type: slot.type, hasTable: data.hasTable,
        lines: value(data.fields, "responsefieldlines"), auto: value(data.fields, "enableautograde"),
        itemtype: value(data.fields, "itemtype"), itemcount: value(data.fields, "itemcount"),
        bandcount: value(data.fields, "bandcount[0]"), feedback: value(data.fields, "correctfeedback[text]"),
        minWords: value(data.fields, "minwordlimit"),
      });
      form.ownerDocument.defaultView.close();
    }
    report.worksheets.push({ ...target, slots: before.slots.length, open: open.length, content: before.content.length });
    save("audit.json", report);
    console.log(JSON.stringify({ audited: target.name, open: open.length, questionsSoFar: report.questions.length }));
  }
  return report;
}

function desired(before) {
  const template = value(before.fields, "responsetemplate[text]") ?? "";
  const templateWords = moodleWordCount(template);
  const changes = { minwordenabled: true, minwordlimit: String(5 + templateWords) };
  // Structured responses need measured worksheet-space, not a blanket five-line limit.
  if (!hasResponseTemplate(before.fields)) changes.responsefieldlines = "5";
  if (before.type === "qtype_essayautograde") {
    assert.equal(value(before.fields, "itemtype"), "2", "Existing marking must count words");
    if (value(before.fields, "enableautograde") === "1") changes.itemcount = "5";
    if (value(before.fields, "bandcount[0]") !== undefined) {
      assert.equal(value(before.fields, "bandcount[0]"), "5", "Existing grade band differs");
      assert.equal(value(before.fields, "bandpercent[0]"), "100", "Existing grade band differs");
    }
    assert.ok(!before.fields.some(field => /^bandcount\[[1-9]\d*\]$/.test(field.name) && Number(field.value) > 0), "Additional grade bands need explicit review");
    changes["correctfeedback[text]"] = "<p>הוגש</p>";
    // Template headings are not student writing. Do not reject completed answer tables as copied text.
    if (templateWords) changes.allowsimilarity = "100";
  }
  return changes;
}

async function apply(context) {
  const report = load("audit.json");
  const plans = report.questions.filter(question => !selectedId || question.qid === selectedId).map(question => {
    const before = load(`before/question-${question.qid}.json`);
    return { before, changes: desired(before) };
  });
  save(selectedId ? `plan-${selectedId}.json` : "plan.json", plans.map(({ before, changes }) => ({ qid: before.qid, cmid: before.cmid, changes })));
  const applied = fs.existsSync(path.join(root, "applied.json")) ? load("applied.json") : [];
  function recordApplied(before, activeQuestionId) {
    const entry = { qid: before.qid, activeQuestionId, cmid: before.cmid, hasTable: before.hasTable };
    const previous = applied.findIndex(item => item.qid === before.qid);
    if (previous < 0) applied.push(entry); else applied[previous] = entry;
    save("applied.json", applied);
  }
  let done = 0;
  await forEachLimited(plans, async ({ before, changes }) => {
    const receiptPath = path.join(root, `after/question-${before.qid}.json`);
    if (fs.existsSync(receiptPath)) {
      const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
      if (matches(receipt.fields, changes)) {
        recordApplied(before, receipt.activeQuestionId);
        done++;
        console.log(JSON.stringify({ saved: receipt.activeQuestionId, done, total: plans.length, receiptAlreadyMatches: true }));
        return;
      }
    }
    const active = await currentSlot(context, before);
    const form = await readForm(context, active.url);
    const current = compactFields(form);
    assert.deepEqual(protectedFields(current), protectedFields(before.fields), `Protected fields changed since audit: ${before.qid}`);
    for (const [name, next] of Object.entries(changes)) {
      const element = form.querySelector(`[name='${name}']`);
      assert.ok(element, `Missing setting: ${name}`);
      if (typeof next === "boolean") element.checked = next;
      else element.value = next;
      element.disabled = false;
    }
    const alreadyApplied = matches(current, changes);
    if (!alreadyApplied) {
      const params = serialize(form);
      const response = await context.post(form.action, {
        data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 90_000,
      });
      assert.ok(response.ok() && new URL(response.url()).origin === origin, `Question save failed: ${before.qid} HTTP ${response.status()}`);
      const saved = new JSDOM(await response.text()).window.document;
      assert.ok(!saved.querySelector("textarea[name='questiontext[text]']"), `Moodle rejected question settings: ${before.qid}`);
      saved.defaultView.close();
    }
    const updated = await currentSlot(context, before);
    const afterForm = await readForm(context, updated.url);
    const after = compactFields(afterForm);
    for (const [name, next] of Object.entries(changes)) {
      const field = after.find(field => field.name === name);
      assert.equal(field?.checked ?? field?.value, next, `Setting not persisted: ${before.qid} ${name}`);
    }
    assert.deepEqual(protectedFields(after), protectedFields(before.fields), `Save changed protected fields: ${before.qid}`);
    save(`after/question-${before.qid}.json`, { ...before, activeQuestionId: updated.qid, previewUrl: updated.previewUrl, fields: after });
    recordApplied(before, updated.qid);
    done++;
    console.log(JSON.stringify({ saved: updated.qid, worksheet: before.worksheetName, done, total: plans.length, alreadyApplied }));
    form.ownerDocument.defaultView.close();
    afterForm.ownerDocument.defaultView.close();
  });
}

async function verify(context, questionsOnly = false) {
  const report = load("audit.json");
  const targets = report.worksheets.filter(worksheet => !selectedWorksheets.size || selectedWorksheets.has(worksheet.cmid));
  const results = [];
  await forEachLimited(targets, async target => {
    const before = load(`before/worksheet-${target.cmid}.json`);
    let after;
    if (questionsOnly) {
      const document = await getDoc(context, `${origin}/mod/moeworksheets/edit.php?cmid=${target.cmid}`);
      after = { slots: slots(document) };
      document.defaultView.close();
    } else {
      after = await layout(context, target.cmid);
    }
    assert.deepEqual(slotAssignments(after.slots), slotAssignments(before.slots), `Changed question assignments: ${target.cmid}`);
    if (!questionsOnly) {
      for (const name of ["connections", "content"]) assert.deepEqual(after[name], before[name], `Changed worksheet ${target.cmid} ${name}`);
      assert.deepEqual(worksheetSettings(after.settings), worksheetSettings(before.settings), `Changed worksheet settings: ${target.cmid}`);
    }
    for (const question of report.questions.filter(question => question.cmid === target.cmid && (!selectedId || question.qid === selectedId))) {
      const original = load(`before/question-${question.qid}.json`);
      const active = after.slots.find(slot => slot.slot === original.slot);
      assert.ok(active);
      const form = await readForm(context, active.url);
      const current = compactFields(form);
      for (const [name, next] of Object.entries(desired(original))) {
        const field = current.find(field => field.name === name);
        assert.equal(field?.checked ?? field?.value, next, `Verification mismatch: ${question.qid} ${name}`);
      }
      assert.deepEqual(protectedFields(current), protectedFields(original.fields));
      form.ownerDocument.defaultView.close();
    }
    results.push({ cmid: target.cmid, name: target.name, verified: true, verifiedAt: new Date().toISOString(), questionsOnly });
    save(questionsOnly ? "question-verification.json" : selectedWorksheets.size ? "verification-partial.json" : "verification.json", results);
    console.log(JSON.stringify({ verified: target.name, worksheets: results.length, total: targets.length }));
  });
}

const mode = process.argv[2];
assert.ok(["audit", "apply", "verify", "verify-questions", "self-test"].includes(mode), "Choose audit, apply, verify, verify-questions or self-test");
if (mode === "self-test") {
  for (const [html, expected] of [["", 0], ["א<br>ב", 2], ["<p>א</p><p>ב</p>", 2],
    ["<table><tr><th>א</th><td>ב ג</td></tr></table>", 3], ["א–ב ג-ד", 3],
    ["<p>א&nbsp;ב</p><p><strong>ג</strong>ד</p>", 3], ["א — ב", 2]]) {
    assert.equal(moodleWordCount(html), expected, html);
  }
  const structured = [{ name: "responsetemplate[text]", value: "<table><tr><td>כותרת</td><td></td></tr></table>" }, { name: "responsefieldlines", value: "25" }];
  const ordinary = [{ name: "responsetemplate[text]", value: "" }, { name: "responsefieldlines", value: "10" }];
  assert.equal(hasResponseTemplate(structured), true);
  assert.equal(protectedFields(structured).responsefieldlines, "25");
  assert.equal(Object.hasOwn(desired({ type: "qtype_essay", fields: structured }), "responsefieldlines"), false);
  assert.equal(hasResponseTemplate(ordinary), false);
  assert.equal(desired({ type: "qtype_essay", fields: ordinary }).responsefieldlines, "5");
  console.log("Moodle response word count and structured-height contracts: 12 checks passed");
} else {
  const context = await contextForMoodle();
  try {
    if (mode === "audit") await audit(context);
    if (mode === "apply") await apply(context);
    if (mode === "verify") await verify(context);
    if (mode === "verify-questions") await verify(context, true);
  } finally {
    await context.dispose();
  }
}
