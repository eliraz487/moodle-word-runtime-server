import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { chromium, request } from "playwright";

const RECYCLE_ROWS_PATH = path.resolve(
  process.env.MOODLE_RECYCLE_ROWS_PATH ?? "output/qa/live/recyclebin-2026-04-23/rows.json",
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const FILTER_PATTERN = process.env.MOODLE_RECYCLE_FILTER_PATTERN?.trim() ?? "23 .*2026, 9:3[3-5] AM$";
const ITEM_ID_FILTER = new Set(
  String(process.env.MOODLE_RECYCLE_ITEM_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const COURSE_SECTION_URL = (
  process.env.MOODLE_CLUSTER_URL
  ?? "https://artzi.lms.education.gov.il/course/view.php?id=16789&sectionid=214592"
).trim();
const DELAY_MS = Math.max(
  0,
  Number.parseInt(process.env.MOODLE_RECYCLE_DELAY_MS ?? "0", 10) || 0,
);
const VERIFY_EACH_RESTORE =
  String(process.env.MOODLE_RECYCLE_VERIFY_EACH_RESTORE ?? "false").toLowerCase() === "true";
const SKIP_RESTORE =
  String(process.env.MOODLE_SKIP_RESTORE ?? "false").toLowerCase() === "true";
const TARGET_TOPIC_SECTION_ID = String(process.env.MOODLE_TARGET_TOPIC_SECTION_ID ?? "").trim();
const REPLACE_EXISTING_IN_TOPIC =
  String(process.env.MOODLE_RESTORE_REPLACE_EXISTING_IN_TOPIC ?? "false").toLowerCase() === "true";
const OUTPUT_DIR = path.resolve(
  process.env.MOODLE_RECYCLE_RESTORE_OUTPUT_DIR
    ?? `output/qa/live/recyclebin-restore-${new Date().toISOString().slice(0, 10)}`,
);
const REQUEST_TIMEOUT_MS = Math.max(
  30_000,
  Number.parseInt(process.env.MOODLE_BATCH_REQUEST_TIMEOUT_MS ?? "600000", 10) || 600_000,
);
const MOODLE_USERNAME = (process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = (process.env.MOODLE_PASSWORD ?? "").trim();
const MOODLE_HEADLESS =
  String(process.env.MOODLE_HTTP_LOGIN_HEADLESS ?? "true").toLowerCase() === "true";

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeText(filePath, value) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, value, "utf8");
}

function writeJson(filePath, value) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
}

function parseHtmlDocument(html, url) {
  return new JSDOM(html, { url }).window.document;
}

function normalizeText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function normalizeSlotText(value) {
  return normalizeText(value)
    .replace(/\([^)]*\)/g, "")
    .replace(/[״"'`׳]/g, "")
    .replace(/[,:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildSlotKey(value) {
  const normalized = normalizeSlotText(value);
  if (!normalized) {
    return "";
  }
  if (normalized.startsWith("מילות השיר")) {
    return "__lyrics__";
  }
  const numberedMatch = normalized.match(/^(\d+)\s*[.)]/);
  if (numberedMatch) {
    return `lesson-${numberedMatch[1]}`;
  }
  return "";
}

function htmlDecode(value) {
  return String(value ?? "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractItemId(restoreUrl) {
  const match = String(restoreUrl ?? "").match(/[?&]itemid=(\d+)/);
  return match?.[1] ?? "";
}

function extractCourseId(sectionUrl) {
  return new URL(sectionUrl).searchParams.get("id") ?? "";
}

function extractSesskey(html) {
  return String(html.match(/"sesskey":"([^"]+)"/)?.[1] ?? "");
}

function extractSectionChunk(html, targetSectionId) {
  const marker = `data-id="${targetSectionId}"`;
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) {
    return "";
  }
  const sectionStart = html.lastIndexOf("<li", markerIndex);
  if (sectionStart === -1) {
    return "";
  }
  const nextSectionStart = html.indexOf('<li id="section-', markerIndex + marker.length);
  return nextSectionStart === -1 ? html.slice(sectionStart) : html.slice(sectionStart, nextSectionStart);
}

function extractTopicMoveTargets(html, targetSectionId) {
  const sectionChunk = extractSectionChunk(html, targetSectionId);
  if (!sectionChunk) {
    return {
      sectionChunk,
      items: [],
      moveTargetsByCmid: new Map(),
      moveToSectionUrl: "",
    };
  }

  const itemPattern =
    /<li class="movehere">\s*<a href="([^"]*)"[^>]*class="movehere"[^>]*><\/a>\s*<\/li>\s*<li[\s\S]*?id="module-(\d+)"[\s\S]*?<div class="activity-item[^"]*"[^>]*data-activityname="([^"]*)"/gi;
  const items = [];
  const moveTargetsByCmid = new Map();
  for (const match of sectionChunk.matchAll(itemPattern)) {
    const moveUrl = htmlDecode(match[1]);
    const cmid = match[2];
    const name = normalizeText(htmlDecode(match[3]));
    items.push({
      cmid,
      name,
      slotKey: buildSlotKey(name),
      moveUrl,
    });
    moveTargetsByCmid.set(cmid, moveUrl);
  }

  const moveToSectionUrl =
    htmlDecode(
      sectionChunk.match(/<a href="([^"]*movetosection=[^"]*)"[^>]*class="movehere"/i)?.[1] ?? "",
    ) || "";

  return {
    sectionChunk,
    items,
    moveTargetsByCmid,
    moveToSectionUrl,
  };
}

function extractRootItems(html) {
  const rootChunkEnd = html.indexOf('<li id="section-20"');
  const rootChunk = rootChunkEnd === -1 ? html : html.slice(0, rootChunkEnd);
  const items = [];
  const itemPattern =
    /id="module-(\d+)"[\s\S]*?<div class="activity-item[^"]*"[^>]*data-activityname="([^"]*)"/gi;
  for (const match of rootChunk.matchAll(itemPattern)) {
    const cmid = match[1];
    const name = normalizeText(htmlDecode(match[2]));
    if (!name) {
      continue;
    }
    items.push({
      cmid,
      name,
      exactNormalizedName: normalizeText(name),
      normalizedName: normalizeSlotText(name),
      slotKey: buildSlotKey(name),
    });
  }
  return items;
}

async function moveRestoredItemToTopic({
  context,
  rootCmid,
  sesskey,
  destinationUrl,
  courseSectionUrl,
  targetSectionId,
  existingItemsBySlot,
  replaceExisting,
  report,
  restoredName,
}) {
  await getHtmlPage(
    context,
    `https://artzi.lms.education.gov.il/course/mod.php?sr=0&sesskey=${encodeURIComponent(sesskey)}&copy=${encodeURIComponent(rootCmid)}`,
    `move-enter-${rootCmid}.html`,
  );

  const clusterPage = await getHtmlPage(context, courseSectionUrl, `move-targets-${rootCmid}.html`);
  const topicInfo = extractTopicMoveTargets(clusterPage.body, targetSectionId);

  if (!destinationUrl) {
    destinationUrl = topicInfo.moveToSectionUrl;
  }

  if (!destinationUrl) {
    throw new Error(`Could not resolve destination URL for restored cmid ${rootCmid}`);
  }

  await getHtmlPage(context, destinationUrl, `move-apply-${rootCmid}.html`);

  const replaced = [];
  if (replaceExisting) {
    const refreshedClusterPage = await getHtmlPage(
      context,
      courseSectionUrl,
      `post-move-cluster-${rootCmid}.html`,
    );
    const refreshedTopicInfo = extractTopicMoveTargets(refreshedClusterPage.body, targetSectionId);
    const rootSlotKey = buildSlotKey(restoredName);
    const existingMatch = existingItemsBySlot.get(rootSlotKey);
    if (existingMatch?.cmid) {
      const deletePage = await getHtmlPage(
        context,
        `https://artzi.lms.education.gov.il/course/mod.php?sr=20&delete=${encodeURIComponent(existingMatch.cmid)}`,
        `delete-confirm-${existingMatch.cmid}.html`,
      );
      const confirmFormMatch = deletePage.body.match(
        /<form method="post" action="https:\/\/artzi\.lms\.education\.gov\.il\/course\/mod\.php"[\s\S]*?<input type="hidden" name="confirm" value="1">[\s\S]*?<input type="hidden" name="delete" value="(\d+)">[\s\S]*?<input type="hidden" name="sesskey" value="([^"]+)">[\s\S]*?<input type="hidden" name="sr" value="(\d+)">/i,
      );
      if (!confirmFormMatch) {
        throw new Error(`Could not parse delete confirmation form for cmid ${existingMatch.cmid}`);
      }
      const [, deleteCmid, deleteSesskey, deleteSr] = confirmFormMatch;
      const deleteResponse = await context.post("https://artzi.lms.education.gov.il/course/mod.php", {
        failOnStatusCode: false,
        timeout: REQUEST_TIMEOUT_MS,
        form: {
          confirm: "1",
          delete: deleteCmid,
          sesskey: deleteSesskey,
          sr: deleteSr,
        },
      });
      const deleteBody = await deleteResponse.text();
      writeText(path.join(OUTPUT_DIR, `delete-apply-${deleteCmid}.html`), deleteBody);
      if (!deleteResponse.ok()) {
        throw new Error(`Delete failed for cmid ${deleteCmid}: HTTP ${deleteResponse.status()}`);
      }
      replaced.push({
        deletedOldCmid: deleteCmid,
        deletedOldName: existingMatch.name,
      });
      await getHtmlPage(context, courseSectionUrl, `post-delete-cluster-${deleteCmid}.html`);
    }
    report.moveOperations.push({
      restoredRootCmid: rootCmid,
      restoredName,
      destinationUrl,
      replaced,
      finalTopicItems: refreshedTopicInfo.items,
    });
  } else {
    report.moveOperations.push({
      restoredRootCmid: rootCmid,
      restoredName,
      destinationUrl,
      replaced,
    });
  }
}

