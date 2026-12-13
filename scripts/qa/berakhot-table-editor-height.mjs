import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";
import { contextForMoodle, readForm, fields, serialize, targets } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN ?? "https://artzi.lms.education.gov.il";
const root = path.resolve(process.env.BERAKHOT_TABLE_HEIGHT_OUTPUT ?? "output/qa/live/berakhot-table-height-2026-10-28");
const viewportWidth = Number(process.env.BERAKHOT_TABLE_VIEWPORT_WIDTH ?? "1440");
assert.ok(Number.isInteger(viewportWidth) && viewportWidth >= 1024 && viewportWidth <= 2560);
const save = (file, value) => {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(value, null, 2));
};
const load = file => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const normalize = value => String(value ?? "").replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const digest = value => createHash("sha256").update(normalize(value)).digest("hex");
const compact = form => fields(form).map(({ options, ...field }) => field);
const fieldValue = (values, name) => values.find(field => field.name === name)?.value;
const fieldMap = values => Object.fromEntries(values.map(field => [field.name, field.checked ?? normalize(field.value)]));
const protectedFields = values => Object.fromEntries(Object.entries(fieldMap(values)).filter(([name]) => name !== "responsefieldlines"));
const plain = html => {
  const document = new JSDOM(html).window.document;
  const text = document.body.textContent.normalize("NFKC").replace(/[\s\u200e\u200f]+/gu, "");
  document.defaultView.close();
  return text;
};
const structuredResponse = question => /^(?:editor|editorfilepicker)$/.test(fieldValue(question.fields, "responseformat") ?? "")
  && (plain(fieldValue(question.fields, "responsetemplate[text]")).length > 0 || question.hasTable);

async function documentAt(context, url) {
  const response = await context.get(url, { timeout: 90_000 });
  assert.ok(response.ok() && new URL(response.url()).origin === origin, "Authenticated Moodle session required");
  return new JSDOM(await response.text(), { url: response.url() }).window.document;
}

function slots(document) {
  let page = 0;
  return [...document.querySelectorAll("li.page,li.slot")].flatMap(element => {
    if (element.classList.contains("page")) { page++; return []; }
    const link = element.querySelector(".activityinstance a");
    assert.ok(link);
    return [{ slot: element.id, page, qid: new URL(link.href).searchParams.get("id"), url: link.href,
      name: element.querySelector(".questionname")?.textContent,
      type: [...element.classList].find(name => name.startsWith("qtype_")),
      maxmark: new URL(element.querySelector("a.preview").href).searchParams.get("maxmark") }];
  });
}
const assignments = values => values.map(({ slot, page, name, type, maxmark }) => ({ slot, page, name, type, maxmark }));

