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
const MANIFEST_PATH = path.resolve(
  process.env.HEMED_CORRECTIONS_MANIFEST
    ?? "output/qa/live/hemed-course-corrections-manifest.json",
);
const PLAN_PATH = path.resolve(
  process.env.HEMED_GRADE_PLAN_CACHE
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/grade-categories-dry-after-timeout/plan.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_GRADE_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/grade-categories-bulk-completion",
);
const CONCURRENCY = Math.max(
  1,
  Math.min(2, Number.parseInt(process.env.HEMED_GRADE_CONCURRENCY ?? "2", 10) || 2),
);

for (const requiredPath of [STORAGE_STATE_PATH, MANIFEST_PATH, PLAN_PATH]) {
  if (!fs.existsSync(requiredPath)) throw new Error(`Missing required file: ${requiredPath}`);
}
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function cleanText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/[\u200e\u200f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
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

async function fetchBody(context, url, attempts = 4) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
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
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
  }
  throw lastError ?? new Error(`Could not read ${url}`);
}

function approvedPlan() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const allowedUnitTitles = new Set();
  const protectedCmids = new Set();
  for (const unit of manifest.units ?? []) {
    if (unit.protectedReason) {
      for (const worksheet of unit.worksheets ?? []) {
        const cmid = cleanText(worksheet.cmid);
        if (cmid) protectedCmids.add(cmid);
      }
      continue;
    }
    allowedUnitTitles.add(cleanText(unit.title));
  }

  const planFile = JSON.parse(fs.readFileSync(PLAN_PATH, "utf8"));
  const plans = planFile.plans ?? [];
  if (plans.length !== 29) throw new Error(`Expected 29 grade category plans; found ${plans.length}`);
  const seenCmids = new Set();
  for (const plan of plans) {
    if ((plan.existingCategoryIds ?? []).length !== 1) {
      throw new Error(`Expected one target category for ${plan.categoryName}`);
    }
    for (const unitTitle of plan.unitTitles ?? []) {
      if (!allowedUnitTitles.has(cleanText(unitTitle))) {
        throw new Error(`Unapproved unit in grade plan: ${unitTitle}`);
      }
    }
    for (const item of plan.gradeItems ?? []) {
      const cmid = cleanText(item.cmid);
      if (!cmid || seenCmids.has(cmid)) throw new Error(`Invalid or duplicate cmid in plan: ${cmid}`);
      if (protectedCmids.has(cmid)) throw new Error(`Protected cmid found in grade plan: ${cmid}`);
      seenCmids.add(cmid);
    }
  }
  if (seenCmids.size !== 481) {
    throw new Error(`Expected 481 approved grade items; found ${seenCmids.size}`);
  }
  return plans;
}

async function readSesskey(context) {
  const page = await fetchBody(
    context,
    `${ORIGIN}/course/view.php?id=${COURSE_ID}&section=0`,
  );
  const dom = new JSDOM(page.body, { url: page.url });
  try {
    const inputValue = dom.window.document.querySelector("input[name='sesskey']")?.value ?? "";
    const linkValue = Array.from(dom.window.document.querySelectorAll("a[href*='sesskey=']"))
      .map((anchor) => {
        try {
          return new URL(anchor.href, page.url).searchParams.get("sesskey") ?? "";
        } catch {
          return "";
        }
      })
      .find(Boolean) ?? "";
    const sesskey = cleanText(inputValue || linkValue);
    if (!sesskey) throw new Error("Could not locate Moodle sesskey");
    return sesskey;
  } finally {
    dom.window.close();
  }
}