function loadRows() {
  const rows = JSON.parse(fs.readFileSync(RECYCLE_ROWS_PATH, "utf8"));
  const filterRegex = ITEM_ID_FILTER.size ? null : new RegExp(FILTER_PATTERN);
  return rows
    .filter((row) => {
      const itemId = extractItemId(row.restoreUrl);
      if (ITEM_ID_FILTER.size) {
        return ITEM_ID_FILTER.has(itemId);
      }
      return filterRegex.test(String(row.deletedAt ?? ""));
    })
    .map((row) => ({
      name: row.name,
      deletedAt: row.deletedAt,
      restoreUrl: row.restoreUrl,
      itemId: extractItemId(row.restoreUrl),
    }));
}

async function getHtmlPage(context, url, fileName) {
  const response = await context.get(url, {
    failOnStatusCode: false,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const body = await response.text();
  if (fileName) {
    writeText(path.join(OUTPUT_DIR, fileName), body);
  }
  if (!response.ok()) {
    throw new Error(`HTTP ${response.status()} ${url}: ${body.slice(0, 500)}`);
  }
  if (isSsoHtml(body)) {
    throw new Error("Moodle storage state is not authenticated; got redirected to SAML login.");
  }
  return {
    body,
    url: response.url(),
    doc: parseHtmlDocument(body, response.url()),
  };
}

function extractVisibleTopicTitles(doc) {
  return Array.from(
    doc.querySelectorAll("li.section.section-topic .sectionname a, li.section.section-topic .sectionname"),
  )
    .map((node) => normalizeText(node.textContent))
    .filter(Boolean);
}

function isSsoHtml(body) {
  return /name="SAMLResponse"/i.test(body) || /auth\/saml2\/sp\/saml2-acs/i.test(body);
}

async function safeGoto(page, url, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: REQUEST_TIMEOUT_MS });
      return;
    } catch (error) {
      lastError = error;
      console.log(`[retry] ${label} attempt ${attempt}/5 failed`);
      await page.waitForTimeout(1200);
    }
  }
  throw lastError ?? new Error(`Failed to navigate: ${url}`);
}