async function snapshot(context, cmid, lesson) {
  const document = await documentAt(context, `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  const result = { cmid, lesson, slots: slots(document), open: [], content: [], connections: [] };
  const settings = await readForm(context, `${origin}/course/modedit.php?update=${cmid}&return=1`);
  assert.equal(settings.querySelector("[name=course]").value, "16845");
  result.name = settings.querySelector("[name=name]").value;
  result.settings = compact(settings);
  settings.ownerDocument.defaultView.close();
  for (const slot of result.slots.filter(slot => /qtype_essay(?:autograde)?$/.test(slot.type))) {
    const form = await readForm(context, slot.url);
    const values = compact(form);
    result.open.push({ ...slot, fields: values, hasTable: /<table\b/i.test(fieldValue(values, "responsetemplate[text]") ?? ""),
      lineOptions: [...form.querySelector("[name=responsefieldlines]").options].map(option => Number(option.value)) });
    form.ownerDocument.defaultView.close();
  }
  for (const link of document.querySelectorAll("a[href*='connect.php']")) {
    const page = new URL(link.href).searchParams.get("page");
    if (result.connections.some(item => item.page === page)) continue;
    const connection = await documentAt(context, link.href);
    result.connections.push({ page, contentId: connection.querySelector("[name=contents]").value });
    connection.defaultView.close();
  }
  document.defaultView.close();
  const list = await documentAt(context, `${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  for (const link of list.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")) {
    const id = new URL(link.href).searchParams.get("id");
    if (result.content.some(item => item.id === id)) continue;
    const content = await documentAt(context, link.href);
    const html = content.querySelector("[name='html_editor[text]']").value;
    result.content.push({ id, url: link.href, name: content.querySelector("[name=additionalcontentname]").value, html, hash: digest(html) });
    content.defaultView.close();
  }
  list.defaultView.close();
  return result;
}

async function audit(context) {
  assert.ok(!fs.existsSync(path.join(root, "audit.json")), "Keep the original audit; use a new output directory for a fresh baseline");
  const report = { courseId: 16845, auditedAt: new Date().toISOString(), lessons: [], tables: [] };
  for (const [index, cmid] of targets.entries()) {
    const before = await snapshot(context, cmid, index + 1);
    save(`before/lesson-${index + 1}.json`, before);
    report.lessons.push({ lesson: index + 1, cmid, name: before.name, open: before.open.length, slots: before.slots.length, content: before.content.length });
    for (const question of before.open.filter(question => question.hasTable)) {
      report.tables.push({ lesson: index + 1, cmid, page: question.page, slot: question.slot, qid: question.qid, lines: Number(fieldValue(question.fields, "responsefieldlines")) });
    }
    console.log(JSON.stringify({ audited: index + 1, tables: report.tables.length }));
  }
  save("audit.json", report);
}

async function teacherPreview(page, cmid) {
  await page.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`, { waitUntil: "networkidle", timeout: 90_000 });
  const continuation = page.getByRole("button", { name: "המשך בצפיה המוקדמת האחרונה", exact: true });
  if (await continuation.count()) {
    await continuation.click();
    await page.waitForLoadState("domcontentloaded");
    await page.getByRole("button", { name: "צפיה־מקדימה חדשה", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "תצוגה מקדימה", exact: true }).click();
  }
  await page.waitForURL("**/mod/moeworksheets/attempt.php?**", { timeout: 60_000 });
  assert.ok(await page.getByRole("button", { name: "צפיה־מקדימה חדשה", exact: true }).count(), "Only teacher previews may be inspected");
  return new URL(page.url());
}

async function measure(stage) {
  const audit = load("audit.json");
  const expectedResponses = audit.lessons.reduce((count, lesson) => count + load(`before/lesson-${lesson.lesson}.json`).open.filter(structuredResponse).length, 0);
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  const measured = [];
  const artifactStage = viewportWidth === 1440 ? stage : `${stage}-${viewportWidth}`;
  try {
    const context = await browser.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json", viewport: { width: viewportWidth, height: 1050 }, locale: "he-IL" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    for (const lesson of audit.lessons) {
      const baseline = load(`before/lesson-${lesson.lesson}.json`);
      const tables = baseline.open.filter(structuredResponse);
      if (!tables.length) continue;
      const attempt = await teacherPreview(page, lesson.cmid);
      for (const number of [...new Set(tables.map(question => question.page))]) {
        const url = new URL(attempt);
        url.searchParams.set("page", String(number - 1));
        await page.goto(url.href, { waitUntil: "networkidle", timeout: 90_000 });
        for (const question of tables.filter(question => question.page === number)) {
          const expected = plain(fieldValue(question.fields, "questiontext[text]"));
          const locators = page.locator(".que");
          let match;
          for (let index = 0; index < await locators.count(); index++) {
            const locator = locators.nth(index);
            const actual = await locator.locator(".qtext").textContent();
            if (actual.normalize("NFKC").replace(/[\s\u200e\u200f]+/gu, "") === expected) {
              assert.ok(!match, "Ambiguous question text within worksheet page");
              match = locator;
            }
          }
          assert.ok(match, `Table question missing from actual worksheet: ${question.qid}`);
          const iframe = match.locator(".tox-edit-area iframe");
          await iframe.waitFor({ state: "visible" });
          const frame = await (await iframe.elementHandle()).contentFrame();
          await frame.locator("body").waitFor();
          const content = await frame.evaluate(() => {
            const margin = getComputedStyle(document.body);
            const bottom = Math.max(0, ...[...document.querySelectorAll("table")].map(table => table.getBoundingClientRect().bottom + scrollY));
            return { tables: document.querySelectorAll("table").length, rows: [...document.querySelectorAll("table")].map(table => table.rows.length),
              requiredHeight: Math.ceil(Math.max(bottom, document.body.getBoundingClientRect().bottom + scrollY) + (parseFloat(margin.marginBottom) || 0) + 8),
              viewportHeight: innerHeight, viewportWidth: innerWidth };
          });
          const geometry = await match.evaluate((element, options) => {
            const textarea = element.querySelector("textarea[name$='_answer']");
            const iframe = element.querySelector(".tox-edit-area iframe");
            const editor = element.querySelector(".tox-tinymce");
            const probes = [];
            const clone = textarea.cloneNode(false);
            clone.removeAttribute("id"); clone.removeAttribute("name"); clone.removeAttribute("hidden");
            clone.style.cssText = "display:block!important;visibility:hidden;position:absolute;left:-10000px;top:0;height:auto;min-height:0;max-height:none;";
            clone.style.width = `${iframe.getBoundingClientRect().width}px`;
            textarea.parentElement.append(clone);
            for (const rows of options) { clone.rows = rows; probes.push({ rows, height: clone.getBoundingClientRect().height }); }
            clone.remove();
            return { currentRows: textarea.rows, questionWidth: element.getBoundingClientRect().width,
              editorHeight: editor.getBoundingClientRect().height, iframeHeight: iframe.getBoundingClientRect().height,
              chromeHeight: editor.getBoundingClientRect().height - iframe.getBoundingClientRect().height, probes };
          }, question.lineOptions);
          const options = geometry.probes.filter(option => option.rows >= geometry.currentRows);
          const chosen = options.find(option => Math.max(175, option.height) - geometry.chromeHeight >= content.requiredHeight)
            ?? options.at(-1);
          assert.ok(chosen);
          const record = { lesson: lesson.lesson, cmid: lesson.cmid, page: number, slot: question.slot, originalQuestionId: question.qid,
            ...content, ...geometry, browserViewportWidth: viewportWidth, chosenRows: content.viewportHeight >= content.requiredHeight ? geometry.currentRows : chosen.rows,
            fullyVisible: content.viewportHeight >= content.requiredHeight - 2 };
          measured.push(record);
          fs.mkdirSync(path.join(root, artifactStage), { recursive: true });
          await match.screenshot({ path: path.join(root, artifactStage, `lesson-${lesson.lesson}-page-${number}-${question.slot}.png`) });
          save(`${artifactStage}-measurements.json`, measured);
          console.log(JSON.stringify({ lesson: lesson.lesson, page: number, slot: question.slot, current: geometry.currentRows, chosen: record.chosenRows, viewport: content.viewportHeight, required: content.requiredHeight, fits: record.fullyVisible }));
        }
      }
    }
    assert.equal(measured.length, expectedResponses);
    if (stage === "before") save("plan.json", measured.filter(item => item.chosenRows > item.currentRows));
    if (stage === "after") assert.ok(measured.every(item => item.fullyVisible), "Some tables remain clipped; inspect measurements before increasing again");
    await context.close();
  } finally {
    await browser.close();
  }
}

async function apply(context) {
  const changes = load("plan.json");
  const receipts = [];
  for (const change of changes) {
    const baseline = load(`before/lesson-${change.lesson}.json`);
    const original = baseline.open.find(question => question.slot === change.slot);
    const document = await documentAt(context, `${origin}/mod/moeworksheets/edit.php?cmid=${change.cmid}`);
    const current = slots(document).find(question => question.slot === change.slot);
    assert.ok(current, "Question slot disappeared since audit");
    assert.deepEqual(assignments([current]), assignments([original]));
    document.defaultView.close();
    const form = await readForm(context, current.url);
    const currentFields = compact(form);
    assert.deepEqual(protectedFields(currentFields), protectedFields(original.fields), "Protected question settings changed since audit");
    const alreadyApplied = fieldValue(currentFields, "responsefieldlines") === String(change.chosenRows);
    if (!alreadyApplied) {
      form.querySelector("[name=responsefieldlines]").value = String(change.chosenRows);
      const response = await context.post(form.action, { data: serialize(form).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 90_000 });
      assert.ok(response.ok() && new URL(response.url()).origin === origin);
      const result = new JSDOM(await response.text()).window.document;
      assert.ok(!result.querySelector("textarea[name='questiontext[text]']"), "Moodle rejected the height setting");
      result.defaultView.close();
    }
    form.ownerDocument.defaultView.close();
    const active = await documentAt(context, `${origin}/mod/moeworksheets/edit.php?cmid=${change.cmid}`);
    const updated = slots(active).find(question => question.slot === change.slot);
    active.defaultView.close();
    const afterForm = await readForm(context, updated.url);
    const after = compact(afterForm);
    assert.deepEqual(protectedFields(after), protectedFields(original.fields));
    assert.equal(fieldValue(after, "responsefieldlines"), String(change.chosenRows));
    afterForm.ownerDocument.defaultView.close();
    receipts.push({ ...change, activeQuestionId: updated.qid, fields: after, alreadyApplied });
    save("applied.json", receipts);
    console.log(JSON.stringify({ updated: updated.qid, lesson: change.lesson, page: change.page, rows: change.chosenRows, done: receipts.length, total: changes.length }));
  }
}

async function verify(context) {
  const report = [];
  const changes = load("plan.json");
  for (const lesson of load("audit.json").lessons) {
    const before = load(`before/lesson-${lesson.lesson}.json`);
    const after = await snapshot(context, lesson.cmid, lesson.lesson);
    assert.deepEqual(assignments(after.slots), assignments(before.slots));
    assert.deepEqual(after.connections, before.connections);
    assert.deepEqual(after.content.map(({ id, name, hash }) => ({ id, name, hash })), before.content.map(({ id, name, hash }) => ({ id, name, hash })));
    for (const original of before.open) {
      const current = after.open.find(question => question.slot === original.slot);
      assert.ok(current);
      const change = changes.find(change => change.slot === original.slot);
      if (change) {
        assert.deepEqual(protectedFields(current.fields), protectedFields(original.fields));
        assert.equal(fieldValue(current.fields, "responsefieldlines"), String(change.chosenRows));
      } else assert.deepEqual(fieldMap(current.fields), fieldMap(original.fields));
    }
    save(`after/lesson-${lesson.lesson}.json`, after);
    report.push({ lesson: lesson.lesson, cmid: lesson.cmid, open: after.open.length, content: after.content.length, assignmentsPreserved: true, contentAndGradingPreserved: true });
    save("verification.json", report);
    console.log(JSON.stringify({ verified: lesson.lesson, done: report.length }));
  }
}

const mode = process.argv[2];
assert.ok(["audit", "measure", "apply", "verify", "visual"].includes(mode), "Choose audit, measure, apply, verify or visual");
if (mode === "measure" || mode === "visual") await measure(mode === "measure" ? "before" : "after");
else {
  const context = await contextForMoodle();
  try {
    if (mode === "audit") await audit(context);
    if (mode === "apply") await apply(context);
    if (mode === "verify") await verify(context);
  } finally { await context.dispose(); }
}
