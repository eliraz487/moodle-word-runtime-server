import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const COURSE_ID = "16829";
const APPLY = /^(?:1|true|yes)$/iu.test(process.env.HEMED_GRADE_APPLY ?? "");
const UNIT_FILTER = cleanText(process.env.HEMED_GRADE_UNIT ?? "");
const CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.HEMED_GRADE_CONCURRENCY ?? "4", 10) || 4,
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const MANIFEST_PATH = path.resolve(
  process.env.HEMED_CORRECTIONS_MANIFEST
    ?? "output/qa/live/hemed-course-corrections-manifest.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_GRADE_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/grade-categories",
);
const DISCOVERY_CACHE_PATH = process.env.HEMED_GRADE_DISCOVERY_CACHE
  ? path.resolve(process.env.HEMED_GRADE_DISCOVERY_CACHE)
  : "";

const CATEGORY_SECTIONS = [
  { name: "מדרש", sectionId: "215331" },
  { name: "סיפור קצר", sectionId: "215332" },
  { name: "שירה מודרנית", sectionId: "215333" },
  { name: "שירת ימי הביניים", sectionId: "215334" },
  { name: "ביאליק", sectionId: "215335" },
  { name: "עגנון", sectionId: "215336" },
  { name: "מחזה", sectionId: "215337" },
  { name: "ספר קריאה", sectionId: "215338" },
];

if (!fs.existsSync(STORAGE_STATE_PATH)) {
  throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
}
if (!fs.existsSync(MANIFEST_PATH)) {
  throw new Error(`Missing approved course manifest: ${MANIFEST_PATH}`);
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

function unitKey(categoryName, title) {
  return `${cleanText(categoryName)}::${cleanText(title)}`;
}

function buildApprovalIndex() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const byUnit = new Map();
  for (const unit of manifest.units ?? []) {
    byUnit.set(unitKey(unit.categoryName, unit.title), {
      categoryName: cleanText(unit.categoryName),
      protectedReason: cleanText(unit.protectedReason),
      title: cleanText(unit.title),
    });
  }
  return byUnit;
}

function assertAuthenticated(responseUrl, body) {
  const hostname = new URL(responseUrl).hostname;
  if (
    hostname !== new URL(ORIGIN).hostname
    || /lgn\.edu\.gov\.il|name=["']SAMLRequest["']|id=["']userName["']/iu.test(body)
  ) {
    throw new Error(`Moodle session is not authenticated: ${responseUrl}`);
  }
}

async function fetchHtml(context, url) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await context.get(url, {
        failOnStatusCode: false,
        timeout: 120_000,
      });
      const body = await response.text();
      assertAuthenticated(response.url(), body);
      if (response.ok()) {
        return { body, responseUrl: response.url() };
      }
      lastError = new Error(`GET ${url} failed: HTTP ${response.status()}`);
      if (![429, 502, 503, 504].includes(response.status())) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 750));
    }
  }
  throw lastError ?? new Error(`GET ${url} failed`);
}

function extractActivity(anchor) {
  try {
    const url = new URL(anchor.href, ORIGIN);
    const match = url.pathname.match(/^\/mod\/([^/]+)\/view\.php$/u);
    const cmid = url.searchParams.get("id")?.trim() ?? "";
    if (!match || !cmid) return null;
    return {
      cmid,
      module: match[1],
      name: cleanText(
        anchor.closest("li.activity, [id^='module-']")?.querySelector(".activityname, .instancename")?.textContent
          ?? anchor.textContent,
      ).replace(/\s+(?:דפי עבודה|ספר|מטלה|פורום|בוחן)$/u, ""),
      viewUrl: url.toString(),
    };
  } catch {
    return null;
  }
}

