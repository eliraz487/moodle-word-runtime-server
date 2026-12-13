import fs from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const COURSE_ID = "16845";
const SECTION_NUMBER = "1";
const COURSE_URL = `${ORIGIN}/course/view.php?id=${COURSE_ID}&section=${SECTION_NUMBER}`;
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const APPLY = String(process.env.BERAKHOT_COURSE_NORMALIZE_APPLY ?? "false").toLowerCase() === "true";
const OUTPUT_DIR = path.resolve(
  process.env.BERAKHOT_COURSE_NORMALIZE_OUTPUT
    ?? `output/qa/live/berakhot-course-16845-normalize-${new Date().toISOString().slice(0, 10)}`,
);

const TARGETS = [
  { cmid: "1843923", name: "1. מבוא: ברכות ו, א" },
  { cmid: "1843919", name: "2. ברכות על פירות וירקות, ברכת שהכל" },
  { cmid: "1843920", name: "3. ברכת 'שהכול נהיה בדברו'" },
  { cmid: "1843921", name: "4. פת טפלה למאכל אחר" },
  { cmid: "1843922", name: "5. ברכה אחרונה" },
];

const OBSOLETE_CMIDS = new Set(["1839890", "1839891"]);

function ensureOutputDir() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function writeText(fileName, value) {
  ensureOutputDir();
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), String(value ?? ""), "utf8");
}

function writeJson(fileName, value) {
  writeText(fileName, `${JSON.stringify(value, null, 2)}\n`);
}

function cleanText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

async function getHtml(context, url, backupName = null) {
  const response = await context.get(url, { failOnStatusCode: false, timeout: 120_000 });
  const html = await response.text();
  if (!response.ok()) {
    throw new Error(`HTTP ${response.status()} while reading ${url}`);
  }
  if (/name=["']SAMLResponse["']|lgn\.edu\.gov\.il\/nidp\//iu.test(`${response.url()} ${html}`)) {
    throw new Error("Moodle storage state is not authenticated.");
  }
  if (backupName) writeText(backupName, html);
  return { document: new JSDOM(html, { url: response.url() }).window.document, html, url: response.url() };
}

function listSectionActivities(documentValue) {
  const section = documentValue.querySelector(`#section-${SECTION_NUMBER}`) ?? documentValue;
  return Array.from(section.querySelectorAll("[id^='module-']"))
    .map((node) => ({
      cmid: node.getAttribute("data-cmid") || node.id.replace(/^module-/u, ""),
      name: cleanText(
        node.querySelector(".activity-item")?.getAttribute("data-activityname")
          || node.querySelector(".activityname, .instancename")?.textContent,
      ),
    }))
    .filter((item, index, items) =>
      item.cmid && items.findIndex((candidate) => candidate.cmid === item.cmid) === index
    );
}

function serializeForm(form) {
  const params = new URLSearchParams();
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name], button[name]")) {
    if (control.disabled || !control.name) continue;
    const tagName = control.tagName.toLowerCase();
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (["file", "button", "reset"].includes(type)) continue;
    if ((type === "checkbox" || type === "radio") && !control.checked) continue;
    if (type === "submit" && control.name !== "submitbutton") continue;
    if (tagName === "button" && control.name !== "submitbutton") continue;
    if (tagName === "select" && control.multiple) {
      for (const option of control.selectedOptions) params.append(control.name, option.value);
      continue;
    }
    params.append(control.name, control.value ?? control.getAttribute("value") ?? "");
  }
  if (!params.has("submitbutton")) params.set("submitbutton", "שמירת שינויים");
  return params;
}

function findSettingsForm(documentValue) {
  return Array.from(documentValue.querySelectorAll("form")).find((form) =>
    form.querySelector("input[name='name']")
      && form.querySelector("input[name='update'], input[name='coursemodule']")
  ) ?? null;
}

async function renameWorksheet(context, target) {
  const settingsUrl = `${ORIGIN}/course/modedit.php?update=${target.cmid}&return=1`;
  const before = await getHtml(context, settingsUrl, `before-settings-${target.cmid}.html`);
  const form = findSettingsForm(before.document);
  const nameInput = form?.querySelector("input[name='name']");
  if (!form || !nameInput) throw new Error(`Could not find settings form for ${target.cmid}`);
  const currentName = cleanText(nameInput.value);
  if (!APPLY || currentName === target.name) {
    return { cmid: target.cmid, beforeName: currentName, afterName: currentName, changed: false };
  }

  nameInput.value = target.name;
  const response = await context.post(form.action, {
    data: serializeForm(form).toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 120_000,
  });
  const submitHtml = await response.text();
  writeText(`rename-submit-${target.cmid}.html`, submitHtml);
  if (!response.ok()) throw new Error(`Rename failed for ${target.cmid}: HTTP ${response.status()}`);

  const after = await getHtml(context, settingsUrl, `after-settings-${target.cmid}.html`);
  const afterName = cleanText(findSettingsForm(after.document)?.querySelector("input[name='name']")?.value);
  if (afterName !== target.name) {
    throw new Error(`Worksheet ${target.cmid} was not renamed. Current name: ${afterName || "(empty)"}`);
  }
  return { cmid: target.cmid, beforeName: currentName, afterName, changed: true };
}