async function isLoginPage(page) {
  const currentUrl = page.url();
  if (currentUrl.includes("lgn.edu.gov.il/nidp/")) {
    return true;
  }
  const hasUsername = (await page.locator("#userName").count()) > 0;
  const hasPassword = (await page.locator("#password").count()) > 0;
  return hasUsername && hasPassword;
}

async function loginIfNeeded(page) {
  if (!(await isLoginPage(page))) {
    return;
  }
  if (!MOODLE_USERNAME || !MOODLE_PASSWORD) {
    throw new Error(
      "Moodle login required but MOODLE_USERNAME / MOODLE_PASSWORD are missing",
    );
  }
  console.log("Login page detected, applying credentials for recycle-bin restore.");
  await page.locator("#userName").fill(MOODLE_USERNAME);
  await page.evaluate(() => {
    const passwordInput = document.querySelector("#password");
    if (passwordInput instanceof HTMLInputElement) {
      passwordInput.removeAttribute("readonly");
    }
  });
  await page.locator("#password").fill(MOODLE_PASSWORD);
  await page.locator("button[type='submit']").first().click();
  await page.waitForLoadState("domcontentloaded", { timeout: REQUEST_TIMEOUT_MS });
  await page.waitForTimeout(1200);
}

async function ensureFreshStorageState() {
  const browser = await chromium.launch({ headless: MOODLE_HEADLESS });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
    });
    try {
      const page = await context.newPage();
      await safeGoto(page, COURSE_SECTION_URL, "refresh-storage-state");
      await loginIfNeeded(page);
      await safeGoto(page, COURSE_SECTION_URL, "refresh-storage-state-final");
      await loginIfNeeded(page);
      const html = await page.content();
      if (isSsoHtml(html) || (await isLoginPage(page))) {
        throw new Error("Could not refresh Moodle storage state; still on SSO/login page.");
      }
      await context.storageState({ path: STORAGE_STATE_PATH });
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  ensureDirectory(OUTPUT_DIR);
  await ensureFreshStorageState();

  const rows = loadRows();
  if (!rows.length) {
    throw new Error(`No recycle-bin rows matched ${FILTER_PATTERN}`);
  }

  const storageState = JSON.parse(fs.readFileSync(STORAGE_STATE_PATH, "utf8"));
  const context = await request.newContext({
    storageState,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: {
      "Accept-Language": "he-IL,he;q=0.9,en;q=0.8",
    },
  });

  const report = {
    filterPattern: FILTER_PATTERN,
    itemIds: Array.from(ITEM_ID_FILTER),
    rowsCount: rows.length,
    rows,
    restored: [],
    beforeTopics: [],
    afterTopics: [],
    moveOperations: [],
  };

  try {
    const beforePage = await getHtmlPage(context, COURSE_SECTION_URL, "section-before.html");
    report.beforeTopics = extractVisibleTopicTitles(beforePage.doc);

    for (const row of rows) {
      if (SKIP_RESTORE) {
        report.restored.push({
          itemId: row.itemId,
          name: row.name,
          deletedAt: row.deletedAt,
          success: true,
          responseUrl: row.restoreUrl,
          responseStatus: 200,
          errorMessage: "",
          skippedRestore: true,
        });
        continue;
      }

      const fileName = `restore-${row.itemId || "unknown"}.html`;
      let success = false;
      let responseUrl = row.restoreUrl;
      let responseStatus = 200;
      let errorMessage = "";

      try {
        const restorePage = await getHtmlPage(context, row.restoreUrl, fileName);
        success = restorePage.body.includes("שוחזר");
        responseUrl = restorePage.url;
      } catch (error) {
        responseStatus = Number(String(error instanceof Error ? error.message : "").match(/^HTTP (\d+)/)?.[1] ?? 500);
        errorMessage = String(error instanceof Error ? error.message : error);
      }

      report.restored.push({
        itemId: row.itemId,
        name: row.name,
        deletedAt: row.deletedAt,
        success,
        responseUrl,
        responseStatus,
        errorMessage,
      });

      if (VERIFY_EACH_RESTORE) {
        await getHtmlPage(context, COURSE_SECTION_URL, `verify-${row.itemId || "unknown"}.html`);
      }

      if (DELAY_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
      }
    }

    if (TARGET_TOPIC_SECTION_ID) {
      const courseId = extractCourseId(COURSE_SECTION_URL);
      const courseViewUrl = `https://artzi.lms.education.gov.il/course/view.php?id=${encodeURIComponent(courseId)}`;
      const rootCoursePage = await getHtmlPage(context, courseViewUrl, "course-root-after-restore.html");
      const sesskey = extractSesskey(rootCoursePage.body);
      if (!sesskey) {
        throw new Error("Could not extract sesskey from course page after restore.");
      }

      const rootItems = extractRootItems(rootCoursePage.body);
      const clusterPage = await getHtmlPage(context, COURSE_SECTION_URL, "cluster-after-restore.html");
      const topicInfo = extractTopicMoveTargets(clusterPage.body, TARGET_TOPIC_SECTION_ID);
      const existingItemsBySlot = new Map(
        topicInfo.items
          .filter((item) => item.slotKey)
          .map((item) => [item.slotKey, item]),
      );

      for (const restoredEntry of report.restored.filter((entry) => entry.success)) {
        const slotKey = buildSlotKey(restoredEntry.name);
        if (!slotKey) {
          continue;
        }

        const rootMatch = rootItems.find(
          (item) => item.slotKey === slotKey && item.exactNormalizedName === normalizeText(restoredEntry.name),
        );
        if (!rootMatch) {
          continue;
        }

        const destinationUrl = existingItemsBySlot.get(slotKey)?.moveUrl || topicInfo.moveToSectionUrl;
        await moveRestoredItemToTopic({
          context,
          rootCmid: rootMatch.cmid,
          sesskey,
          destinationUrl,
          courseSectionUrl: COURSE_SECTION_URL,
          targetSectionId: TARGET_TOPIC_SECTION_ID,
          existingItemsBySlot,
          replaceExisting: REPLACE_EXISTING_IN_TOPIC,
          report,
          restoredName: restoredEntry.name,
        });
      }
    }

    const afterPage = await getHtmlPage(context, COURSE_SECTION_URL, "section-after.html");
    report.afterTopics = extractVisibleTopicTitles(afterPage.doc);
  } finally {
    await context.dispose();
  }

  writeJson(path.join(OUTPUT_DIR, "report.json"), report);
  console.log(JSON.stringify({
    filterPattern: report.filterPattern,
    rowsCount: report.rowsCount,
    restoredCount: report.restored.length,
    successfulRestores: report.restored.filter((entry) => entry.success).length,
    beforeTopicsCount: report.beforeTopics.length,
    afterTopicsCount: report.afterTopics.length,
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