function extractUnits(documentValue, categoryName, approvalIndex) {
  const units = [];
  for (const heading of documentValue.querySelectorAll("h3.sectionname")) {
    const title = cleanText(heading.textContent);
    const section = heading.closest("li.course-section, section.course-section");
    if (!section || !title || title === categoryName) continue;

    const approval = approvalIndex.get(unitKey(categoryName, title));
    const activities = [];
    const seenCmids = new Set();
    for (const anchor of section.querySelectorAll("li.activity a[href*='/mod/'][href*='/view.php?id='], [id^='module-'] a[href*='/mod/'][href*='/view.php?id=']")) {
      const activity = extractActivity(anchor);
      if (!activity || seenCmids.has(activity.cmid)) continue;
      seenCmids.add(activity.cmid);
      activities.push(activity);
    }

    units.push({
      activities,
      categoryName,
      manifestMatch: Boolean(approval),
      protectedReason: approval?.protectedReason ?? "",
      title,
    });
  }
  return units;
}

async function discoverUnits(context, approvalIndex) {
  const units = [];
  for (const category of CATEGORY_SECTIONS) {
    const url = `${ORIGIN}/course/view.php?id=${COURSE_ID}&sectionid=${category.sectionId}`;
    const page = await fetchHtml(context, url);
    const dom = new JSDOM(page.body, { url: page.responseUrl });
    try {
      units.push(...extractUnits(dom.window.document, category.name, approvalIndex));
    } finally {
      dom.window.close();
    }
  }
  return units;
}

function readDiscoveredUnitsCache(approvalIndex) {
  if (!DISCOVERY_CACHE_PATH) return null;
  if (!fs.existsSync(DISCOVERY_CACHE_PATH)) {
    throw new Error(`Missing grade discovery cache: ${DISCOVERY_CACHE_PATH}`);
  }
  const cached = JSON.parse(fs.readFileSync(DISCOVERY_CACHE_PATH, "utf8"));
  const units = [
    ...(cached.allowedUnits ?? []),
    ...(cached.protectedUnits ?? []),
    ...(cached.unknownUnits ?? []),
  ];
  return units.map((unit) => {
    const approval = approvalIndex.get(unitKey(unit.categoryName, unit.title));
    return {
      ...unit,
      manifestMatch: Boolean(approval),
      protectedReason: approval?.protectedReason ?? "",
    };
  });
}

