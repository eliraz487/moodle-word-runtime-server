import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const origin = "https://artzi.lms.education.gov.il";
const courseId = String(process.env.MOODLE_COURSE_ID ?? "").trim();
const sectionNumber = String(process.env.MOODLE_SECTION_NUMBER ?? "").trim();
const outputDir = path.resolve(
  process.env.MOODLE_BACKUP_OUTPUT_DIR
    ?? `output/qa/live/moodle-section-${courseId}-${sectionNumber}-backup`,
);
const storageState = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const api = String(process.env.QA_BASE_API ?? "").replace(/\/$/u, "");
const shallow = String(process.env.MOODLE_BACKUP_SHALLOW ?? "false").toLowerCase() === "true";
const expectedCmids = String(process.env.MOODLE_BACKUP_EXPECTED_CMIDS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

assert.ok(courseId && sectionNumber, "MOODLE_COURSE_ID and MOODLE_SECTION_NUMBER are required");
assert.ok(fs.existsSync(storageState), `Missing Moodle storage state: ${storageState}`);
fs.mkdirSync(outputDir, { recursive: true });

const clean = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const writeText = (name, value) => fs.writeFileSync(path.join(outputDir, name), value, "utf8");
const writeJson = (name, value) => writeText(name, `${JSON.stringify(value, null, 2)}\n`);

function assertAuthenticated(url, body) {
  assert.doesNotMatch(
    `${url}\n${body}`,
    /name=["']SAMLResponse["']|lgn\.edu\.gov\.il\/nidp\//iu,
    "Moodle session expired",
  );
}

async function get(context, url, name) {
  const response = await context.get(url, { failOnStatusCode: false, timeout: 120_000 });
  const body = await response.text();
  assert.ok(response.ok(), `HTTP ${response.status()} for ${url}`);
  assertAuthenticated(response.url(), body);
  writeText(name, body);
  return { body, url: response.url() };
}

async function apiPost(route, payload) {
  if (!api) return null;
  const response = await fetch(`${api}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(180_000),
  });
  const body = await response.json();
  assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

const context = await request.newContext({
  storageState,
  ignoreHTTPSErrors: true,
  extraHTTPHeaders: { "Accept-Language": "he-IL,he;q=0.9,en;q=0.8" },
});

try {
  const courseUrl = `${origin}/course/view.php?id=${courseId}&section=${sectionNumber}`;
  const course = await get(context, courseUrl, "course.html");
  const documentValue = new JSDOM(course.body, { url: course.url }).window.document;
  const section = documentValue.querySelector(`#section-${sectionNumber}`);
  assert.ok(section, `Section ${sectionNumber} not found`);
  writeText("section.html", section.outerHTML);

  const activities = Array.from(section.querySelectorAll("[id^='module-']")).map((node) => {
    const anchor = node.querySelector("a[href*='/mod/'][href*='view.php?id=']");
    const url = anchor?.href ?? null;
    return {
      cmid: node.getAttribute("data-cmid") || node.id.replace(/^module-/u, ""),
      name: clean(
        node.querySelector(".activity-item")?.getAttribute("data-activityname")
          || node.querySelector(".activityname, .instancename")?.textContent,
      ),
      type: url?.match(/\/mod\/([^/]+)\/view\.php/iu)?.[1] ?? null,
      url,
    };
  }).filter((activity) => activity.cmid);

  if (expectedCmids.length > 0) {
    assert.deepEqual(
      activities.map((activity) => activity.cmid).sort(),
      [...expectedCmids].sort(),
      "The live section no longer matches the approved replacement scope",
    );
  }

  const state = JSON.parse(fs.readFileSync(storageState, "utf8"));
  const cookieHeader = state.cookies
    .filter((cookie) => cookie.domain.replace(/^\./u, "") === "artzi.lms.education.gov.il")
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
  const backedUp = [];

  for (const activity of activities) {
    if (shallow) {
      backedUp.push(activity);
      continue;
    }
    const files = [];
    const targets = [
      ["view", activity.url],
      ["settings", `${origin}/course/modedit.php?update=${activity.cmid}&return=1`],
    ];
    if (activity.type === "moeworksheets") {
      targets.push(
        ["questions", `${origin}/mod/moeworksheets/edit.php?cmid=${activity.cmid}`],
        ["content", `${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${activity.cmid}`],
      );
    }
    for (const [label, url] of targets) {
      if (!url) continue;
      const fileName = `${activity.cmid}-${label}.html`;
      const result = await get(context, url, fileName);
      files.push({ label, fileName, sha256: digest(result.body), finalUrl: result.url });
    }

    if (activity.type === "moeworksheets" && api) {
      const questions = await apiPost("/render/moodle-worksheet-questions", {
        worksheetUrl: activity.url,
        cookieHeader,
      });
      const content = await apiPost("/render/moodle-worksheet-content-pages", {
        worksheetUrl: activity.url,
        cookieHeader,
      });
      writeJson(`${activity.cmid}-questions.json`, questions);
      writeJson(`${activity.cmid}-content.json`, content);
      backedUp.push({
        ...activity,
        files,
        questionCount: questions.questionCount,
        contentCount: content.contentCount,
      });
    } else {
      backedUp.push({ ...activity, files });
    }
  }

  const manifest = {
    capturedAt: new Date().toISOString(),
    courseId,
    sectionNumber,
    title: clean(section.querySelector(".sectionname")?.textContent),
    activityCount: backedUp.length,
    activities: backedUp,
  };
  writeJson("manifest.json", manifest);
  console.log(JSON.stringify({
    courseId,
    sectionNumber,
    title: manifest.title,
    activityCount: manifest.activityCount,
    worksheets: backedUp.filter((activity) => activity.type === "moeworksheets").length,
  }));
} finally {
  await context.dispose();
}
