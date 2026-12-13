import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const COURSE_ID = "16855";
const ORIGIN = "https://artzi.lms.education.gov.il";
const COURSE_URL = `${ORIGIN}/course/view.php?id=${COURSE_ID}`;
const OUTPUT_DIR = path.resolve("output/qa/live/gemara-unit-sections");
const STORAGE_STATE = process.env.MOODLE_STORAGE_STATE_PATH
  ?? "output/qa/live/moodle-storage-state.json";

const UNIT_NAMES = [
  "יחידה 1-2 - היזק ראייה",
  "יחידה 2 - היזק ראייה",
  "יחידה 3 - היזק ראייה",
  "יחידה 4 - היזק ראייה",
  "יחידה 5 - בניית בית כנסת",
  "יחידה 6 - הורדוס ובבא בן בוטא",
  "יחידה 7 - בירור שאר דיני משנת השותפים",
  "יחידה 8 - כופים אותו חלק א - בניית בית שער והשתתפות בני העיר בשמיר העיר",
  "יחידה 9 - כופים אותו חלק ב - רבנן לא צריכי נטירות",
  "יחידה 10 - כופים אותו חלק ג - השתייכות פדיון שבויים",
  "יחידה 11 - כופים אותו חלק ד - גבאי צדקה ושררות על הציבור בכל נושא הצדקה",
  "יחידה 12 - כופים אותו חלק ה - מעלות הצדקה חלק א",
  "יחידה 13 - כופים אותו חלק ו - מעלות הצדקה חלק ב",
  "יחידה 14 - כופים אותו חלק ז - רבי עקיבא וטרונסופוס הרשע, חובת נתינת הצדקה כחלק מההשגחה האלוקית",
  "יחידה 15 - כופים אותו חלק ח - שכר נתינת הצדקה",
  "יחידה 16 - כופים אותו חלק ט - חסד לאומים חטאת קבלת צדקה מגוי",
];

const clean = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();

function writeJson(name, value) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function parseSections(html, url) {
  const documentValue = new JSDOM(html, { url }).window.document;
  const sections = [...documentValue.querySelectorAll("li.section")]
    .map((node) => {
      const sectionNumber = Number(node.id.match(/^section-(\d+)$/u)?.[1]);
      const editUrl = [...node.querySelectorAll("a[href]")]
        .map((link) => link.href)
        .find((href) => /\/course\/editsection\.php\?id=\d+/u.test(href));
      return {
        sectionNumber,
        sectionId: Number(editUrl?.match(/[?&]id=(\d+)/u)?.[1] ?? 0),
        title: clean(node.querySelector("h3.sectionname")?.textContent),
        editUrl: editUrl ?? null,
        activityIds: [...node.querySelectorAll("[id^='module-']")]
          .map((activity) => activity.id.replace("module-", "")),
      };
    })
    .filter((section) => Number.isInteger(section.sectionNumber) && section.sectionNumber > 0)
    .sort((left, right) => left.sectionNumber - right.sectionNumber);
  const addSectionUrl = [...documentValue.querySelectorAll("a[href]")]
    .map((link) => link.href)
    .find((href) => /\/course\/changenumsections\.php\?.*insertsection=0/u.test(href));
  return { addSectionUrl: addSectionUrl ?? null, sections };
}

function extractForm(form, pageUrl) {
  const fields = new URLSearchParams();
  for (const element of form.querySelectorAll("input,select,textarea")) {
    const name = element.getAttribute("name");
    if (!name || element.hasAttribute("disabled")) continue;
    if (element.tagName === "TEXTAREA") {
      fields.append(name, element.textContent ?? "");
      continue;
    }
    if (element.tagName === "SELECT") {
      const selected = [...element.querySelectorAll("option")].filter((option) => option.selected);
      for (const option of selected.length > 0 ? selected : [element.querySelector("option")].filter(Boolean)) {
        fields.append(name, option.value);
      }
      continue;
    }
    const type = (element.getAttribute("type") ?? "text").toLowerCase();
    if (["checkbox", "radio"].includes(type) && !element.hasAttribute("checked")) continue;
    if (["submit", "button", "image", "reset"].includes(type)) continue;
    fields.append(name, element.getAttribute("value") ?? "");
  }
  const submit = form.querySelector("button[type='submit'][name],input[type='submit'][name]");
  if (submit?.getAttribute("name")) {
    fields.set(submit.getAttribute("name"), submit.getAttribute("value") ?? "1");
  }
  return {
    action: new URL(form.getAttribute("action") || pageUrl, pageUrl).href,
    fields,
  };
}