function gradeCategoryName(unit) {
  let value = cleanText(unit.title);
  const prefix = `${cleanText(unit.categoryName)}:`;
  if (value.startsWith(prefix)) value = cleanText(value.slice(prefix.length));
  value = cleanText(value.split(/\s+\/\s*|\s*\/\s+/u)[0]);
  value = cleanText(value.split(/\s+-\s+/u)[0]);
  value = cleanText(value.replace(/,\s*(?:ר[׳'״"]|רבי)\s+.+$/u, ""));
  return value;
}

async function mapConcurrent(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function runWorker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        results[index] = {
          ...items[index],
          error: error instanceof Error ? error.message.split(/\r?\n/u)[0] : String(error),
          ok: false,
        };
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, runWorker),
  );
  return results;
}

function parseGradeTree(body, url) {
  const dom = new JSDOM(body, { url });
  try {
    const documentValue = dom.window.document;
    const sesskey = documentValue.querySelector("input[name='sesskey']")?.value
      ?? Array.from(documentValue.querySelectorAll("a[href*='sesskey=']"))
        .map((anchor) => new URL(anchor.href).searchParams.get("sesskey"))
        .find(Boolean)
      ?? "";
    const categories = new Map();
    for (const row of documentValue.querySelectorAll("tr[id^='grade-item-cg']")) {
      if (row.classList.contains("coursecategory")) continue;
      const categoryId = row.id.match(/grade-item-cg(\d+)/u)?.[1] ?? "";
      const name = cleanText(row.querySelector(".rowtitle")?.textContent);
      if (!categoryId || !name) continue;
      if (!categories.has(name)) categories.set(name, []);
      categories.get(name).push(categoryId);
    }

    const itemsByCmid = new Map();
    for (const row of documentValue.querySelectorAll("tr[id^='grade-item-ig']")) {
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
      const activity = extractActivity(anchor);
      if (!activity) continue;
      itemsByCmid.set(activity.cmid, {
        ...activity,
        itemId,
        parentCategoryId: cleanText(row.getAttribute("data-parent-category")).replace(/^cg/u, ""),
        title: cleanText(row.querySelector(".rowtitle")?.textContent ?? anchor.textContent),
      });
    }
    return { categories, itemsByCmid, sesskey };
  } finally {
    dom.window.close();
  }
}

async function readGradeTree(context) {
  const url = `${ORIGIN}/grade/edit/tree/index.php?id=${COURSE_ID}`;
  const page = await fetchHtml(context, url);
  return parseGradeTree(page.body, page.responseUrl);
}

function extractFormFields(form) {
  const fields = {};
  for (const element of form.elements) {
    const name = element.getAttribute?.("name")?.trim();
    if (!name || element.hasAttribute?.("disabled")) continue;
    if (element.tagName === "INPUT") {
      const type = (element.getAttribute("type") ?? "text").toLowerCase();
      if (["file", "submit", "button", "image", "reset"].includes(type)) continue;
      if (["checkbox", "radio"].includes(type) && !element.checked) continue;
    }
    if (element.tagName === "BUTTON") continue;
    fields[name] = element.value ?? "";
  }
  return fields;
}

async function createCategory(context, name) {
  const createUrl = `${ORIGIN}/grade/edit/tree/category.php?courseid=${COURSE_ID}`;
  const page = await fetchHtml(context, createUrl);
  const dom = new JSDOM(page.body, { url: page.responseUrl });
  try {
    const form = Array.from(dom.window.document.querySelectorAll("form"))
      .find((candidate) => candidate.querySelector("input[name='_qf__edit_category_form']"));
    if (!form) throw new Error(`Grade category form was not found for ${name}`);
    const fields = extractFormFields(form);
    fields.fullname = name;
    fields.submitbutton = "שמירת שינויים";
    const action = new URL(form.getAttribute("action") || page.responseUrl, page.responseUrl).toString();
    const response = await context.post(action, {
      failOnStatusCode: false,
      form: fields,
      timeout: 120_000,
    });
    const body = await response.text();
    assertAuthenticated(response.url(), body);
    if (!response.ok()) {
      throw new Error(`Create category ${name} failed: HTTP ${response.status()}`);
    }
  } finally {
    dom.window.close();
  }
}

async function moveGradeItem(context, itemId, categoryId, sesskey) {
  const url = new URL("/grade/edit/tree/index.php", ORIGIN);
  url.searchParams.set("id", COURSE_ID);
  url.searchParams.set("action", "move");
  url.searchParams.set("eid", `ig${itemId}`);
  url.searchParams.set("moveafter", `cg${categoryId}`);
  url.searchParams.set("sesskey", sesskey);
  url.searchParams.set("first", "1");
  await fetchHtml(context, url.toString());
}

async function moveGradeItemsBulk(context, itemIds, categoryId, sesskey) {
  if (itemIds.length === 0) return;
  const form = new URLSearchParams({
    bulkmove: "1",
    moveafter: String(categoryId),
    sesskey,
  });
  for (const itemId of itemIds) form.set(`select_ig${itemId}`, "1");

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
  if ([301, 302, 303].includes(response.status())) return;

  const body = await response.text();
  assertAuthenticated(response.url(), body);
  if (!response.ok()) {
    throw new Error(`Bulk move to category ${categoryId} failed: HTTP ${response.status()}`);
  }
  const dom = new JSDOM(body, { url: response.url() });
  try {
    const error = cleanText(
      dom.window.document.querySelector(".alert-danger, .error, .errormessage")?.textContent,
    );
    throw new Error(error || `Bulk move to category ${categoryId} did not redirect`);
  } finally {
    dom.window.close();
  }
}

async function main() {
  const approvalIndex = buildApprovalIndex();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  try {
    const discoveredUnits = readDiscoveredUnitsCache(approvalIndex)
      ?? await discoverUnits(context, approvalIndex);
    const unknownUnits = discoveredUnits.filter((unit) => !unit.manifestMatch);
    const protectedUnits = discoveredUnits.filter((unit) => unit.protectedReason);
    const allowedUnits = discoveredUnits
      .filter((unit) => unit.manifestMatch && !unit.protectedReason)
      .filter((unit) => !UNIT_FILTER || cleanText(unit.title).includes(UNIT_FILTER));
    writeJson("discovered-units.json", {
      allowedUnits,
      protectedUnits,
      unknownUnits,
    });
    if (unknownUnits.length > 0) {
      writeJson("unknown-units.json", unknownUnits);
      throw new Error(`Found ${unknownUnits.length} units outside the approved manifest`);
    }

    const beforeTree = await readGradeTree(context);
    if (beforeTree.itemsByCmid.size === 0) {
      throw new Error("Moodle returned a grade tree without any activity grade items");
    }
    const protectedBefore = new Map();
    for (const unit of protectedUnits) {
      for (const activity of unit.activities) {
        const item = beforeTree.itemsByCmid.get(activity.cmid);
        if (item) protectedBefore.set(activity.cmid, item.parentCategoryId);
      }
    }

    const grouped = new Map();
    for (const unit of allowedUnits) {
      const categoryName = gradeCategoryName(unit);
      if (!categoryName) throw new Error(`Could not derive grade category name for ${unit.title}`);
      if (!grouped.has(categoryName)) grouped.set(categoryName, []);
      grouped.get(categoryName).push(unit);
    }

    const plan = [];
    for (const [categoryName, units] of grouped) {
      const gradeItems = [];
      for (const unit of units) {
        for (const activity of unit.activities) {
          const item = beforeTree.itemsByCmid.get(activity.cmid);
          if (item) gradeItems.push({ ...item, unit: unit.title });
        }
      }
      plan.push({
        categoryName,
        existingCategoryIds: beforeTree.categories.get(categoryName) ?? [],
        gradeItems,
        unitTitles: units.map((unit) => unit.title),
      });
    }
    const actionablePlan = plan.filter((entry) => entry.gradeItems.length > 0);
    writeJson("plan.json", {
      apply: APPLY,
      generatedAt: new Date().toISOString(),
      plans: actionablePlan,
      protectedUnitCount: protectedUnits.length,
    });

    if (!APPLY) {
      const summary = {
        apply: false,
        categoryCount: actionablePlan.length,
        gradeItemCount: actionablePlan.reduce((sum, entry) => sum + entry.gradeItems.length, 0),
        missingCategoryCount: actionablePlan.filter((entry) => entry.existingCategoryIds.length === 0).length,
        protectedGradeItemCount: protectedBefore.size,
        unitCount: allowedUnits.length,
      };
      writeJson("summary.json", summary);
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    for (const entry of actionablePlan) {
      if (entry.existingCategoryIds.length > 1) {
        throw new Error(`Ambiguous duplicate grade categories named ${entry.categoryName}`);
      }
    }
    const categoriesToCreate = actionablePlan.filter(
      (entry) => entry.existingCategoryIds.length === 0,
    );
    const creationResults = await mapConcurrent(
      categoriesToCreate,
      Math.min(CONCURRENCY, 4),
      async (entry) => {
        await createCategory(context, entry.categoryName);
        return { categoryName: entry.categoryName, ok: true };
      },
    );
    writeJson("category-creation.json", creationResults);
    const creationErrors = creationResults.filter((entry) => !entry.ok);
    if (creationErrors.length > 0) {
      throw new Error(`Failed to create ${creationErrors.length} grade categories`);
    }

    let currentTree = await readGradeTree(context);
    const movePlan = [];
    for (const entry of actionablePlan) {
      const categoryIds = currentTree.categories.get(entry.categoryName) ?? [];
      if (categoryIds.length !== 1) {
        throw new Error(`Expected one grade category named ${entry.categoryName}; found ${categoryIds.length}`);
      }
      const targetCategoryId = categoryIds[0];
      for (const plannedItem of entry.gradeItems) {
        const currentItem = currentTree.itemsByCmid.get(plannedItem.cmid);
        if (!currentItem) {
          movePlan.push({
            categoryName: entry.categoryName,
            cmid: plannedItem.cmid,
            missing: true,
            targetCategoryId,
            unit: plannedItem.unit,
          });
          continue;
        }
        movePlan.push({
          categoryName: entry.categoryName,
          currentItem,
          plannedItem,
          targetCategoryId,
        });
      }
    }

    const missingMoves = movePlan.filter((entry) => entry.missing);
    const validMoves = movePlan.filter((entry) => !entry.missing);
    const bulkGroups = new Map();
    for (const entry of validMoves) {
      const key = String(entry.targetCategoryId);
      if (!bulkGroups.has(key)) bulkGroups.set(key, []);
      bulkGroups.get(key).push(entry);
    }

    const moves = missingMoves.map((entry) => ({
      cmid: entry.cmid,
      ok: false,
      reason: "missing-grade-item",
    }));
    const groupsToMove = Array.from(bulkGroups.values()).filter((entries) =>
      entries.some((entry) => entry.currentItem.parentCategoryId !== entry.targetCategoryId),
    );
    await mapConcurrent(groupsToMove, Math.min(CONCURRENCY, 2), async (entries) => {
      const pending = entries.filter((entry) =>
        entry.currentItem.parentCategoryId !== entry.targetCategoryId,
      );
      await moveGradeItemsBulk(
        context,
        pending.map((entry) => entry.currentItem.itemId),
        entries[0].targetCategoryId,
        currentTree.sesskey,
      );
      for (const entry of entries) {
        const { currentItem, plannedItem, targetCategoryId } = entry;
        moves.push({
          categoryId: targetCategoryId,
          categoryName: entry.categoryName,
          cmid: currentItem.cmid,
          fromCategoryId: currentItem.parentCategoryId,
          moved: currentItem.parentCategoryId !== targetCategoryId,
          ok: true,
          title: currentItem.title,
          unit: plannedItem.unit,
        });
      }
      writeJson("progress.json", moves);
      return { categoryId: entries[0].targetCategoryId, ok: true };
    });
    for (const entries of bulkGroups.values()) {
      if (entries.some((entry) => entry.currentItem.parentCategoryId !== entry.targetCategoryId)) {
        continue;
      }
      for (const entry of entries) {
        const { currentItem, plannedItem, targetCategoryId } = entry;
        moves.push({
          categoryId: targetCategoryId,
          categoryName: entry.categoryName,
          cmid: currentItem.cmid,
          fromCategoryId: currentItem.parentCategoryId,
          moved: false,
          ok: true,
          title: currentItem.title,
          unit: plannedItem.unit,
        });
      }
    }
    writeJson("progress.json", moves);

    const afterTree = await readGradeTree(context);
    const verification = [];
    for (const entry of actionablePlan) {
      const categoryId = (afterTree.categories.get(entry.categoryName) ?? [])[0] ?? "";
      for (const plannedItem of entry.gradeItems) {
        const actual = afterTree.itemsByCmid.get(plannedItem.cmid);
        verification.push({
          actualCategoryId: actual?.parentCategoryId ?? "",
          categoryId,
          categoryName: entry.categoryName,
          cmid: plannedItem.cmid,
          ok: Boolean(actual && categoryId && actual.parentCategoryId === categoryId),
          title: plannedItem.title,
          unit: plannedItem.unit,
        });
      }
    }
    const protectedVerification = Array.from(protectedBefore, ([cmid, beforeCategoryId]) => {
      const afterCategoryId = afterTree.itemsByCmid.get(cmid)?.parentCategoryId ?? "";
      return {
        afterCategoryId,
        beforeCategoryId,
        cmid,
        ok: afterCategoryId === beforeCategoryId,
      };
    });
    writeJson("verification.json", verification);
    writeJson("protected-verification.json", protectedVerification);

    const summary = {
      apply: true,
      categoryCount: actionablePlan.length,
      failedCount: verification.filter((row) => !row.ok).length,
      movedCount: moves.filter((row) => row.moved).length,
      protectedChangedCount: protectedVerification.filter((row) => !row.ok).length,
      verifiedCount: verification.filter((row) => row.ok).length,
    };
    writeJson("summary.json", summary);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.failedCount > 0 || summary.protectedChangedCount > 0) process.exitCode = 2;
  } finally {
    await context.dispose();
  }
}

await main().catch((error) => {
  writeJson("error.json", {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  console.error(error);
  process.exit(1);
});