async function moveGroup(context, plan, sesskey) {
  const targetCategoryId = String(plan.existingCategoryIds[0]);
  const pending = plan.gradeItems.filter((item) =>
    String(item.parentCategoryId) !== targetCategoryId,
  );
  if (pending.length === 0) {
    return {
      categoryName: plan.categoryName,
      movedCount: 0,
      ok: true,
      skipped: true,
      targetCategoryId,
    };
  }

  const form = new URLSearchParams({
    bulkmove: "1",
    moveafter: targetCategoryId,
    sesskey,
  });
  for (const item of pending) form.set(`select_ig${item.itemId}`, "1");
  const response = await context.post(
    `${ORIGIN}/grade/edit/tree/index.php?id=${COURSE_ID}`,
    {
      data: form.toString(),
      failOnStatusCode: false,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      maxRedirects: 0,
      timeout: 180_000,
    },
  );
  if (![301, 302, 303].includes(response.status())) {
    const body = await response.text();
    assertAuthenticated(response.url(), body);
    if (response.ok()) {
      const itemsByCmid = parseGradeItems(body, response.url());
      const allMoved = pending.every((item) =>
        itemsByCmid.get(String(item.cmid)) === targetCategoryId,
      );
      if (allMoved) {
        return {
          categoryName: plan.categoryName,
          movedCount: pending.length,
          ok: true,
          skipped: false,
          targetCategoryId,
          verifiedFromResponse: true,
        };
      }
    }
    const dom = new JSDOM(body, { url: response.url() });
    try {
      const error = cleanText(
        dom.window.document.querySelector(".alert-danger, .error, .errormessage")?.textContent,
      );
      throw new Error(error || `Bulk move returned HTTP ${response.status()}`);
    } finally {
      dom.window.close();
    }
  }
  return {
    categoryName: plan.categoryName,
    movedCount: pending.length,
    ok: true,
    skipped: false,
    targetCategoryId,
  };
}

async function mapWithCheckpoints(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function runWorker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index]);
      } catch (error) {
        results[index] = {
          categoryName: items[index].categoryName,
          error: error instanceof Error ? error.message.split(/\r?\n/u)[0] : String(error),
          ok: false,
        };
      }
      writeJson("progress.json", results.filter(Boolean));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
}

function parseGradeItems(body, url) {
  const dom = new JSDOM(body, { url });
  try {
    const itemsByCmid = new Map();
    for (const row of dom.window.document.querySelectorAll("tr[id^='grade-item-ig']")) {
      const anchor = Array.from(row.querySelectorAll("a[href*='/mod/'][href*='/view.php?id=']"))
        .find((candidate) => {
          try {
            return /^\/mod\/[^/]+\/view\.php$/u.test(new URL(candidate.href, ORIGIN).pathname);
          } catch {
            return false;
          }
        });
      if (!anchor) continue;
      const cmid = new URL(anchor.href, ORIGIN).searchParams.get("id") ?? "";
      if (!cmid) continue;
      itemsByCmid.set(cmid, cleanText(row.getAttribute("data-parent-category")).replace(/^cg/u, ""));
    }
    return itemsByCmid;
  } finally {
    dom.window.close();
  }
}

async function verify(context, plans) {
  let lastCount = 0;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const page = await fetchBody(
      context,
      `${ORIGIN}/grade/edit/tree/index.php?id=${COURSE_ID}`,
      2,
    );
    const itemsByCmid = parseGradeItems(page.body, page.url);
    lastCount = itemsByCmid.size;
    if (itemsByCmid.size > 0) {
      const rows = [];
      for (const plan of plans) {
        const targetCategoryId = String(plan.existingCategoryIds[0]);
        for (const item of plan.gradeItems) {
          const actualCategoryId = itemsByCmid.get(String(item.cmid)) ?? "";
          rows.push({
            actualCategoryId,
            categoryName: plan.categoryName,
            cmid: String(item.cmid),
            ok: actualCategoryId === targetCategoryId,
            targetCategoryId,
            title: item.title,
            unit: item.unit,
          });
        }
      }
      return rows;
    }
    if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, attempt * 5_000));
  }
  throw new Error(`Moodle grade tree contained no activity rows after five attempts (last count ${lastCount})`);
}

async function main() {
  const plans = approvedPlan();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const sesskey = await readSesskey(context);
    const results = await mapWithCheckpoints(
      plans,
      CONCURRENCY,
      (plan) => moveGroup(context, plan, sesskey),
    );
    writeJson("move-results.json", results);
    const moveFailures = results.filter((result) => !result.ok);
    if (moveFailures.length > 0) {
      throw new Error(`Failed to move ${moveFailures.length} grade category groups`);
    }

    const verification = await verify(context, plans);
    writeJson("verification.json", verification);
    const summary = {
      categoryCount: plans.length,
      failedCount: verification.filter((row) => !row.ok).length,
      generatedAt: new Date().toISOString(),
      movedCount: results.reduce((sum, result) => sum + result.movedCount, 0),
      verifiedCount: verification.filter((row) => row.ok).length,
    };
    writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failedCount > 0) process.exitCode = 2;
  } finally {
    await context.dispose();
  }
}

await main().catch((error) => {
  writeJson("error.json", {
    message: error instanceof Error ? error.message : String(error),
  });
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