const context = await request.newContext({ storageState: STORAGE_STATE, timeout: 120_000 });

async function readCourseEditPage() {
  const landing = await context.get(COURSE_URL, { failOnStatusCode: false });
  assert.ok(landing.ok(), `Course landing page failed: ${landing.status()}`);
  const landingHtml = await landing.text();
  const landingParsed = parseSections(landingHtml, landing.url());
  if (landingParsed.sections.every((section) => section.editUrl)) {
    return { ...landingParsed, html: landingHtml, url: landing.url() };
  }
  const sesskey = landingHtml.match(/"sesskey"\s*:\s*"([^"]+)"/u)?.[1]
    ?? landingHtml.match(/[?&]sesskey=([A-Za-z0-9]+)/u)?.[1];
  assert.ok(sesskey, "Course sesskey missing");
  const response = await context.get(
    `${COURSE_URL}&edit=on&sesskey=${encodeURIComponent(sesskey)}`,
    { failOnStatusCode: false },
  );
  assert.ok(response.ok(), `Course page failed: ${response.status()}`);
  const html = await response.text();
  const parsed = parseSections(html, response.url());
  assert.ok(parsed.sections.length > 0, "No editable course sections found; session may have expired");
  return { ...parsed, html, url: response.url() };
}

async function renameSection(section, expectedName) {
  assert.ok(section.editUrl, `Section ${section.sectionNumber} has no edit URL`);
  const response = await context.get(section.editUrl, { failOnStatusCode: false });
  assert.ok(response.ok(), `Section ${section.sectionNumber} edit page failed`);
  const html = await response.text();
  const documentValue = new JSDOM(html, { url: response.url() }).window.document;
  const form = documentValue.querySelector("form.mform, form[action*='editsection.php']");
  assert.ok(form, `Section ${section.sectionNumber} edit form missing`);
  const extracted = extractForm(form, response.url());
  extracted.fields.set("name", expectedName);
  const saved = await context.post(extracted.action, {
    data: extracted.fields.toString(),
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: ORIGIN,
      referer: response.url(),
    },
  });
  assert.ok(saved.ok(), `Section ${section.sectionNumber} save failed: ${saved.status()}`);
}

try {
  assert.equal(process.env.GEMARA_SECTION_APPLY, "true", "Set GEMARA_SECTION_APPLY=true for live changes");
  const before = await readCourseEditPage();
  writeJson("sections-before.json", before.sections);

  let current = before;
  while (current.sections.length < UNIT_NAMES.length) {
    assert.ok(current.addSectionUrl, "Add-section URL missing");
    const added = await context.get(current.addSectionUrl, { failOnStatusCode: false });
    assert.ok(added.ok(), `Add section failed: ${added.status()}`);
    current = await readCourseEditPage();
  }
  assert.ok(
    current.sections.length >= UNIT_NAMES.length,
    `Expected at least ${UNIT_NAMES.length} sections, found ${current.sections.length}`,
  );

  const renamed = [];
  for (let index = 0; index < UNIT_NAMES.length; index += 1) {
    const section = current.sections[index];
    const expectedName = UNIT_NAMES[index];
    if (clean(section.title) !== clean(expectedName)) {
      await renameSection(section, expectedName);
      renamed.push({ sectionNumber: section.sectionNumber, from: section.title, to: expectedName });
    }
  }

  const after = await readCourseEditPage();
  writeJson("sections-after.json", after.sections);
  const actualNames = after.sections.slice(0, UNIT_NAMES.length).map((section) => clean(section.title));
  assert.deepEqual(actualNames, UNIT_NAMES.map(clean), "Final section names do not match the tracker");

  const beforeActivities = new Set(before.sections.flatMap((section) => section.activityIds));
  const afterActivities = new Set(after.sections.flatMap((section) => section.activityIds));
  assert.ok(
    [...beforeActivities].every((activityId) => afterActivities.has(activityId)),
    "An existing course activity disappeared while creating sections",
  );

  const report = {
    courseId: COURSE_ID,
    createdSections: Math.max(0, after.sections.length - before.sections.length),
    expectedSectionCount: UNIT_NAMES.length,
    finalSectionCount: after.sections.length,
    preservedActivityCount: beforeActivities.size,
    renamed,
    units: after.sections.slice(0, UNIT_NAMES.length),
  };
  writeJson("section-creation-report.json", report);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await context.dispose();
}
