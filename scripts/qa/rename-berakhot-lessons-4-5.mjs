import fs from "node:fs";
import path from "node:path";

import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.BERAKHOT_45_RENAME_OUTPUT
    ?? "output/qa/live/berakhot-lessons-4-5-rename-2026-09-02",
);
const TARGETS = [
  { cmid: "1843921", name: "4. פת טפלה למאכל אחר" },
  { cmid: "1843922", name: "5. ברכה אחרונה" },
];

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function writeText(fileName, value) {
  fs.writeFileSync(path.join(OUTPUT_DIR, fileName), String(value ?? ""), "utf8");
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
      && form.querySelector("input[name='update'], input[name='coursemodule']"),
  ) ?? null;
}

async function readSettings(context, target, phase) {
  const url = `${ORIGIN}/course/modedit.php?update=${target.cmid}&return=1`;
  const response = await context.get(url, { failOnStatusCode: false, timeout: 120_000 });
  const html = await response.text();
  writeText(`${phase}-settings-${target.cmid}.html`, html);
  if (!response.ok()) throw new Error(`HTTP ${response.status()} while reading ${url}`);
  if (/name=["']SAMLResponse["']|lgn\.edu\.gov\.il\/nidp\//iu.test(`${response.url()} ${html}`)) {
    throw new Error("Moodle storage state is not authenticated.");
  }
  const documentValue = new JSDOM(html, { url: response.url() }).window.document;
  const form = findSettingsForm(documentValue);
  const nameInput = form?.querySelector("input[name='name']");
  if (!form || !nameInput) throw new Error(`Could not find settings form for ${target.cmid}.`);
  return { form, name: String(nameInput.value ?? "").trim(), nameInput };
}

async function renameWorksheet(context, target) {
  const before = await readSettings(context, target, "before");
  if (before.name === target.name) {
    return { ...target, beforeName: before.name, afterName: before.name, changed: false };
  }

  before.nameInput.value = target.name;
  const response = await context.post(before.form.action, {
    data: serializeForm(before.form).toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 120_000,
  });
  const html = await response.text();
  writeText(`submit-${target.cmid}.html`, html);
  if (!response.ok()) throw new Error(`Rename failed for ${target.cmid}: HTTP ${response.status()}.`);

  const after = await readSettings(context, target, "after");
  if (after.name !== target.name) {
    throw new Error(`Worksheet ${target.cmid} was not renamed: ${after.name || "(empty)"}.`);
  }
  return { ...target, beforeName: before.name, afterName: after.name, changed: true };
}

const context = await request.newContext({
  storageState: STORAGE_STATE_PATH,
  ignoreHTTPSErrors: true,
  extraHTTPHeaders: { "Accept-Language": "he-IL,he;q=0.9,en;q=0.8" },
});

try {
  const results = [];
  for (const target of TARGETS) results.push(await renameWorksheet(context, target));
  const report = {
    finishedAt: new Date().toISOString(),
    results,
    verified: results.every((result) => result.afterName === result.name),
  };
  writeText("report.json", `${JSON.stringify(report, null, 2)}\n`);
  await context.storageState({ path: STORAGE_STATE_PATH });
  console.log(JSON.stringify(report, null, 2));
} finally {
  await context.dispose();
}