async function backupWorksheet(context, cmid) {
  const pages = [
    ["view", `${ORIGIN}/mod/moeworksheets/view.php?id=${cmid}`],
    ["questions", `${ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`],
    ["content", `${ORIGIN}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`],
    ["settings", `${ORIGIN}/course/modedit.php?update=${cmid}&return=1`],
  ];
  for (const [label, url] of pages) {
    await getHtml(context, url, `backup-${cmid}-${label}.html`);
  }
}

function findDeleteForm(documentValue) {
  return Array.from(documentValue.querySelectorAll("form")).find((form) =>
    form.querySelector("input[name='confirm'][value='1']")
      && form.querySelector("input[name='delete']")
      && form.querySelector("input[name='sesskey']")
  ) ?? null;
}

async function deleteWorksheet(context, cmid) {
  const confirmUrl = `${ORIGIN}/course/mod.php?sr=${SECTION_NUMBER}&delete=${cmid}`;
  const confirmation = await getHtml(context, confirmUrl, `delete-confirm-${cmid}.html`);
  const form = findDeleteForm(confirmation.document);
  if (!form) throw new Error(`Could not find deletion confirmation form for ${cmid}`);
  if (!APPLY) return { cmid, deleted: false };

  const response = await context.post(form.action, {
    data: serializeForm(form).toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 120_000,
  });
  const html = await response.text();
  writeText(`delete-submit-${cmid}.html`, html);
  if (!response.ok()) throw new Error(`Deletion failed for ${cmid}: HTTP ${response.status()}`);
  return { cmid, deleted: true };
}

async function main() {
  ensureOutputDir();
  const context = await request.newContext({
    storageState: STORAGE_STATE_PATH,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "Accept-Language": "he-IL,he;q=0.9,en;q=0.8" },
  });
  try {
    const beforePage = await getHtml(context, COURSE_URL, "course-before.html");
    const beforeActivities = listSectionActivities(beforePage.document);
    const requiredCmids = new Set([...TARGETS.map((target) => target.cmid), ...OBSOLETE_CMIDS]);
    const missingBefore = [...requiredCmids].filter(
      (cmid) => !beforeActivities.some((activity) => activity.cmid === cmid),
    );
    if (missingBefore.length > 0) {
      throw new Error(`Expected worksheets are missing before normalization: ${missingBefore.join(", ")}`);
    }
    writeJson("activities-before.json", beforeActivities);

    for (const activity of beforeActivities.filter((item) => requiredCmids.has(item.cmid))) {
      await backupWorksheet(context, activity.cmid);
    }

    const renames = [];
    for (const target of TARGETS) renames.push(await renameWorksheet(context, target));

    const deletions = [];
    for (const cmid of OBSOLETE_CMIDS) deletions.push(await deleteWorksheet(context, cmid));

    const afterPage = await getHtml(context, COURSE_URL, "course-after.html");
    const afterActivities = listSectionActivities(afterPage.document);
    writeJson("activities-after.json", afterActivities);

    if (APPLY) {
      const remainingObsolete = afterActivities.filter((activity) => OBSOLETE_CMIDS.has(activity.cmid));
      if (remainingObsolete.length > 0) {
        throw new Error(`Obsolete worksheets still exist: ${remainingObsolete.map((item) => item.cmid).join(", ")}`);
      }
      for (const target of TARGETS) {
        const activity = afterActivities.find((item) => item.cmid === target.cmid);
        if (!activity || activity.name !== target.name) {
          throw new Error(`Final verification failed for ${target.cmid}: ${activity?.name ?? "missing"}`);
        }
      }
    }

    const report = {
      apply: APPLY,
      courseUrl: COURSE_URL,
      beforeActivities,
      renames,
      deletions,
      afterActivities,
      verified: APPLY,
    };
    writeJson("report.json", report);
    console.log(JSON.stringify(report, null, 2));
    await context.storageState({ path: STORAGE_STATE_PATH });
  } finally {
    await context.dispose();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
