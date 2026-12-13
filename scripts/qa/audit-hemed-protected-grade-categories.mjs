import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const COURSE_ID = "16829";
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const BEFORE_TREE_PATH = path.resolve(
  process.env.HEMED_GRADE_TREE_BEFORE
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/grade-tree-before.html",
);
const DISCOVERED_UNITS_PATH = path.resolve(
  process.env.HEMED_GRADE_DISCOVERED_UNITS
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/grade-categories-dry-after-bulk/discovered-units.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_PROTECTED_GRADE_AUDIT_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/protected-grade-audit-final",
);

for (const requiredPath of [STORAGE_STATE_PATH, BEFORE_TREE_PATH, DISCOVERED_UNITS_PATH]) {
  if (!fs.existsSync(requiredPath)) throw new Error(`Missing required file: ${requiredPath}`);
}
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function cleanText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function writeJson(name, value) {
  fs.writeFileSync(
    path.join(OUTPUT_DIR, name),
    `${JSON.stringify(value, null, 2)}\n`,
    "utf8",
  );
}

function assertAuthenticated(responseUrl, body) {
  if (
    new URL(responseUrl).hostname !== new URL(ORIGIN).hostname
    || /lgn\.edu\.gov\.il|name=["']SAMLRequest["']|id=["']userName["']/iu.test(body)
  ) {
    throw new Error(`Moodle session is not authenticated: ${responseUrl}`);
  }
}

function parseGradeItems(body, url) {
  const dom = new JSDOM(body, { url });
  try {
    const items = new Map();
    for (const row of dom.window.document.querySelectorAll("tr[id^='grade-item-ig']")) {
      const itemId = row.id.match(/grade-item-ig(\d+)/u)?.[1] ?? "";
      const anchor = Array.from(row.querySelectorAll("a[href*='/mod/'][href*='/view.php?id=']"))
        .find((candidate) => {
          try {
            const candidateUrl = new URL(candidate.href, ORIGIN);
            return /^\/mod\/[^/]+\/view\.php$/u.test(candidateUrl.pathname)
              && Boolean(candidateUrl.searchParams.get("id"));
          } catch {
            return false;
          }
        });
      if (!itemId || !anchor) continue;
      const activityUrl = new URL(anchor.href, ORIGIN);
      const cmid = cleanText(activityUrl.searchParams.get("id"));
      if (!cmid) continue;
      items.set(cmid, {
        cmid,
        itemId,
        name: cleanText(row.querySelector(".rowtitle")?.textContent ?? anchor.textContent),
        parentCategoryId: cleanText(row.getAttribute("data-parent-category")).replace(/^cg/u, ""),
      });
    }
    return items;
  } finally {
    dom.window.close();
  }
}

async function fetchCurrentTree(context) {
  const url = `${ORIGIN}/grade/edit/tree/index.php?id=${COURSE_ID}`;
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await context.get(url, {
        failOnStatusCode: false,
        timeout: 180_000,
      });
      const body = await response.text();
      assertAuthenticated(response.url(), body);
      if (response.ok()) return { body, url: response.url() };
      lastError = new Error(`HTTP ${response.status()} ${url}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
  }
  throw lastError ?? new Error("Could not read the current grade tree");
}

async function main() {
  const discovered = JSON.parse(fs.readFileSync(DISCOVERED_UNITS_PATH, "utf8"));
  const protectedActivities = (discovered.protectedUnits ?? [])
    .flatMap((unit) => (unit.activities ?? []).map((activity) => ({
      cmid: cleanText(activity.cmid),
      unit: cleanText(unit.title),
    })))
    .filter((activity) => activity.cmid);
  const protectedByCmid = new Map(
    protectedActivities.map((activity) => [activity.cmid, activity]),
  );

  const beforeBody = fs.readFileSync(BEFORE_TREE_PATH, "utf8");
  const beforeItems = parseGradeItems(
    beforeBody,
    `${ORIGIN}/grade/edit/tree/index.php?id=${COURSE_ID}`,
  );

  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const current = await fetchCurrentTree(context);
    const afterItems = parseGradeItems(current.body, current.url);
    if (afterItems.size === 0) throw new Error("Current grade tree contains no activity items");

    const comparisons = Array.from(protectedByCmid, ([cmid, activity]) => {
      const before = beforeItems.get(cmid);
      const after = afterItems.get(cmid);
      if (!before && !after) return null;
      return {
        afterCategoryId: after?.parentCategoryId ?? "",
        beforeCategoryId: before?.parentCategoryId ?? "",
        cmid,
        foundAfter: Boolean(after),
        foundBefore: Boolean(before),
        ok: Boolean(before && after && before.parentCategoryId === after.parentCategoryId),
        unit: activity.unit,
      };
    }).filter(Boolean);
    const differences = comparisons.filter((row) => !row.ok);
    const summary = {
      afterGradeItemCount: afterItems.size,
      beforeGradeItemCount: beforeItems.size,
      changedCount: differences.length,
      generatedAt: new Date().toISOString(),
      protectedGradeItemCount: comparisons.length,
      unchangedCount: comparisons.filter((row) => row.ok).length,
    };
    writeJson("comparisons.json", comparisons);
    writeJson("differences.json", differences);
    writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    if (differences.length > 0) process.exitCode = 2;
  } finally {
    await context.dispose();
  }
}

await main();
